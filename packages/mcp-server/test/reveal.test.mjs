import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { revealFile } from '../dist/preview.js';

test('Linux selects the video, falls back to its folder and reports launcher failures', { skip: process.platform !== 'linux' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'reveal-'));
  const file = join(dir, "Jo's #1.mp4");
  const oldPath = process.env.PATH;
  const launcher = (name, body) => writeFile(join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  try {
    process.env.PATH = dir;
    await launcher('gdbus', `printf '%s\\n' "$@" > "${dir}/args"`);
    await revealFile(file);
    const args = (await readFile(join(dir, 'args'), 'utf8')).split('\n');
    assert.ok(args.includes('org.freedesktop.FileManager1.ShowItems'));
    assert.deepEqual(JSON.parse(args.at(-3)), [pathToFileURL(file).href]);
    await launcher('gdbus', 'exit 1');
    await launcher('xdg-open', `test "$1" = "${dir}"`);
    await revealFile(file);
    await launcher('xdg-open', 'exit 1');
    await assert.rejects(revealFile(file), /Open this folder manually/);
  } finally {
    process.env.PATH = oldPath;
    await rm(dir, { recursive: true, force: true });
  }
});
