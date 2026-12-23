import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

// Preview bytes travel through the MCP bridge, so keep each response small.
const MAX_PREVIEW_BYTES = 4_000_000;
const AUDIO_BITRATE = 64_000;
const MAX_BITRATE = 1_500_000;
const MIN_BITRATE = 150_000;
const SCALE = "scale='min(854,iw)':'min(480,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2";
const THUMBNAIL_COUNT = 10;
const THUMBNAIL_SCALE = "scale='min(192,iw)':'min(108,ih)':force_original_aspect_ratio=decrease";

export interface Preview {
  poster?: string;
  video?: string;
  hasAudio?: boolean;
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

/** Some hosts allow inline images but not video. Sample at most 12 fps for their silent player. */
export async function previewFrames(file: string, duration: number): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), 'chrome-video-recorder-frames-'));
  try {
    const count = Math.min(180, Math.ceil(duration * 12));
    await ffmpeg(['-i', file, '-vf', `fps=${count}/${duration}:start_time=0:round=up,scale='min(640,iw)':'min(360,ih)':force_original_aspect_ratio=decrease`,
      '-frames:v', String(count), '-q:v', '6', join(dir, '%03d.jpg')]);
    const paths = (await readdir(dir)).sort().map(name => join(dir, name));
    const sizes = await Promise.all(paths.map(path => stat(path)));
    const stride = Math.max(1, Math.ceil(paths.length * Math.max(...sizes.map(s => s.size)) / MAX_PREVIEW_BYTES));
    return Promise.all(paths.filter((_, i) => i % stride === 0).map(path => dataUrl(path, 'image/jpeg')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Prefer H.264 for embedded players that cannot decode VP9. WebM-only installations can still preview.
 * Long videos that would not fit at a watchable bitrate get only the poster.
 */
export async function createPreview(file: string, duration: number): Promise<Preview> {
  const dir = await mkdtemp(join(tmpdir(), 'chrome-video-recorder-preview-'));
  try {
    const preview: Preview = {};
    const poster = join(dir, 'poster.jpg');
    await ffmpeg(['-i', file, '-frames:v', '1', '-vf', SCALE, '-q:v', '3', poster]);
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

    // Some installations only have ffmpeg. Keep optional audio in that case too.
    preview.hasAudio = await run('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=index', '-of', 'csv=p=0', file])
      .then(({ stdout }) => Boolean(stdout.trim()), () => undefined);
    const audioBitrate = preview.hasAudio === false ? 0 : AUDIO_BITRATE;
    const bitrate = Math.min(MAX_BITRATE, Math.floor((MAX_PREVIEW_BYTES * 8 * 0.85) / duration) - audioBitrate);
    if (bitrate >= MIN_BITRATE) {
      const args = ['-i', file, '-vf', SCALE, '-b:v', String(bitrate), '-b:a', String(AUDIO_BITRATE)];
      let video = join(dir, 'preview.mp4');
      try {
        await ffmpeg([...args, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-movflags', '+faststart', video]);
      } catch {
        video = join(dir, 'preview.webm');
        await ffmpeg([...args, '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', video]);
      }
      if ((await stat(video)).size <= MAX_PREVIEW_BYTES) preview.video = await dataUrl(video, video.endsWith('.mp4') ? 'video/mp4' : 'video/webm');
    }
    return preview;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const run = promisify(execFile);

// X11 asks the clipboard owner for data at paste time. Serve both Nemo's
// copy operation and the standard URI list until another owner takes over.
function copyWithGtk(uri: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-I', '-c', String.raw`
import sys, gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk, Gdk

uri = sys.argv[1].encode()
formats = {'x-special/gnome-copied-files': b'copy\n' + uri, 'text/uri-list': uri + b'\r\n'}
def send(widget, data, info, time):
    target = data.get_target()
    data.set(target, 8, formats[target.name()])

owner = Gtk.Invisible()
owner.connect('selection-get', send)
owner.connect('selection-clear-event', lambda *_: Gtk.main_quit())
for name in formats:
    Gtk.selection_add_target(owner, Gdk.SELECTION_CLIPBOARD, Gdk.Atom.intern(name, False), 0)
if not Gtk.selection_owner_set(owner, Gdk.SELECTION_CLIPBOARD, Gdk.CURRENT_TIME):
    sys.exit(1)
Gdk.flush()
print('ready', flush=True)
Gtk.main()
`, uri], { env: { ...process.env, GDK_BACKEND: 'x11' }, stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => child.kill(), 5000);
    child.once('error', reject);
    child.once('close', () => {
      clearTimeout(timer);
      reject(new Error('GTK clipboard unavailable'));
    });
    child.stdout.once('data', () => {
      clearTimeout(timer);
      child.stdout.destroy();
      child.unref();
      resolve();
    });
  });
}

/** Use the desktop's file-copy format so the original video stays on disk until paste. */
export async function copyVideo(file: string): Promise<void> {
  if (!(await stat(file)).isFile()) throw new Error('Video unavailable');
  if (process.platform === 'darwin') {
    await run('osascript', ['-l', 'JavaScript', '-e', `
      ObjC.import('AppKit');
      function run(argv) {
        const files = $.NSArray.arrayWithObject($.NSURL.fileURLWithPath(argv[0]));
        const board = $.NSPasteboard.generalPasteboard;
        board.clearContents;
        if (!board.writeObjects(files)) throw Error('Copy failed');
      }`, file], { timeout: 5000 });
    return;
  }
  if (process.platform === 'win32') {
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', `
      $ErrorActionPreference = 'Stop'
      Add-Type -AssemblyName System.Windows.Forms
      $files = New-Object System.Collections.Specialized.StringCollection
      [void]$files.Add($env:CVR_VIDEO)
      [System.Windows.Forms.Clipboard]::SetFileDropList($files)`],
    { env: { ...process.env, CVR_VIDEO: file }, windowsHide: true, timeout: 5000 });
    return;
  }
  const uri = pathToFileURL(file).href;
  // The CLI helpers can advertise only one format at a time.
  const cinnamon = /cinnamon/i.test(process.env.XDG_CURRENT_DESKTOP ?? '');
  const type = cinnamon ? 'x-special/gnome-copied-files' : 'text/uri-list';
  const data = cinnamon ? `copy\n${uri}` : `${uri}\r\n`;
  if (process.env.WAYLAND_DISPLAY) {
    try {
      return await writeClipboard('wl-copy', ['--type', type], data);
    } catch (error) {
      if (!process.env.DISPLAY) throw error;
    }
  }
  try {
    await copyWithGtk(uri);
  } catch {
    await writeClipboard('xclip', ['-selection', 'clipboard', '-t', type], data);
  }
}

function writeClipboard(command: string, args: string[], data: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'], timeout: 5000, windowsHide: true });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve() : reject(new Error('Clipboard unavailable')));
    child.stdin.on('error', reject);
    child.stdin.end(data);
  });
}

/** Ask the desktop to select the video, falling back to its folder on Linux. */
export async function revealFile(file: string): Promise<void> {
  if (process.platform === 'linux') {
    try {
      await run('gdbus', ['call', '--session', '--dest', 'org.freedesktop.FileManager1',
        '--object-path', '/org/freedesktop/FileManager1', '--method', 'org.freedesktop.FileManager1.ShowItems',
        JSON.stringify([pathToFileURL(file).href]), ''], { timeout: 5000 });
    } catch {
      try {
        await run('xdg-open', [dirname(file)], { timeout: 10000 });
      } catch {
        throw new Error(`Open this folder manually: ${dirname(file)}`);
      }
    }
    return;
  }
  const [command, args] = process.platform === 'darwin' ? ['open', ['-R', file]]
    : process.platform === 'win32' ? ['explorer', [`/select,${file}`]]
    : ['xdg-open', [dirname(file)]];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', reject);
    child.on('spawn', () => { child.unref(); resolve(); });
  });
}
