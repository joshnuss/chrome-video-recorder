import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { encode } from '../dist/encode.js';
import { parseOptions } from '../dist/options.js';
import { render } from '../dist/render.js';

const plan = (...args) => parseOptions(['http://example.com', ...args]).options;

test('the --output extension chooses the format and the exact file', () => {
  const mp4 = plan('-o', 'renders/intro.MP4');
  assert.equal(mp4.format, 'mp4');
  assert.match(mp4.file, /renders\/intro\.MP4$/);
  assert.match(mp4.output, /renders$/);
  assert.equal(plan('-o', 'clip.webm').format, 'webm');
  // Folders, including dotted names, keep generated file names.
  for (const folder of ['renders', 'renders.v2']) {
    const options = plan('-o', folder);
    assert.equal(options.file, undefined);
    assert.equal(options.format, 'webm');
  }
  assert.equal(plan('-o', 'renders', '--format', 'MP4').format, 'mp4');
  assert.equal(plan('-f', 'mp4', '-o', 'x.mp4').format, 'mp4');
});

test('format conflicts and odd MP4 sizes fail before rendering', () => {
  assert.throws(() => plan('-o', 'clip.mp4', '--format', 'webm'), /ends in \.mp4 but --format is webm/);
  assert.throws(() => plan('--format', 'mov'), /--format must be one of: webm, mp4/);
  assert.throws(() => plan('--format', 'mp4', '--width', '1081', '--height', '1920'), /even width and height; got 1081 × 1920/);
  assert.equal(plan('--width', '1081', '--height', '1921').format, 'webm');
});

test('--audio keeps every frame and fits the soundtrack to the rounded video length', async t => {
  const root = await mkdtemp(join(tmpdir(), 'audio-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.throws(() => plan('--audio', root), /--audio must point to a local file/);
  const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', ...args]);
  ffmpeg('-f', 'lavfi', '-i', 'color=size=32x32', '-frames:v', '5', '-start_number', '0', join(root, 'frame-%08d.png'));
  for (const [format, codec, seconds] of [['webm', 'opus', 0.3], ['mp4', 'aac', 2]]) {
    const audio = join(root, `tone ${seconds}.wav`);
    ffmpeg('-f', 'lavfi', '-i', `sine=duration=${seconds}`, audio);
    const output = join(root, `clip.${format}`);
    const options = plan('-o', output, '--audio', audio, '--fps', '5', '-d', '0.94');
    await encode(root, output, options);
    const { streams } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', output]));
    assert.equal(streams[0].nb_read_frames, '5');
    assert.equal(streams[1].codec_name, codec);
    const pcm = ffmpeg('-i', output, '-ar', '8000', '-f', 's16le', '-');
    // One second of mono audio, allowing for codec padding.
    assert.ok(Math.abs(pcm.length / 16000 - 1) < 0.04);
    const audible = bytes => new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2).some(n => Math.abs(n) > 500);
    assert.ok(audible(pcm.subarray(0, 3200)));
    assert.equal(audible(pcm.subarray(12000)), seconds > 1);
  }
});

// Runs render() with Chrome mocked and a fake ffmpeg that writes its last argument.
async function renderWithFakes(root, args) {
  const bin = join(root, 'bin');
  await rm(bin, { recursive: true, force: true });
  await (await import('node:fs/promises')).mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'ffmpeg'), `#!${process.execPath}
const a = process.argv.slice(2);
if (a.includes('-encoders')) { console.log(' V....D libvpx-vp9 VP9\\n V....D libx264 H.264'); process.exit(0); }
require('node:fs').writeFileSync(a.at(-1), 'encoded ' + a[a.indexOf('-c:v') + 1]);
`, { mode: 0o755 });
  const oldPath = process.env.PATH;
  const originalLaunch = chromium.launch;
  let launched = 0;
  chromium.launch = async () => {
    launched++;
    return {
      close: async () => {},
      newContext: async () => ({ newPage: async () => ({
        context: () => ({ newCDPSession: async () => ({ send: async () => {} }) }),
        addInitScript: async () => {},
        goto: async () => null,
        evaluate: async () => 1,
        screenshot: async ({ path }) => writeFile(path, 'png'),
      }) }),
    };
  };
  process.env.PATH = `${bin}:${oldPath}`;
  try {
    const output = await render(parseOptions(['http://example.com', '-d', '0.1', '--fps', '10', ...args]).options, () => {});
    return { output, launched };
  } finally {
    process.env.PATH = oldPath;
    chromium.launch = originalLaunch;
  }
}

test('a named MP4 is written with H.264, its report beside it, and no partial files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'output-'));
  try {
    const target = join(root, 'out', 'intro.mp4');
    const { output } = await renderWithFakes(root, ['-o', target]);
    assert.equal(output, target);
    assert.equal(await readFile(target, 'utf8'), 'encoded libx264');
    assert.deepEqual((await readdir(join(root, 'out'))).sort(), ['intro.json', 'intro.mp4']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('an existing file stops the render before Chrome launches unless --overwrite is set', async () => {
  const root = await mkdtemp(join(tmpdir(), 'output-'));
  try {
    const target = join(root, 'clip.webm');
    await writeFile(target, 'keep me');
    let launched = -1;
    await assert.rejects(renderWithFakes(root, ['-o', target]).then(r => { launched = r.launched; }), /already exists\. Pass --overwrite/);
    assert.equal(await readFile(target, 'utf8'), 'keep me');
    assert.equal(launched, -1);
    const result = await renderWithFakes(root, ['-o', target, '--overwrite']);
    assert.equal(result.launched, 1);
    assert.equal(await readFile(target, 'utf8'), 'encoded libvpx-vp9');
  } finally { await rm(root, { recursive: true, force: true }); }
});
