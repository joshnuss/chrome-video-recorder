import { spawn } from 'node:child_process';
import { join } from 'node:path';
import type { Format, RenderOptions } from './options.js';

export const audioEncoder = { webm: 'libopus', mp4: 'aac' };

const codecArgs: Record<Format, string[]> = {
  webm: ['-c:v', 'libvpx-vp9', '-crf', '18', '-b:v', '0', '-pix_fmt', 'yuv444p', '-deadline', 'good', '-cpu-used', '4'],
  // 4:2:0 and faststart so QuickTime, Safari, phones, and upload pages play it.
  mp4: ['-c:v', 'libx264', '-crf', '18', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'],
};

export async function encode(
  directory: string, output: string, { frames, fps, format, audio }: Pick<RenderOptions, 'frames' | 'fps' | 'format' | 'audio'>,
  signal?: AbortSignal,
): Promise<void> {
  // One input image per output frame. No fps filter or real-time resampling.
  return runEncoder([
    '-framerate', String(fps), '-start_number', '0',
    '-i', join(directory, 'frame-%08d.png'),
    // A frame limit can stop FFmpeg before it finishes encoding the audio.
    ...(audio ? [
      '-protocol_whitelist', 'file', '-i', audio, '-map', '0:v:0', '-map', '1:a:0',
      '-c:a', audioEncoder[format], '-af', 'apad', '-t', String(frames / fps),
    ] : ['-frames:v', String(frames)]),
  ], output, format, signal);
}

export function trimVideo(
  input: string, start: number, count: number, fps: number, output: string, format: Format, signal: AbortSignal,
): Promise<void> {
  // Stream copying would start at a keyframe. Count decoded frames even for rounded WebM timestamps.
  return runEncoder([
    '-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-c:a', audioEncoder[format],
    '-vf', `trim=start_frame=${start}:end_frame=${start + count},setpts=N/(${fps}*TB)`, '-r', String(fps),
    '-af', `atrim=start=${start / fps}:end=${(start + count) / fps},asetpts=PTS-STARTPTS`,
    '-abort_on', 'empty_output_stream',
  ], output, format, signal);
}

async function runEncoder(
  args: string[], output: string, format: Format, signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const child = spawn('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-n',
      ...args, ...codecArgs[format], output,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    let killTimer: NodeJS.Timeout | undefined;
    let spawnError: Error | undefined;
    const abort = () => {
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 5000);
      killTimer.unref();
    };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-8000); });
    child.on('error', error => { spawnError = error; });
    // Wait for FFmpeg to stop using the frames before allowing filesystem cleanup.
    child.on('close', (code, exitSignal) => {
      signal?.removeEventListener('abort', abort);
      clearTimeout(killTimer);
      if (signal?.aborted) reject(signal.reason);
      else if (spawnError) reject(spawnError);
      else if (code === 0) resolve();
      else reject(new Error(`FFmpeg exited with ${exitSignal ?? code}: ${errors}`));
    });
  });
}
