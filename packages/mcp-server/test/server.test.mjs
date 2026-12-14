import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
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
  const job = startJob({ source: 'http://hang.example', duration: 1, fps: 3 });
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
  assert.equal(uri, 'ui://chrome-video-recorder/render.html');
  assert.deepEqual(byName.get_preview._meta.ui.visibility, ['app']);
  assert.deepEqual(byName.reveal_output._meta.ui.visibility, ['app']);
  const { contents } = await client.readResource({ uri });
  assert.equal(contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.match(contents[0].text, /<div id="root">/);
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
    assert.match(preview.poster, /^data:image\/jpeg;base64,/);
    assert.match(preview.video, /^data:video\/mp4;base64,/);
    assert.equal(preview.thumbnails?.length, 10);
    for (const thumb of preview.thumbnails) {
      assert.match(thumb, /^data:image\/jpeg;base64,/);
    }
    const { readFileSync } = await import('node:fs');
    assert.equal(preview.thumbnails[0], `data:image/jpeg;base64,${readFileSync(exactFirst).toString('base64')}`);
    assert.equal(preview.thumbnails[9], `data:image/jpeg;base64,${readFileSync(exactLast).toString('base64')}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
