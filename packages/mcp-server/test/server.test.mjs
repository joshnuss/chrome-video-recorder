import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.CHROME_VIDEO_RECORDER_CLI = fileURLToPath(new URL('./fake-cli.mjs', import.meta.url));
const { Client, InMemoryTransport } = await import('@modelcontextprotocol/client');
const { createPreview } = await import('../dist/preview.js');
const { createServer } = await import('../dist/server.js');

async function connect(capabilities = {}) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer().connect(a);
  const client = new Client({ name: 'test', version: '1' }, { capabilities });
  await client.connect(b);
  return client;
}

test('render_video streams strictly increasing progress, counting encoding as one step', async () => {
  const client = await connect();
  const updates = [];
  const result = await client.callTool({ name: 'render_video', arguments: { source: 'http://example.com', duration: 1, fps: 3 } },
    { onprogress: p => updates.push([p.progress, p.total]) });
  assert.equal(result.structuredContent.status, 'completed');
  assert.equal(result.structuredContent.output, '/videos/out.webm');
  assert.deepEqual(updates, [[0, 4], [1, 4], [2, 4], [3, 4], [4, 4]]);
});

test('render_video forwards a local soundtrack and reuses or replaces it on rerender', async () => {
  const client = await connect();
  const render = args => client.callTool({ name: 'render_video', arguments: args });
  const source = 'http://audio.example';
  assert.equal((await render({ source })).structuredContent.output, '/videos/silent.webm');
  const first = await render({ source, audio: 'voice over.wav' });
  assert.equal(first.structuredContent.output, '/videos/voice over.wav.webm');
  const from = first.structuredContent.id;
  assert.equal((await render({ from })).structuredContent.output, '/videos/voice over.wav.webm');
  assert.equal((await render({ from, audio: 'music.mp3' })).structuredContent.output, '/videos/music.mp3.webm');
});

test('render_video validates, forwards, and inherits the worker count', async () => {
  const client = await connect();
  const source = 'http://workers.example';
  const render = args => client.callTool({ name: 'render_video', arguments: args });
  for (const workers of [0, -1, 1.5]) {
    assert.equal((await render({ source, workers })).isError, true);
  }
  const first = await render({ source });
  assert.equal(first.structuredContent.output, '/videos/workers-1.webm');
  const parallel = await render({ from: first.structuredContent.id, workers: 3 });
  assert.equal(parallel.structuredContent.settings.workers, 3);
  const again = await render({ from: parallel.structuredContent.id });
  assert.equal(again.structuredContent.output, '/videos/workers-3.webm');
  const single = await render({ from: again.structuredContent.id, workers: 1 });
  assert.equal(single.structuredContent.output, '/videos/workers-1.webm');
});

test('an app gets a job before completion and follows it from the card', async () => {
  const client = await connect({ extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } });
  const start = await client.callTool({ name: 'render_video', arguments: { source: 'http://example.com', duration: 1, fps: 3 } });
  assert.equal(start.structuredContent.status, 'running');
  assert.equal(start.structuredContent.output, undefined);
  const done = await client.callTool({ name: 'get_render', arguments: { jobId: start.structuredContent.id, waitSeconds: 5 } });
  assert.equal(done.structuredContent.output, '/videos/out.webm');
});

test('renders fail with the CLI message, without the program prefix', async () => {
  const client = await connect();
  const result = await client.callTool({ name: 'render_video', arguments: { source: 'http://fail.example', duration: 1, fps: 3 } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /^The render failed: Google Chrome is required\.$/);
});

test('cancelling a running render kills the CLI and marks the job cancelled', async () => {
  const { startJob, cancelJob, waitForJob } = await import('../dist/jobs.js');
  const job = startJob({ source: 'http://hang.example', duration: 1, fps: 3, workers: 1 });
  for (let i = 0; i < 50 && job.phase !== 'starting'; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(job.phase, 'starting');
  cancelJob(job.id);
  const done = await waitForJob(job.id, 5, () => {});
  assert.equal(done.phase, 'cancelled');
});

test('rejects both source and html', async () => {
  const client = await connect();
  const result = await client.callTool({ name: 'render_video', arguments: { source: 'x', html: '<p>', duration: 1 } });
  assert.equal(result.isError, true);
});

test('render_video opens the view, and the view-only tools stay hidden from the model', async () => {
  const client = await connect();
  const { tools } = await client.listTools();
  const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]));
  const uri = byName.render_video._meta.ui.resourceUri;
  assert.equal(uri, 'ui://chrome-video-recorder/v2/render.html');
  assert.equal(byName.trim_video._meta.ui.resourceUri, uri);
  assert.deepEqual(byName.get_preview._meta.ui.visibility, ['app']);
  assert.deepEqual(byName.reveal_output._meta.ui.visibility, ['app']);
  assert.deepEqual(byName.copy_output._meta.ui.visibility, ['app']);
  const { contents } = await client.readResource({ uri });
  assert.equal(contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.match(contents[0].text, /<div id="root">/);
});

test('GTK serves both Nemo and URI targets after Copy returns', { skip: process.platform !== 'linux' }, t => {
  try {
    execFileSync('sh', ['-ec', `for tool in xvfb-run Xvfb xauth xclip; do command -v "$tool"; done
      python3 -I -c 'import gi; gi.require_version("Gtk", "3.0")'`], { stdio: 'ignore' });
  } catch {
    return t.skip('requires Xvfb, xauth, xclip and Python GTK 3');
  }
  // Never replace the developer's desktop clipboard.
  const result = execFileSync('xvfb-run', ['-a', 'sh', '-ec', `
    unset WAYLAND_DISPLAY
    node --input-type=module -e 'import { copyVideo } from "./dist/preview.js"; await copyVideo("dist/render.html")'
    xclip -selection clipboard -o -t x-special/gnome-copied-files
    echo
    xclip -selection clipboard -o -t text/uri-list
  `], { cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 10000 });
  const uri = new URL('../dist/render.html', import.meta.url).href;
  assert.equal(result, `copy\n${uri}\n${uri}\r\n`);
});

test('copy_output supports URI lists, Cinnamon file copies and clipboard failures', { skip: process.platform !== 'linux' }, async () => {
  const client = await connect();
  const dir = mkdtempSync(join(tmpdir(), 'cvr-copy-'));
  const file = join(dir, "Jo's $demo #1 🎥.mp4");
  const env = process.env;
  const copy = jobId => client.callTool({ name: 'copy_output', arguments: { jobId } });
  try {
    writeFileSync(file, 'video');
    process.env = { ...env, TEST_VIDEO: file };
    const render = await client.callTool({ name: 'render_video', arguments: { source: 'http://example.com' } });
    process.env.PATH = dir;
    process.env.DISPLAY = ':0';
    delete process.env.XDG_CURRENT_DESKTOP;
    delete process.env.WAYLAND_DISPLAY;
    assert.equal((await copy(render.structuredContent.id)).isError, true);
    writeFileSync(join(dir, 'xclip'), `#!/bin/sh\ntest "$*" = '-selection clipboard -t text/uri-list' && /bin/cat > "${dir}/clipboard"`, { mode: 0o755 });
    assert.equal((await copy('unknown')).isError, true);
    assert.ok(!(await copy(render.structuredContent.id)).isError);
    const uri = readFileSync(join(dir, 'clipboard'), 'utf8');
    assert.match(uri, /^file:\/\/[^\r\n]+\r\n$/);
    assert.equal(fileURLToPath(uri.trim()), file);
    process.env.WAYLAND_DISPLAY = 'wayland-0';
    process.env.XDG_CURRENT_DESKTOP = 'X-Cinnamon';
    writeFileSync(join(dir, 'xclip'), `#!/bin/sh\ntest "$*" = '-selection clipboard -t x-special/gnome-copied-files' && /bin/cat > "${dir}/clipboard"`, { mode: 0o755 });
    assert.ok(!(await copy(render.structuredContent.id)).isError);
    assert.equal(readFileSync(join(dir, 'clipboard'), 'utf8'), `copy\n${uri.trim()}`);
    delete process.env.DISPLAY;
    assert.equal((await copy(render.structuredContent.id)).isError, true);
    writeFileSync(join(dir, 'wl-copy'), `#!/bin/sh\ntest "$*" = '--type x-special/gnome-copied-files' && /bin/cat > "${dir}/wayland"`, { mode: 0o755 });
    assert.ok(!(await copy(render.structuredContent.id)).isError);
    assert.equal(readFileSync(join(dir, 'wayland'), 'utf8'), `copy\n${uri.trim()}`);
    delete process.env.XDG_CURRENT_DESKTOP;
    writeFileSync(join(dir, 'wl-copy'), `#!/bin/sh\ntest "$*" = '--type text/uri-list' && /bin/cat > "${dir}/wayland"`, { mode: 0o755 });
    assert.ok(!(await copy(render.structuredContent.id)).isError);
    assert.equal(readFileSync(join(dir, 'wayland'), 'utf8'), uri);
    rmSync(file);
    assert.equal((await copy(render.structuredContent.id)).isError, true);
  } finally {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('render_video from an earlier job reuses its page and size, replacing only the settings passed', async () => {
  const client = await connect();
  const first = await client.callTool({ name: 'render_video', arguments: { source: 'http://example.com', resolution: '360p', duration: 1, fps: 3 } });
  const again = await client.callTool({ name: 'render_video', arguments: { from: first.structuredContent.id, fps: 2 } });
  assert.equal(again.structuredContent.status, 'completed');
  assert.notEqual(again.structuredContent.id, first.structuredContent.id);
  assert.deepEqual(
    { source: again.structuredContent.settings.source, resolution: again.structuredContent.settings.resolution, duration: again.structuredContent.settings.duration, fps: again.structuredContent.settings.fps },
    { source: 'http://example.com', resolution: '360p', duration: 1, fps: 2 });
  const missing = await client.callTool({ name: 'render_video', arguments: { from: 'nope' } });
  assert.equal(missing.isError, true);
});

test('trim_video cuts non-keyframes into a separate playable file and keeps audio', async t => {
  const client = await connect();
  const card = await connect({ extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } });
  const dir = mkdtempSync(join(tmpdir(), 'cvr-trim-'));
  t.after(() => { delete process.env.TEST_VIDEO; rmSync(dir, { recursive: true, force: true }); });
  for (const format of ['mp4', 'webm']) {
    const file = join(dir, `original.${format}`);
    process.env.TEST_VIDEO = file;
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i',
      'color=red:s=160x90:r=3:d=1,drawbox=color=blue:t=fill:enable=gte(n\\,1)',
      '-f', 'lavfi', '-i', 'sine=duration=1', '-g', '30', file]);
    const original = readFileSync(file);
    const render = await client.callTool({ name: 'render_video', arguments: { source: 'http://example.com', duration: 1, fps: 3 } });
    const jobId = render.structuredContent.id;
    const trim = (start, end) => client.callTool({ name: 'trim_video', arguments: { jobId, start, end } });
    for (const [start, end] of [[-1, 1], [1, 0.5], [0, 1.1], [0.34, 0.35]]) {
      assert.equal((await trim(start, end)).isError, true);
    }
    const result = await trim(1 / 3, 1);
    assert.equal(result.isError, false, result.content[0].text);
    const clip = result.structuredContent;
    assert.notEqual(clip.id, jobId);
    assert.notEqual(clip.output, file);
    assert.ok(clip.output.startsWith(dir) && clip.output.endsWith(`.${format}`));
    assert.equal(clip.settings.duration, 2 / 3);
    const colors = path => execFileSync('ffmpeg', ['-loglevel', 'error', '-i', path, '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
    const pixels = colors(clip.output);
    assert.equal(pixels.length, 6);
    assert.ok(pixels[2] > 230 && pixels[5] > 230);
    const audio = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', clip.output, '-map', '0:a', '-ar', '8000', '-ac', '1', '-f', 's16le', '-']);
    assert.ok(Math.abs(audio.length / 16000 - 2 / 3) < 0.05);
    assert.deepEqual(readFileSync(file), original);
    const preview = (await client.callTool({ name: 'get_preview', arguments: { jobId: clip.id } })).structuredContent;
    assert.equal(preview.thumbnails.length, 10);
    assert.equal(preview.hasAudio, true);
    const samples = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', 'pipe:0', '-map', '0:a', '-f', 's16le', '-'],
      { input: Buffer.from(preview.video.split(',')[1], 'base64') });
    assert.ok(samples.some(byte => byte !== 0));
    const pending = await card.callTool({ name: 'trim_video', arguments: { jobId, start: 0, end: 1 / 3 } });
    assert.equal(pending.structuredContent.status, 'running');
    const first = await card.callTool({ name: 'get_render', arguments: { jobId: pending.structuredContent.id, waitSeconds: 5 } });
    assert.equal(first.structuredContent.phase, 'completed');
    const frame = colors(first.structuredContent.output);
    assert.equal(frame.length, 3);
    assert.ok(frame[0] > 230);
    rmSync(file);
    assert.equal((await trim(0, 1)).isError, true);
  }
});

test('a new server restores the original card and rebuilds its preview without rendering again', async () => {
  const { StdioClientTransport } = await import('@modelcontextprotocol/client/stdio');
  const dir = mkdtempSync(join(tmpdir(), 'cvr-restart-'));
  const file = join(dir, 'custom.mp4');
  const call = async (name, args) => {
    const client = new Client({ name: 'test', version: '1' });
    try {
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
        env: { HOME: dir, USERPROFILE: dir, TEST_VIDEO: file, CHROME_VIDEO_RECORDER_CLI: process.env.CHROME_VIDEO_RECORDER_CLI },
      }));
      const result = await client.callTool({ name, arguments: args });
      if (name === 'get_preview' && !args.framesOnly && !result.isError) {
        const { localVideo } = result.structuredContent;
        const { contents } = await client.readResource({ uri: 'ui://chrome-video-recorder/v2/render.html' });
        assert.deepEqual(contents[0]._meta.ui.csp.resourceDomains, [new URL(localVideo).origin]);
        assert.equal(new URL(localVideo).hostname, '127.0.0.1');
        const bytes = readFileSync(file);
        const part = await fetch(localVideo, { headers: { Range: 'bytes=12-31' } });
        assert.equal(part.status, 206);
        assert.equal(part.headers.get('content-range'), `bytes 12-31/${bytes.length}`);
        assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(12, 32));
        const suffix = await fetch(localVideo, { headers: { Range: 'bytes=-7' } });
        assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), bytes.subarray(-7));
        assert.equal((await fetch(localVideo, { headers: { Range: `bytes=${bytes.length}-` } })).status, 416);
        assert.equal((await fetch(new URL('/custom.mp4', localVideo))).status, 404);
      }
      return result;
    } finally {
      await client.close();
    }
  };
  try {
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:size=160x90:duration=1', file]);
    const render = await call('render_video', { html: '<p>private scene</p>', duration: 1, fps: 3, workers: 2, width: 160, height: 90 });
    const jobId = render.structuredContent.id;
    const restored = await call('get_render', { jobId });
    assert.equal(restored.structuredContent?.phase, 'completed');
    assert.equal(restored.structuredContent.output, file);
    assert.equal(restored.structuredContent.settings.width, 160);
    assert.equal(restored.structuredContent.settings.workers, 2);
    const preview = await call('get_preview', { jobId });
    assert.match(preview.structuredContent.video, /^data:video\/mp4;base64,/);
    assert.equal(preview.structuredContent.thumbnails.length, 10);
    const fallback = await call('get_preview', { jobId, framesOnly: true });
    assert.equal(fallback.structuredContent.frames.length, 12);
    assert.ok(fallback.structuredContent.frames.every(frame => frame.startsWith('data:image/jpeg;base64,')));
    rmSync(file);
    assert.equal((await call('get_preview', { jobId })).isError, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createPreview returns a poster, a preview video, and filmstrip thumbnails including the first and final frames', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cvr-preview-test-'));
  try {
    const file = join(dir, 'sample.mp4');
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x180:rate=10',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file,
    ]);
    const exactFirst = join(dir, 'exact-first.jpg');
    const exactLast = join(dir, 'exact-last.jpg');
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', file,
      '-vf', "select='eq(n,0)',scale='min(192,iw)':'min(108,ih)':force_original_aspect_ratio=decrease",
      '-vsync', '0', '-q:v', '6', exactFirst,
    ]);
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', file,
      '-vf', "select='eq(n,19)',scale='min(192,iw)':'min(108,ih)':force_original_aspect_ratio=decrease",
      '-vsync', '0', '-q:v', '6', exactLast,
    ]);
    const preview = await createPreview(file, 2);
    assert.equal(preview.hasAudio, false);
    assert.match(preview.poster, /^data:image\/jpeg;base64,/);
    assert.match(preview.video, /^data:video\/mp4;base64,/);
    assert.equal(preview.thumbnails?.length, 10);
    for (const thumb of preview.thumbnails) {
      assert.match(thumb, /^data:image\/jpeg;base64,/);
    }
    assert.equal(preview.thumbnails[0], `data:image/jpeg;base64,${readFileSync(exactFirst).toString('base64')}`);
    assert.equal(preview.thumbnails[9], `data:image/jpeg;base64,${readFileSync(exactLast).toString('base64')}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
