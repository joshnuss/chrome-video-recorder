import { chromium, type Browser, type JSHandle, type Page } from 'playwright';
import { access, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { encode } from './encode.js';
import type { Format, RenderOptions } from './options.js';

import { createLogger, type Logger } from './progress.js';
import { withCleanup } from './cleanup.js';
import { navigate } from './navigation.js';

interface OutputPaths {
  video: string;
  report: string;
  framesDirectory: string;
}

interface CaptureResult {
  animationCount: number;
  renderSeconds: number;
}

export async function render(options: RenderOptions, log: Logger = createLogger(false), signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  checkDependencies(options.format);
  const files = await createOutputPaths(options);

  const output = await withCleanup(async () => {
    const capture = await captureWithChrome(options, files.framesDirectory, log, signal);
    log(`Captured all ${options.frames} frames in ${capture.renderSeconds.toFixed(1)}s. Encoding...`, {
      type: 'progress', phase: 'encoding', framesRendered: options.frames, totalFrames: options.frames,
    });
    signal?.throwIfAborted();
    const encodingStarted = performance.now();
    // Encode beside the frames, then move it into place, so a failure never leaves a partial video.
    const encoded = join(files.framesDirectory, `video.${options.format}`);
    await encode(files.framesDirectory, options.frames, options.fps, encoded, options.format, signal);
    await rename(encoded, files.video);
    const encodingSeconds = (performance.now() - encodingStarted) / 1000;
    await writeReport(options, files.report, capture, encodingSeconds);
    signal?.throwIfAborted();
    return files.video;
  }, async () => {
    await withCleanup(
      () => cleanupFrames(files.framesDirectory, options.keepFrames, log),
      async () => {
        if (signal?.aborted) {
          await Promise.all([files.video, files.report].map(path => rm(path, { force: true })));
        }
      }, message => log(message, { type: 'warning' }),
    );
  },
  message => log(message, { type: 'warning' }));
  signal?.throwIfAborted();
  log(`Saved video: ${output}`, { type: 'completed', output });
  return output;
}

const ffmpegInstall = 'Install it with `brew install ffmpeg` (macOS), `winget install Gyan.FFmpeg` (Windows), '
  + 'or `sudo apt install ffmpeg` (Debian/Ubuntu), and make sure ffmpeg is on PATH.';

// Fail before capturing any frames: a missing encoder would otherwise surface only after rendering.
const encoders: Record<Format, { name: string; codec: string }> = {
  webm: { name: 'libvpx-vp9', codec: 'VP9' },
  mp4: { name: 'libx264', codec: 'H.264' },
};

function checkDependencies(format: Format): void {
  const list = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  if (list.error || list.status !== 0) throw new Error(`FFmpeg is required. ${ffmpegInstall}`);
  const { name, codec } = encoders[format];
  if (!new RegExp(`\\b${name}\\b`).test(list.stdout)) {
    throw new Error(`This FFmpeg cannot encode ${codec} (${name} is missing). ${ffmpegInstall}`);
  }
}

async function launchChrome(headed: boolean): Promise<Browser> {
  try {
    return await chromium.launch({
      channel: 'chrome', headless: !headed,
      handleSIGINT: false, handleSIGTERM: false,
    });
  } catch (error) {
    // Playwright suggests `npx playwright install chrome`; point users to the normal Chrome download instead.
    if (error instanceof Error && /distribution 'chrome' is not found/.test(error.message)) {
      throw new Error('Google Chrome is required. Install it from https://www.google.com/chrome/ and try again.');
    }
    throw error;
  }
}

async function createOutputPaths(options: RenderOptions): Promise<OutputPaths> {
  const directory = options.file ? dirname(options.file) : options.output;
  const video = options.file ?? join(directory, `${randomUUID()}.${options.format}`);
  // Refuse before capturing frames: FFmpeg would otherwise fail only after the whole render.
  if (options.file && !options.overwrite && await access(video).then(() => true, () => false)) {
    throw new Error(`${video} already exists. Pass --overwrite to replace it, or choose another name.`);
  }
  await mkdir(directory, { recursive: true });
  return {
    video,
    report: join(directory, `${basename(video, extname(video))}.json`),
    framesDirectory: await mkdtemp(join(directory, '.frames-')),
  };
}

async function captureWithChrome(
  options: RenderOptions, framesDirectory: string, log: Logger, signal?: AbortSignal,
): Promise<CaptureResult> {
  signal?.throwIfAborted();
  const browser = await launchChrome(options.headed);
  let closing: Promise<void> | undefined;
  const closeBrowser = () => closing ??= browser.close();
  const abort = () => { void closeBrowser().catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  return withCleanup(async () => {
    try {
      signal?.throwIfAborted();
      const context = await browser.newContext({
        viewport: { width: options.width, height: options.height }, deviceScaleFactor: 1,
      });
      const page = await context.newPage();
      const animations = await preparePage(page, options.source);
      const animationCount = await animations.evaluate(animations => animations.length);
      if (!animationCount) log('No animations found in the main document; the output may be static.', { type: 'warning' });
      log(`Rendering ${options.frames} frames: ${options.width} × ${options.height}, ${options.fps} FPS, ${(options.frames / options.fps).toFixed(3)}s video.`, {
        type: 'progress', phase: 'starting', framesRendered: 0, totalFrames: options.frames,
      });
      log(`Seeking ${animationCount} animations. Rendering may take longer than the video duration.`);
      const renderSeconds = await captureFrames(page, animations, options, framesDirectory, log, signal);
      return { animationCount, renderSeconds };
    } catch (error) {
      // Closing Chrome interrupts pending navigation/evaluation/screenshot calls.
      signal?.throwIfAborted();
      throw error;
    }
  }, async () => {
    try { await closeBrowser(); }
    finally { signal?.removeEventListener('abort', abort); }
  }, message => log(message, { type: 'warning' }));
}

async function preparePage(page: Page, source: string): Promise<JSHandle<Animation[]>> {
  await navigate(page, source);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(Array.from(document.images, image => image.decode().catch(() => {})));
  });

  // Retain references: finished animations can disappear from getAnimations().
  return page.evaluateHandle(async () => {
    const animations = document.getAnimations();
    for (const animation of animations) animation.pause();
    await Promise.all(animations.map(animation => animation.ready));
    for (const animation of animations) animation.currentTime = 0;
    return animations;
  });
}

async function captureFrames(
  page: Page, animations: JSHandle<Animation[]>, options: RenderOptions,
  framesDirectory: string, log: Logger, signal?: AbortSignal,
): Promise<number> {
  const { frames: frameCount, fps } = options;
  const started = performance.now();
  let lastUpdate = started;
  for (let frame = 0; frame < frameCount; frame++) {
    signal?.throwIfAborted();
    await animations.evaluate((animations, timeMs) => {
      for (const animation of animations) animation.currentTime = timeMs;
      // Flush styles/layout before capturing the paused timeline state.
      document.documentElement.getBoundingClientRect();
    }, frame * 1000 / fps);
    await page.screenshot({
      path: join(framesDirectory, `frame-${String(frame).padStart(8, '0')}.png`),
      type: 'png', animations: 'allow', caret: 'hide',
    });
    // A second of video can take many seconds to capture, especially at high frame rates.
    const now = performance.now();
    if (frame === 0 || now - lastUpdate >= 200 || frame + 1 === frameCount) {
      lastUpdate = now;
      // The queue worker parses this message to report progress.
      log(`Rendered ${frame + 1}/${frameCount} frames`, {
        type: 'progress', phase: 'rendering', framesRendered: frame + 1, totalFrames: frameCount,
      });
    }
  }
  return (performance.now() - started) / 1000;
}

async function writeReport(
  options: RenderOptions, reportPath: string, capture: CaptureResult, encodingSeconds: number,
): Promise<void> {
  const { width, height, fps, duration, frames: frameCount } = options;
  await writeFile(reportPath, JSON.stringify({
    width, height, fps, requestedDuration: duration, duration: frameCount / fps,
    frames: frameCount, animations: capture.animationCount, renderSeconds: capture.renderSeconds,
    encodingSeconds, firstSampleMs: 0, lastSampleMs: (frameCount - 1) * 1000 / fps,
  }, null, 2) + '\n');
}

async function cleanupFrames(framesDirectory: string, keepFrames: boolean, log: Logger): Promise<void> {
  if (keepFrames) log(`PNG frames: ${framesDirectory}`);
  else await rm(framesDirectory, { recursive: true, force: true });
}
