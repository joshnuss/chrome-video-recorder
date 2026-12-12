import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// Hosts' default content policy lets the view play media only from data: URLs, so previews stay small.
const MAX_PREVIEW_BYTES = 4_000_000;
const MAX_BITRATE = 1_500_000;
const MIN_BITRATE = 150_000;
const SCALE = "scale='min(854,iw)':'min(480,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2";
const THUMBNAIL_COUNT = 10;
const THUMBNAIL_SCALE = "scale='min(192,iw)':'min(108,ih)':force_original_aspect_ratio=decrease";

export interface Preview {
  poster?: string;
  video?: string;
  /** Evenly spaced frames across the video as JPEG data URLs, for the timeline scrubber. */
  thumbnails?: string[];
}

function ffmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr!.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error(stderr.trim() || `ffmpeg exited with code ${code}`)));
  });
}

async function dataUrl(file: string, mimeType: string): Promise<string> {
  return `data:${mimeType};base64,${(await readFile(file)).toString('base64')}`;
}

/**
 * A poster frame and a small VP9 WebM of the video, as data URLs.
 * VP9 is the one encoder the renderer already requires, and every Chromium and Safari view plays it.
 * Long videos that would not fit at a watchable bitrate get only the poster.
 */
export async function createPreview(file: string, duration: number): Promise<Preview> {
  const dir = await mkdtemp(join(tmpdir(), 'chrome-video-recorder-preview-'));
  try {
    const preview: Preview = {};
    const poster = join(dir, 'poster.jpg');
    await ffmpeg(['-ss', String(duration / 2), '-i', file, '-frames:v', '1', '-vf', SCALE, '-q:v', '3', poster]);
    preview.poster = await dataUrl(poster, 'image/jpeg');

    await ffmpeg([
      '-i', file,
      '-vf', `fps=${THUMBNAIL_COUNT - 1}/${duration}:start_time=0:round=up,${THUMBNAIL_SCALE}`,
      '-frames:v', String(THUMBNAIL_COUNT - 1),
      '-q:v', '6',
      join(dir, 'thumb-%02d.jpg'),
    ]);
    // Extract the final frame explicitly so the right edge always shows the animation's end state.
    await ffmpeg([
      '-sseof', `-${Math.min(1, duration)}`,
      '-i', file,
      '-vf', THUMBNAIL_SCALE,
      '-update', '1',
      '-q:v', '6',
      join(dir, `thumb-${String(THUMBNAIL_COUNT).padStart(2, '0')}.jpg`),
    ]);
    const thumbs = (await readdir(dir)).filter(name => name.startsWith('thumb-')).sort();
    if (thumbs.length > 0) {
      preview.thumbnails = await Promise.all(thumbs.map(name => dataUrl(join(dir, name), 'image/jpeg')));
    }

    const bitrate = Math.min(MAX_BITRATE, Math.floor((MAX_PREVIEW_BYTES * 8 * 0.85) / duration));
    if (bitrate >= MIN_BITRATE) {
      const video = join(dir, 'preview.webm');
      await ffmpeg(['-i', file, '-an', '-vf', SCALE, '-c:v', 'libvpx-vp9', '-b:v', String(bitrate),
        '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', video]);
      if ((await stat(video)).size <= MAX_PREVIEW_BYTES) preview.video = await dataUrl(video, 'video/webm');
    }
    return preview;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Shows the file in Finder or Explorer, or opens its folder on Linux. */
export function revealFile(file: string): Promise<void> {
  const [command, args] = process.platform === 'darwin' ? ['open', ['-R', file]]
    : process.platform === 'win32' ? ['explorer', [`/select,${file}`]]
    : ['xdg-open', [dirname(file)]];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', reject);
    child.on('spawn', () => { child.unref(); resolve(); });
  });
}
