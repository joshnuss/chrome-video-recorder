import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { render } from '../dist/render.js';
import { parseOptions } from '../dist/options.js';

async function withFakePath(ffmpegScript, run) {
  const root = await mkdtemp(join(tmpdir(), 'dependencies-'));
  const oldPath = process.env.PATH;
  const originalLaunch = chromium.launch;
  let launched = 0;
  chromium.launch = async () => { launched++; throw new Error('Chrome should not launch'); };
  try {
    if (ffmpegScript) await writeFile(join(root, 'ffmpeg'), `#!${process.execPath}\n${ffmpegScript}`, { mode: 0o755 });
    process.env.PATH = root;
    const output = join(root, 'videos');
    await run(parseOptions(['--url', 'http://example.com', '--output', output]).options);
    assert.equal(launched, 0, 'Chrome must not launch when FFmpeg is unusable');
    await assert.rejects(access(output), 'No output directory or frames are created');
  } finally {
    process.env.PATH = oldPath;
    chromium.launch = originalLaunch;
    await rm(root, { recursive: true, force: true });
  }
}

test('missing FFmpeg fails before rendering with install commands', async () => {
  await withFakePath(null, options => assert.rejects(render(options), /FFmpeg is required\. .*brew install ffmpeg/));
});

test('FFmpeg without libvpx-vp9 fails before rendering', async () => {
  // A real encoder list that has VP9 hardware encoders but not libvpx-vp9.
  const script = `console.log(' V....D libx264   libx264 H.264\\n V....D vp9_vaapi  VP9 (VAAPI) (codec vp9)');`;
  await withFakePath(script, options => assert.rejects(render(options), /cannot encode VP9 \(libvpx-vp9 is missing\)/));
});

test('missing Google Chrome points to the Chrome download instead of Playwright', async () => {
  const originalLaunch = chromium.launch;
  const root = await mkdtemp(join(tmpdir(), 'dependencies-'));
  chromium.launch = async () => {
    throw new Error(`browserType.launch: Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome
Run "npx playwright install chrome"`);
  };
  try {
    const { options } = parseOptions(['--url', 'http://example.com', '--output', root]);
    await assert.rejects(render(options), error => {
      assert.match(error.message, /^Google Chrome is required\. Install it from https:\/\/www\.google\.com\/chrome\//);
      assert.doesNotMatch(error.message, /playwright/);
      return true;
    });
  } finally {
    chromium.launch = originalLaunch;
    await rm(root, { recursive: true, force: true });
  }
});
