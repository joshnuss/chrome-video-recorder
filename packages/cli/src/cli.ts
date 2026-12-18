#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseOptions } from './options.js';
import { createLogger } from './progress.js';
import { RESOLUTIONS } from './resolutions.js';
import { installSignalHandlers, RenderCancelled } from './signals.js';

const resolutionLines = Object.entries(RESOLUTIONS)
  .map(([name, { width, height, description }]) =>
    `  ${name.padEnd(20)} ${`${width}x${height}`.padEnd(11)} ${description}`)
  .join('\n');

const help = `Usage: chrome-video-recorder --url <URL> [options]
       chrome-video-recorder <URL | HTML_FILE> [options]

Render CSS and JavaScript animations at exact frame timestamps, then encode a WebM or MP4 video.
A source is required. To try the development demo, run npm run dev and pass
--url http://127.0.0.1:5173/demo.html.

Options:
  -u, --url <URL>          HTTP(S) page to render
  -r, --resolution <name>  Resolution preset (case-insensitive; cannot combine with --width/--height)
  --width <pixels>         Viewport/video width (default: 1280)
  --height <pixels>        Viewport/video height (default: 720)
  -d, --duration <sec>     Video duration, not render time (default: 10)
  --fps <number>           Samples/output frames per second (default: 120)
  --workers <number>       Parallel Chrome instances for deterministic scenes (default: 1)
  -o, --output <path>      Output folder, or a .webm/.mp4 file path (default: ./videos)
  -f, --format <format>    webm or mp4 (default: webm, or the --output extension)
  --audio <file>           Local audio track, trimmed or padded with silence to fit the video
  --overwrite              Replace an existing --output file
  --headed                 Show Chrome while rendering
  --keep-frames            Keep the individual PNG screenshots
  --json-progress          Write newline-delimited JSON events to stderr
  --dry-run                Print the render plan as JSON without launching Chrome
  -h, --help               Show this help
  -v, --version            Show version

Resolutions:
${resolutionLines}

Examples:
  chrome-video-recorder --url http://localhost:5173 --resolution 1080p --fps 120 --duration 10
  chrome-video-recorder --url http://localhost:5173 -r instagram
  chrome-video-recorder ./scene.html -o ./renders --keep-frames
  chrome-video-recorder ./scene.html -r tiktok --audio music.mp3 -o intro.mp4
  chrome-video-recorder http://localhost:5173 --width 1080 --height 1920

Requires Google Chrome and system FFmpeg with libvpx-vp9 (WebM) or libx264 (MP4).
When --output is a folder, the file name is generated. Rendering may be slower than real time.
Controls main-document CSS, Web Animations, timers and animation frames.
Embedded video playback is unsynchronized.
`;

let log = createLogger(process.argv.slice(2).includes('--json-progress'));

try {
  const parsed = parseOptions(process.argv.slice(2));
  if (parsed.kind === 'help') {
    console.log(help);
  } else if (parsed.kind === 'version') {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(pkg.version);
  } else {
    log = createLogger(parsed.jsonProgress);
    if (parsed.dryRun) {
      console.log(JSON.stringify({
        ...parsed.options,
        actualDuration: parsed.options.frames / parsed.options.fps,
      }, null, 2));
    } else {
      // Help, version, validation and dry-run do not load Playwright.
      const cancellation = installSignalHandlers();
      try {
        const { render } = await import('./render.js');
        const output = await render(parsed.options, log, cancellation.signal);
        // Progress goes to stderr; stdout contains only the finished video path.
        console.log(output);
      } finally {
        cancellation.dispose();
      }
    }
  }
} catch (error) {
  log(`chrome-video-recorder: ${error instanceof Error ? error.message : String(error)}`, { type: 'error' });
  process.exitCode = error instanceof RenderCancelled ? error.exitCode : 1;
}
