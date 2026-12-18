import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { constants, copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { trimVideo } from 'chrome-video-recorder/dist/encode.js';
import type { RenderEvent } from 'chrome-video-recorder/dist/progress.js';

export type Phase = 'queued' | 'launching' | 'starting' | 'rendering' | 'encoding' | 'completed' | 'failed' | 'cancelled';

export interface RenderRequest {
  source?: string;
  html?: string;
  audio?: string;
  resolution?: string;
  width?: number;
  height?: number;
  duration: number;
  fps: number;
  workers: number;
  outputDir?: string;
  filename?: string;
  format?: 'webm' | 'mp4';
  overwrite?: boolean;
}

export interface Job {
  id: string;
  trim?: { jobId: string; startFrame: number };
  phase: Phase;
  framesRendered: number;
  totalFrames: number;
  /** Where the video is saved; set when the job starts. */
  output?: string;
  error?: string;
  warnings: string[];
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
}

interface JobRecord {
  job: Job;
  request: RenderRequest;
  child?: ChildProcess;
  encoder?: AbortController;
  cancelRequested: boolean;
  listeners: Set<() => void>;
}

const finished: Phase[] = ['completed', 'failed', 'cancelled'];
export const isFinished = (job: Job) => finished.includes(job.phase);

// The CLI has no exports map, so its package.json is resolvable and dist/cli.js sits next to it.
// CHROME_VIDEO_RECORDER_CLI lets tests substitute a fake CLI that emits the same events.
const cliPath = process.env.CHROME_VIDEO_RECORDER_CLI
  ?? join(dirname(createRequire(import.meta.url).resolve('chrome-video-recorder/package.json')), 'dist', 'cli.js');

export function defaultOutputDir(): string {
  return join(homedir(), process.platform === 'darwin' ? 'Movies' : 'Videos', 'Chrome Video Recorder');
}

const records = new Map<string, JobRecord>();
const history = join(homedir(), '.chrome-video-recorder', 'renders');

// Keep only what the card needs. The page HTML and source URL can contain private data.
function remember({ job, request }: JobRecord): void {
  try {
    const output = resolve(job.output!);
    const file = statSync(output);
    const { duration, fps, workers, width, height, resolution, format } = request;
    const saved = { job: { ...job, output, warnings: [] }, settings: { duration, fps, workers, width, height, resolution, format },
      size: file.size, modified: file.mtimeMs };
    mkdirSync(history, { recursive: true, mode: 0o700 });
    writeFileSync(join(history, `${job.id}.json`), JSON.stringify(saved), { mode: 0o600, flag: 'wx' });
  } catch {
    job.warnings.push('The video was saved, but its preview may not reopen after a restart.');
  }
}

export function savedRender(id: string): { job: Job; settings: RenderRequest } | undefined {
  if (!/^[a-f0-9-]{36}$/.test(id)) return;
  try {
    const saved = JSON.parse(readFileSync(join(history, `${id}.json`), 'utf8'));
    if (saved.job.id !== id || saved.job.phase !== 'completed') return;
    const file = statSync(saved.job.output);
    // Never show a replacement video in an old conversation.
    if (file.size === saved.size && file.mtimeMs === saved.modified) return saved;
  } catch { /* Missing metadata or a moved video leaves this card unavailable. */ }
}

/** A free path named after the local date and time, such as video-2026-12-11-10-05-37.mp4. */
function datedOutput(request: RenderRequest): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  const dir = request.outputDir ?? defaultOutputDir();
  const taken = (path: string) => existsSync(path) || [...records.values()].some(r => r.job.output === path);
  // Renders started in the same second get -2, -3, and so on.
  for (let n = 1; ; n++) {
    const path = join(dir, `video-${stamp}${n > 1 ? `-${n}` : ''}.${request.format ?? 'webm'}`);
    if (!taken(path)) return path;
  }
}
const queue: JobRecord[] = [];
let running: JobRecord | undefined;

export function startJob(request: RenderRequest, trim?: Job['trim']): Job {
  const job: Job = {
    id: randomUUID(), trim, phase: 'queued', framesRendered: 0,
    totalFrames: Math.max(1, Math.round(request.duration * request.fps)),
    warnings: [], createdAt: Date.now(),
    // Named up front, so the view can show where the video goes while it renders.
    output: request.filename ? join(request.outputDir ?? defaultOutputDir(), request.filename) : datedOutput(request),
  };
  const record: JobRecord = { job, request, cancelRequested: false, listeners: new Set() };
  records.set(job.id, record);
  queue.push(record);
  // One render at a time: each keeps Chrome and FFmpeg busy.
  void runNext();
  return job;
}

export const getJob = (id: string) => records.get(id)?.job;

export const getRequest = (id: string) => records.get(id)?.request;

/** The most recently started job. Maps keep insertion order. */
export const newestJob = () => [...records.values()].at(-1)?.job;

export function cancelJob(id: string): Job | undefined {
  const record = records.get(id);
  if (!record || isFinished(record.job)) return record?.job;
  record.cancelRequested = true;
  if (record.child) record.child.kill('SIGTERM');
  else if (record.encoder) record.encoder.abort();
  else {
    queue.splice(queue.indexOf(record), 1);
    update(record, { phase: 'cancelled', finishedAt: Date.now() });
  }
  return record.job;
}

export function cancelAll(): void {
  for (const id of records.keys()) cancelJob(id);
}

/** Calls onUpdate after each change until the job finishes, seconds pass, or the signal aborts. */
export function waitForJob(id: string, seconds: number, onUpdate: (job: Job) => void, signal?: AbortSignal): Promise<Job> {
  const record = records.get(id)!;
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      record.listeners.delete(listener);
      signal?.removeEventListener('abort', done);
      resolve(record.job);
    };
    const listener = () => {
      onUpdate(record.job);
      if (isFinished(record.job)) done();
    };
    const timer = setTimeout(done, seconds * 1000);
    record.listeners.add(listener);
    signal?.addEventListener('abort', done, { once: true });
    if (isFinished(record.job) || seconds <= 0 || signal?.aborted) done();
  });
}

function update(record: JobRecord, changes: Partial<Job>): void {
  Object.assign(record.job, changes);
  if (changes.phase === 'completed') remember(record);
  for (const listener of [...record.listeners]) listener();
}

async function runNext(): Promise<void> {
  if (running) return;
  const record = queue.shift();
  if (!record) return;
  running = record;
  // The CLI emits nothing while Chrome launches and the page loads.
  const { job, request } = record;
  update(record, { phase: job.trim ? 'encoding' : 'launching', startedAt: Date.now() });
  let sceneDir: string | undefined;
  try {
    if (job.trim) {
      const input = savedRender(job.trim.jobId)?.job.output;
      if (!input) throw new Error('The original video was moved or replaced.');
      record.encoder = new AbortController();
      sceneDir = await mkdtemp(join(dirname(job.output!), '.trim-'));
      const clip = join(sceneDir, `clip.${request.format}`);
      await trimVideo(input, job.trim.startFrame, job.totalFrames, request.fps, clip, request.format!, record.encoder.signal);
      await copyFile(clip, job.output!, constants.COPYFILE_EXCL);
      update(record, { phase: 'completed', framesRendered: job.totalFrames, finishedAt: Date.now() });
      return;
    }
    let source = record.request.source!;
    if (record.request.html !== undefined) {
      sceneDir = await mkdtemp(join(tmpdir(), 'chrome-video-recorder-'));
      source = join(sceneDir, 'scene.html');
      await writeFile(source, record.request.html);
    }
    await runCli(record, source);
  } catch (error) {
    if (record.cancelRequested) update(record, { phase: 'cancelled', finishedAt: Date.now() });
    else update(record, { phase: 'failed', error: error instanceof Error ? error.message : String(error), finishedAt: Date.now() });
  } finally {
    if (sceneDir) await rm(sceneDir, { recursive: true, force: true });
    running = undefined;
    void runNext();
  }
}

function cliArgs({ job, request }: JobRecord, source: string): string[] {
  const size = request.resolution
    ? ['--resolution', request.resolution]
    : ['--width', String(request.width ?? 1280), '--height', String(request.height ?? 720)];
  return [cliPath, source, ...size, '--duration', String(request.duration), '--fps', String(request.fps),
    '--workers', String(request.workers),
    ...(request.audio ? ['--audio', request.audio] : []),
    // An -o ending in .webm or .mp4 is an exact file whose extension sets the format.
    '-o', job.output!,
    ...(request.overwrite ? ['--overwrite'] : []), '--json-progress'];
}

function runCli(record: JobRecord, source: string): Promise<void> {
  return new Promise(resolve => {
    const child = spawn(process.execPath, cliArgs(record, source), { stdio: ['ignore', 'pipe', 'pipe'] });
    record.child = child;
    let stdout = '';
    child.stdout!.on('data', chunk => { stdout += chunk; });
    createInterface({ input: child.stderr! }).on('line', line => handleEvent(record, line));
    child.on('error', error => { record.job.error ??= error.message; });
    child.on('close', code => {
      record.child = undefined;
      const finishedAt = Date.now();
      if (code === 0) update(record, { phase: 'completed', output: record.job.output ?? stdout.trim(), finishedAt });
      else if (record.cancelRequested || code === 130 || code === 143) update(record, { phase: 'cancelled', finishedAt });
      else update(record, { phase: 'failed', error: record.job.error ?? `The renderer exited with code ${code}.`, finishedAt });
      resolve();
    });
  });
}

function handleEvent(record: JobRecord, line: string): void {
  let event: RenderEvent & { message?: string };
  try { event = JSON.parse(line); } catch { return; }
  const message = event.message?.replace(/^chrome-video-recorder: /, '');
  if (event.type === 'progress') {
    // The last-frame rendering event is always followed by an encoding event with the same count.
    if (event.phase === 'rendering' && event.framesRendered === event.totalFrames) return;
    update(record, { phase: event.phase, framesRendered: event.framesRendered, totalFrames: event.totalFrames });
  } else if (event.type === 'completed') {
    record.job.output = event.output;
  } else if (event.type === 'warning' && message) {
    update(record, { warnings: [...record.job.warnings, message] });
  } else if (event.type === 'error' && message) {
    record.job.error = message;
  }
}
