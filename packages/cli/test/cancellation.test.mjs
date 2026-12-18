import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { render } from '../dist/render.js';
import { encode } from '../dist/encode.js';
import { parseOptions } from '../dist/options.js';
import { installSignalHandlers, RenderCancelled } from '../dist/signals.js';

test('SIGINT and SIGTERM abort without exiting and unregister their handlers', () => {
  for (const name of ['SIGINT', 'SIGTERM']) {
    const before = process.listenerCount(name);
    const cancellation = installSignalHandlers();
    try {
      process.emit(name);
      assert.equal(cancellation.signal.aborted, true);
      assert.equal(cancellation.signal.reason.exitCode, name === 'SIGINT' ? 130 : 143);
    } finally { cancellation.dispose(); }
    assert.equal(process.listenerCount(name), before);
  }
});

test('capture cancellation closes Chrome once and removes frames unless explicitly kept', async () => {
  const originalLaunch = chromium.launch;
  const root = await mkdtemp(join(tmpdir(), 'cancel-capture-'));
  try {
    for (const keep of [false, true]) {
      const output = join(root, String(keep));
      const controller = new AbortController();
      const reason = new RenderCancelled('SIGINT');
      let closed = 0;
      chromium.launch = async (launchOptions) => {
        assert.equal(launchOptions.handleSIGINT, false);
        return {
          close: async () => { closed++; },
          newContext: async () => ({ newPage: async () => ({
            context: () => ({ newCDPSession: async () => ({ send: async () => {} }) }),
            addInitScript: async () => {},
            goto: async () => null,
            evaluate: async () => 1,
            screenshot: async ({ path }) => {
              await writeFile(path, 'frame');
              controller.abort(reason);
              throw new Error('Target closed');
            },
          }) }),
        };
      };
      const { options } = parseOptions(['--url', 'http://example.com', '--output', output,
        ...(keep ? ['--keep-frames'] : [])]);
      await assert.rejects(render(options, () => {}, controller.signal), error => error === reason);
      assert.equal(closed, 1);
      const files = await readdir(output);
      assert.equal(files.length, keep ? 1 : 0);
      if (keep) assert.deepEqual(await readdir(join(output, files[0])), ['frame-00000000.png']);
    }
  } finally {
    chromium.launch = originalLaunch;
    await rm(root, { recursive: true, force: true });
  }
});

test('failed or cancelled startup closes all instances, including late launches', async t => {
  const root = await mkdtemp(join(tmpdir(), 'worker-start-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const originalLaunch = chromium.launch;
  t.after(() => { chromium.launch = originalLaunch; });
  const { options } = parseOptions(['http://example.com', '-o', root, '--workers', '3']);
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    const reason = cancel ? new RenderCancelled('SIGINT') : new Error('second launch failed');
    const closes = [0, 0, 0];
    let launched = 0;
    chromium.launch = async () => {
      const id = launched++;
      if (id === 1) {
        await delay(0);
        if (cancel) controller.abort(reason);
        else throw reason;
      }
      if (id === 2) await delay(10);
      return { close: async () => { closes[id]++; } };
    };
    await assert.rejects(render(options, () => {}, controller.signal), error => error === reason);
    assert.equal(launched, 3);
    assert.deepEqual(closes, [1, cancel ? 1 : 0, 1]);
    assert.deepEqual(await readdir(root), []);
  }
});

test('a failed worker closes every Chrome instance and waits for concurrent screenshots before cleanup', async t => {
  const root = await mkdtemp(join(tmpdir(), 'worker-error-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const originalLaunch = chromium.launch;
  t.after(() => { chromium.launch = originalLaunch; });
  const captures = [];
  let launched = 0;
  const closes = [0, 0];
  let finished = false;
  chromium.launch = async () => {
    const worker = launched++;
    return {
      close: async () => { closes[worker]++; },
      newContext: async () => ({ newPage: async () => ({
        context: () => ({ newCDPSession: async () => ({ send: async () => {} }) }),
        addInitScript: async () => {},
        goto: async () => null,
        evaluate: async () => 1,
        screenshot: async ({ path }) => {
          captures[worker] = path;
          // Let the second page start its screenshot before failing the first.
          await delay(0);
          if (worker === 0) {
            assert.equal(captures.length, 2);
            throw new Error('first screenshot failed');
          }
          await writeFile(path, 'frame');
          finished = true;
        },
      }) }),
    };
  };
  const { options } = parseOptions(['http://example.com', '-o', root, '--workers', '8', '--fps', '2', '-d', '1']);
  await assert.rejects(render(options, () => {}), /first screenshot failed/);
  assert.equal(launched, 2);
  assert.deepEqual(closes, [1, 1]);
  assert.equal(finished, true);
  assert.match(captures[0], /frame-00000000\.png$/);
  assert.match(captures[1], /frame-00000001\.png$/);
  assert.deepEqual(await readdir(root), []);
});

test('encoding cancellation waits for FFmpeg to stop', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cancel-encode-'));
  const oldPath = process.env.PATH;
  const marker = join(root, 'started');
  const stopped = join(root, 'stopped');
  try {
    await writeFile(join(root, 'ffmpeg'), `#!${process.execPath}
const fs = require('node:fs');
process.on('SIGTERM', () => { fs.writeFileSync(${JSON.stringify(stopped)}, 'yes'); process.exit(0); });
fs.writeFileSync(${JSON.stringify(marker)}, 'yes');
setInterval(() => {}, 1000);
`, { mode: 0o755 });
    process.env.PATH = `${root}:${oldPath}`;
    const controller = new AbortController();
    const reason = new RenderCancelled('SIGTERM');
    const encoding = encode(root, join(root, 'video.webm'), { frames: 1, fps: 1, format: 'webm' }, controller.signal);
    const assertion = assert.rejects(encoding, error => error === reason);
    try {
      let ready = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        try { await access(marker); ready = true; break; } catch { await delay(20); }
      }
      assert.ok(ready, 'Fake FFmpeg started');
    } finally { controller.abort(reason); }
    await assertion;
    await access(stopped);
  } finally {
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
    await rm(root, { recursive: true, force: true });
  }
});
