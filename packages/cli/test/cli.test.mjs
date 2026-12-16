import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, openSync, closeSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RESOLUTIONS, RESOLUTION_NAMES, resolveResolution } from '../dist/resolutions.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const run = (args, cwd) => {
  const temp = mkdtempSync(join(tmpdir(), 'animation-cli-output-'));
  const out = openSync(join(temp, 'stdout'), 'w');
  const err = openSync(join(temp, 'stderr'), 'w');
  try {
    const child = spawnSync(process.execPath, [cli, ...args], { cwd, stdio: ['ignore', out, err] });
    if (child.error) throw child.error;
    return {
      status: child.status,
      stdout: readFileSync(join(temp, 'stdout'), 'utf8'),
      stderr: readFileSync(join(temp, 'stderr'), 'utf8'),
    };
  } finally {
    closeSync(out);
    closeSync(err);
    rmSync(temp, { recursive: true, force: true });
  }
};

test('help and version run without launching the renderer', async () => {
  const help = await run(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: chrome-video-recorder/);
  assert.match(help.stdout, /-r, --resolution <name>/);
  assert.match(help.stdout, /--workers <number>.*default: 1/);
  for (const name of RESOLUTION_NAMES) {
    assert.match(help.stdout, new RegExp(`\\b${name}\\b`));
  }
  assert.equal(help.stderr, '');
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal((await run(['--version'])).stdout.trim(), version);
});

test('dry-run resolves local source and output against caller cwd, including spaces', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'animation-cli-'));
  try {
    writeFileSync(join(cwd, 'my scene.html'), '<h1>Scene</h1>');
    const result = await run(['my scene.html', '--dry-run', '--width', '1080', '--height', '1920',
      '--fps', '120', '--workers', '4', '-d', '10', '-o', 'my renders', '--keep-frames'], cwd);
    assert.equal(result.status, 0, result.stderr);
    const plan = JSON.parse(result.stdout);
    assert.equal(plan.frames, 1200);
    assert.equal(plan.workers, 4);
    assert.equal(plan.actualDuration, 10);
    assert.equal(plan.width, 1080);
    assert.equal(plan.height, 1920);
    assert.equal(plan.source, pathToFileURL(join(cwd, 'my scene.html')).href);
    assert.equal(plan.output, join(cwd, 'my renders'));
    assert.equal(plan.keepFrames, true);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('invalid flags and values fail before browser launch, with no stack trace', async () => {
  for (const args of [['--fps', '0'], ['--width', '1.5'], ['--duration', 'NaN'],
    ['--output', ''], ['--unknown'], ['one', 'two']]) {
    const result = await run(args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /^chrome-video-recorder:/);
    assert.doesNotMatch(result.stderr, /at .*\.js:\d+/);
    assert.equal(result.stdout, '');
  }
});

test('URL input and fractional duration produce a whole-frame plan', async () => {
  const result = await run(['--url', 'https://example.com/scene', '--duration', '0.012', '--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.source, 'https://example.com/scene');
  assert.equal(plan.frames, 1);
  assert.equal(plan.workers, 1);
  assert.equal(plan.actualDuration, 1 / 120);
});

test('worker counts must be positive integers', () => {
  for (const value of ['0', '-1', '1.5', 'NaN', 'Infinity', '9007199254740992']) {
    const result = run(['https://example.com', '--dry-run', '--workers=' + value]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--workers must be a positive integer/);
  }
});

test('requires an explicit source and rejects ambiguous URL arguments', async () => {
  for (const args of [[], ['--dry-run'], ['--url', ''], ['--url', 'not-a-url'],
    ['--url', 'https://example.com', 'https://example.org']]) {
    const result = await run(args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^chrome-video-recorder:/);
  }
  const result = await run(['https://example.com', '--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).source, 'https://example.com/');
});

test('JSON progress formats validation failures and leaves dry-run stdout as JSON', () => {
  const invalid = run(['--json-progress', '--fps', '0']);
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  const error = JSON.parse(invalid.stderr);
  assert.equal(error.type, 'error');
  assert.match(error.message, /--fps/);
  const plan = run(['--url', 'http://localhost:5173', '--json-progress', '--dry-run']);
  assert.equal(plan.status, 0);
  assert.equal(plan.stderr, '');
  assert.equal(JSON.parse(plan.stdout).frames, 1200);
});

test('resolution presets resolve case-insensitively via --resolution and -r', () => {
  const expected = {
    '360p': [640, 360],
    '480p': [854, 480],
    '720p': [1280, 720],
    '1080p': [1920, 1080],
    '1440p': [2560, 1440],
    '4k': [3840, 2160],
    '5k': [5120, 2880],
    '8k': [7680, 4320],
    'instagram': [1080, 1080],
    'instagram-portrait': [1080, 1350],
    'instagram-story': [1080, 1920],
    'tiktok': [1080, 1920],
    'youtube': [1920, 1080],
    'youtube-shorts': [1080, 1920],
  };
  assert.deepEqual(RESOLUTION_NAMES, Object.keys(expected));
  for (const [name, [width, height]] of Object.entries(expected)) {
    assert.equal(RESOLUTIONS[name].width, width);
    assert.equal(RESOLUTIONS[name].height, height);
    const resolved = resolveResolution(` ${name.toUpperCase()} `);
    assert.equal(resolved.width, width);
    assert.equal(resolved.height, height);
  }

  const longFlag = run(['--url', 'https://example.com', '--resolution', '4K', '--dry-run']);
  assert.equal(longFlag.status, 0, longFlag.stderr);
  assert.equal(JSON.parse(longFlag.stdout).width, 3840);
  assert.equal(JSON.parse(longFlag.stdout).height, 2160);

  const shortFlag = run(['https://example.com', '-r', 'instagram-portrait', '--dry-run']);
  assert.equal(shortFlag.status, 0, shortFlag.stderr);
  assert.equal(JSON.parse(shortFlag.stdout).width, 1080);
  assert.equal(JSON.parse(shortFlag.stdout).height, 1350);

  const singleDimension = run(['https://example.com', '--width', '1600', '--dry-run']);
  assert.equal(singleDimension.status, 0, singleDimension.stderr);
  assert.equal(JSON.parse(singleDimension.stdout).width, 1600);
  assert.equal(JSON.parse(singleDimension.stdout).height, 720);
});

test('unknown resolutions and --resolution with explicit dimensions fail clearly', () => {
  for (const args of [
    ['https://example.com', '--resolution', 'unknown', '--dry-run'],
    ['https://example.com', '--resolution', '', '--dry-run'],
    ['https://example.com', '--resolution', 'toString', '--dry-run'],
    ['https://example.com', '--resolution', '1080p', '--width', '1280', '--dry-run'],
    ['https://example.com', '--resolution', '1080p', '--height', '720', '--dry-run'],
    ['https://example.com', '-r', 'instagram', '--width', '1080', '--height', '1080', '--dry-run'],
  ]) {
    const result = run(args);
    assert.equal(result.status, 1, args.join(' '));
    assert.match(result.stderr, /^chrome-video-recorder:/);
    assert.equal(result.stdout, '');
  }

  const unknown = run(['https://example.com', '--resolution', '99k', '--dry-run']);
  assert.match(unknown.stderr, /Unknown resolution "99k"/);
  assert.match(unknown.stderr, /1080p/);
  assert.match(unknown.stderr, /instagram-story/);

  const conflict = run(['https://example.com', '--resolution', '4k', '--width', '3840', '--dry-run']);
  assert.match(conflict.stderr, /not both/);
});
