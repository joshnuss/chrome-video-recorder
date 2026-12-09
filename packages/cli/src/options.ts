import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { resolveResolution } from './resolutions.js';
import { resolveSource } from './source.js';

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 720;

export interface RenderOptions {
  width: number;
  height: number;
  fps: number;
  duration: number;
  frames: number;
  output: string;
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
      output: { type: 'string', short: 'o', default: 'videos' },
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
  const duration = positive('duration', values.duration);
  const frames = Math.max(1, Math.round(duration * fps));
  if (!Number.isSafeInteger(frames)) throw new Error('Duration × FPS exceeds the supported frame count.');
  if (!values.output.trim()) throw new Error('--output must be a non-empty directory path.');

  const source = resolveSource(values.url ?? positionals[0], values.url !== undefined);

  const options: RenderOptions = {
    width, height, fps, duration, frames, source,
    output: resolve(values.output), headed: values.headed, keepFrames: values['keep-frames'],
  };
  return { kind: 'render', options, dryRun: values['dry-run'], jsonProgress: values['json-progress'] };
}
