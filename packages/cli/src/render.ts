import { chromium, type Browser, type Page } from 'playwright';
import { access, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { audioEncoder, encode } from './encode.js';
import type { Format, RenderOptions } from './options.js';

import { createLogger, type Logger } from './progress.js';
import { withCleanup } from './cleanup.js';
import { installTimeline } from './timeline.js';
import { navigate } from './navigation.js';

interface OutputPaths {
  video: string;
  report: string;
  framesDirectory: string;
}

interface CaptureResult {
  workers: number;
  animationCount: number;
  renderSeconds: number;
}

export async function render(options: RenderOptions, log: Logger = createLogger(false), signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  checkDependencies(options.format, options.audio);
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
    await encode(files.framesDirectory, encoded, options, signal);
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

function checkDependencies(format: Format, audio?: string): void {
  const list = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  if (list.error || list.status !== 0) throw new Error(`FFmpeg is required. ${ffmpegInstall}`);
  const { name, codec } = encoders[format];
  if (!new RegExp(`\\b${name}\\b`).test(list.stdout)) {
    throw new Error(`This FFmpeg cannot encode ${codec} (${name} is missing). ${ffmpegInstall}`);
  }
  if (audio) {
    const probe = spawnSync('ffmpeg', [
      '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', audio,
      '-map', '0:a:0', '-frames:a', '1', '-c:a', audioEncoder[format], '-f', 'null', '-',
    ], { encoding: 'utf8', timeout: 10000 });
    if (probe.status !== 0) throw new Error(`Cannot encode --audio ${audio}: ${probe.error?.message ?? probe.stderr}`);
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

async function closeBrowsers(launches: Promise<Browser>[]): Promise<void> {
  // Close each instance as soon as it is available, even if another launch failed.
  // The capture path reports launch errors. Cleanup only reports close errors.
  const results = await Promise.allSettled(launches.map(async launch => {
    const browser = await launch.catch(() => undefined);
    await browser?.close();
  }));
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
}

async function captureWithChrome(
  options: RenderOptions, framesDirectory: string, log: Logger, signal?: AbortSignal,
): Promise<CaptureResult> {
  signal?.throwIfAborted();
  const workers = Math.min(options.workers, options.frames);
  const launches = Array.from({ length: workers }, () => launchChrome(options.headed));
  let closing: Promise<void> | undefined;
  const closeAll = () => closing ??= closeBrowsers(launches);
  const abort = () => { void closeAll().catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  return withCleanup(async () => {
    try {
      const browsers = await Promise.all(launches);
      signal?.throwIfAborted();
      const pages = await Promise.all(browsers.map(browser => preparePage(browser, options)));
      log(`Rendering ${options.frames} frames: ${options.width} × ${options.height}, ${options.fps} FPS, ${(options.frames / options.fps).toFixed(3)}s video.`, {
        type: 'progress', phase: 'starting', framesRendered: 0, totalFrames: options.frames,
      });
      return await captureFrames(pages, options, framesDirectory, log, abort, signal);
    } catch (error) {
      // Closing Chrome interrupts pending navigation/evaluation/screenshot calls.
      signal?.throwIfAborted();
      throw error;
    }
  }, async () => {
    try { await closeAll(); }
    finally { signal?.removeEventListener('abort', abort); }
  }, message => log(message, { type: 'warning' }));
}

async function preparePage(browser: Browser, options: RenderOptions): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: options.width, height: options.height }, deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await installTimeline(page);
  await navigate(page, options.source);
  await withDeadline(page.evaluate(async () => {
    await window.chromeVideoRecorder.ready;
    await document.fonts.ready;
    await Promise.all(Array.from(document.images, image => image.decode().catch(() => {})));
  }), 'page readiness');
  return page;
}

// A page hook may accidentally wait on a virtual timer that cannot fire until
// the next frame. Use a real deadline outside the page, even if Chrome is busy.
async function withDeadline<T>(work: Promise<T>, label: string): Promise<T> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`Timed out after 30s waiting for ${label}. Check for hooks waiting on virtual timers or animation frames.`)), 30_000);
    })]);
  } finally {
    clearTimeout(timeout);
  }
}

async function captureFrames(
  pages: Page[], options: RenderOptions, framesDirectory: string, log: Logger,
  stop: () => void, signal?: AbortSignal,
): Promise<CaptureResult> {
  const { frames: frameCount, fps } = options;
  const started = performance.now();
  let lastUpdate = started;
  let framesRendered = 0;
  let animationCount = 0;

  const workers = pages.map(async (page, worker) => {
    // Every page must run the intervening callbacks, even for frames captured by another page.
    for (let frame = 0; frame < frameCount; frame++) {
      signal?.throwIfAborted();
      const count = await withDeadline(page.evaluate(
        sample => window.chromeVideoRecorder.advance(sample),
        { frame, fps, time: frame * 1000 / fps },
      ), `frame ${frame}`);
      if (frame % pages.length !== worker) continue;
      animationCount = Math.max(animationCount, count);
      await page.screenshot({
        path: join(framesDirectory, `frame-${String(frame).padStart(8, '0')}.png`),
        type: 'png', animations: 'allow', caret: 'hide',
      });
      // Screenshots can finish out of order. Report completed writes, not frame indices.
      framesRendered++;
      const now = performance.now();
      if (framesRendered === 1 || now - lastUpdate >= 200 || framesRendered === frameCount) {
        lastUpdate = now;
        log(`Rendered ${framesRendered}/${frameCount} frames`, {
          type: 'progress', phase: 'rendering', framesRendered, totalFrames: frameCount,
        });
      }
    }
  });
  try {
    await Promise.all(workers);
  } catch (error) {
    // Interrupt other pages and drain outstanding PNG writes before removing the directory.
    stop();
    await Promise.allSettled(workers);
    throw error;
  }
  return { workers: pages.length, animationCount, renderSeconds: (performance.now() - started) / 1000 };
}

async function writeReport(
  options: RenderOptions, reportPath: string, capture: CaptureResult, encodingSeconds: number,
): Promise<void> {
  const { width, height, fps, duration, frames: frameCount } = options;
  await writeFile(reportPath, JSON.stringify({
    width, height, fps, requestedDuration: duration, duration: frameCount / fps,
    frames: frameCount, workers: capture.workers, animations: capture.animationCount, renderSeconds: capture.renderSeconds,
    encodingSeconds, firstSampleMs: 0, lastSampleMs: (frameCount - 1) * 1000 / fps,
  }, null, 2) + '\n');
}

async function cleanupFrames(framesDirectory: string, keepFrames: boolean, log: Logger): Promise<void> {
  if (keepFrames) log(`PNG frames: ${framesDirectory}`);
  else await rm(framesDirectory, { recursive: true, force: true });
}
