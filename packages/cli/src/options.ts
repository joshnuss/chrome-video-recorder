import { parseArgs } from 'node:util';
import { statSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { resolveResolution } from './resolutions.js';
import { resolveSource } from './source.js';

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 720;

export const FORMATS = ['webm', 'mp4'] as const;
export type Format = typeof FORMATS[number];

export interface RenderOptions {
  width: number;
  height: number;
  fps: number;
  workers: number;
  duration: number;
  frames: number;
  /** Folder for the video and its report. */
  output: string;
  /** Exact video path when -o names a .webm or .mp4 file; otherwise the name is generated. */
  file?: string;
  format: Format;
  audio?: string;
  overwrite: boolean;
  headed: boolean;
  keepFrames: boolean;
  source: string;
}

function positive(name: string, value: string, integer = false): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || (integer && !Number.isSafeInteger(number))) {
    throw new Error(`--${name} must be a positive ${integer ? 'integer' : 'number'}.`);
  }
  return number;
}

export type Command =
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'render'; options: RenderOptions; dryRun: boolean; jsonProgress: boolean };

export function parseOptions(args: string[]): Command {
  const { values, positionals } = parseArgs({
    args,
    options: {
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
      url: { type: 'string', short: 'u' },
      resolution: { type: 'string', short: 'r' },
      width: { type: 'string' },
      height: { type: 'string' },
      duration: { type: 'string', short: 'd', default: '10' },
      fps: { type: 'string', default: '120' },
      workers: { type: 'string', default: '1' },
      output: { type: 'string', short: 'o', default: 'videos' },
      format: { type: 'string', short: 'f' },
      audio: { type: 'string' },
      overwrite: { type: 'boolean', default: false },
      headed: { type: 'boolean', default: false },
      'keep-frames': { type: 'boolean', default: false },
      'json-progress': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: true,
  });
  if (values.help) return { kind: 'help' };
  if (values.version) return { kind: 'version' };
  if (positionals.length > 1) throw new Error('Expected at most one source URL or HTML file.');
  if (values.url !== undefined && positionals.length) throw new Error('Use --url or a positional source, not both.');
  let width: number;
  let height: number;
  if (values.resolution !== undefined) {
    if (values.width !== undefined || values.height !== undefined) {
      throw new Error('Use --resolution or --width/--height, not both.');
    }
    ({ width, height } = resolveResolution(values.resolution));
  } else {
    width = values.width !== undefined ? positive('width', values.width, true) : DEFAULT_WIDTH;
    height = values.height !== undefined ? positive('height', values.height, true) : DEFAULT_HEIGHT;
  }
  const fps = positive('fps', values.fps, true);
  const workers = positive('workers', values.workers, true);
  const duration = positive('duration', values.duration);
  const frames = Math.max(1, Math.round(duration * fps));
  if (!Number.isSafeInteger(frames)) throw new Error('Duration × FPS exceeds the supported frame count.');
  if (!values.output.trim()) throw new Error('--output must be a non-empty directory or file path.');
  if (values.format !== undefined && !(FORMATS as readonly string[]).includes(values.format.toLowerCase())) {
    throw new Error(`--format must be one of: ${FORMATS.join(', ')}.`);
  }
  // A path ending in a video extension is the video file; anything else is a folder.
  const extension = extname(values.output).slice(1).toLowerCase();
  const fileFormat = (FORMATS as readonly string[]).includes(extension) ? extension as Format : undefined;
  const requested = values.format?.toLowerCase() as Format | undefined;
  if (fileFormat && requested && fileFormat !== requested) {
    throw new Error(`--output ends in .${fileFormat} but --format is ${requested}. Use one or the other.`);
  }
  const format: Format = fileFormat ?? requested ?? 'webm';
  // H.264 in MP4 uses 4:2:0 color so QuickTime, Safari, and phones can play it, which needs even dimensions.
  if (format === 'mp4' && (width % 2 || height % 2)) {
    throw new Error(`MP4 needs an even width and height; got ${width} × ${height}.`);
  }

  const source = resolveSource(values.url ?? positionals[0], values.url !== undefined);
  const audio = values.audio === undefined ? undefined : resolve(values.audio);
  if (audio && !statSync(audio, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`--audio must point to a local file: ${audio}`);
  }

  const options: RenderOptions = {
    width, height, fps, workers, duration, frames, source,
    ...(audio && { audio }),
    output: fileFormat ? dirname(resolve(values.output)) : resolve(values.output),
    ...(fileFormat && { file: resolve(values.output) }),
    format, overwrite: values.overwrite, headed: values.headed, keepFrames: values['keep-frames'],
  };
  return { kind: 'render', options, dryRun: values['dry-run'], jsonProgress: values['json-progress'] };
}
