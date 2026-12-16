# Chrome Video Recorder

Render web pages, CSS animations and JavaScript scenes to MP4 or WebM using the [CLI](#cli), [MCP server](#mcp-server), or [agent plugin](#agent-plugin).

## Sponsors

This project is sponsored by [Craft Roulette](http://craftroulette.live)

## Features

- 4K support.
- 120+ fps framerate.
- Avoids FOCs. Waits for CSS, fonts and images to load.
- Avoids lags. Prevents CPU slowdowns from causing laggy videos.
- Runs headless.

## Playwright Comparison

This CLI produces more predictable frames and timing than Playwright’s real-time video recording.

It seeks animations to exact timestamps and captures every frame, so a 10-second video at 120 FPS contains 1,200 frames—even if rendering takes longer on a slower machine.

## Setup

Requires Node.js 20.19–20.x or 22.12+ and two programs on your computer:

- **Google Chrome**, from [google.com/chrome](https://www.google.com/chrome/).
- **FFmpeg** with VP9 (`libvpx-vp9`) for WebM and H.264 (`libx264`) for MP4. The standard builds below include it.

| System | Install FFmpeg |
| --- | --- |
| macOS | `brew install ffmpeg` |
| Windows | `winget install Gyan.FFmpeg` |
| Debian/Ubuntu | `sudo apt install ffmpeg` |

## CLI

```sh
npm install chrome-video-recorder
```

Render a URL at 4K and 120 FPS.

```sh
npx chrome-video-recorder \
  --url http://localhost:5173/demo.html \
  --resolution 4k \
  --duration 10 \
  --fps 120 \
  --output example.mp4
```

Or specify custom dimensions directly with `--width` and `--height`:

```sh
npx chrome-video-recorder \
  --url http://localhost:5173/demo.html \
  --width 3840 \
  --height 2160 \
  --duration 10 \
  --fps 120 \
  --output example.webm
```

See [CLI options](#cli-options) and [resolution presets](#resolution-presets).

## MCP server

For clients that use `mcpServers`, add this entry to your MCP settings.

```json
{
  "mcpServers": {
    "chrome-video-recorder": { "command": "npx", "args": ["-y", "@chrome-video-recorder/mcp"] }
  }
}
```

### Example prompts

> Record 10 seconds of `http://localhost:5173` at 60 fps and save it as an MP4.

> Create a 5-second CSS animation of a sunrise and render it in 4K.

> Render that sunrise again as a vertical MP4 for Instagram Reels.

### Server details

- **Tools** — `render_video`, `get_render`, `cancel_render`
- **Prompt** — `create_video` helps write HTML/CSS animations.
- **Output** — `~/Movies/Chrome Video Recorder` on macOS, `~/Videos/Chrome Video Recorder` elsewhere.
- **Transport** — stdio by default. Use `--http` for Streamable HTTP on port 3001 or `$PORT`.
- **Previews** — In stdio mode, the player streams from localhost or falls back to inline previews. The server stores render metadata in `~/.chrome-video-recorder/renders/` to reopen previews after a restart.

## Agent plugin

The plugin adds two skills, `author-video` for writing HTML/CSS animations and `render-video` for rendering them with the CLI.

### Claude Code

```sh
claude plugin marketplace add joshnuss/chrome-video-recorder
claude plugin install chrome-video-recorder@chrome-video-recorder
```

### Codex

Run `codex plugin marketplace add joshnuss/chrome-video-recorder`, then install Chrome Video Recorder from the Plugins directory.

### Amp

Copy the folder into your plugins directory, then reload configuration.

```sh
git clone --depth 1 https://github.com/joshnuss/chrome-video-recorder /tmp/chrome-video-recorder
cp -R /tmp/chrome-video-recorder/plugin ~/.config/amp/plugins/chrome-video-recorder
```

## CLI options

| Option | Default | Description |
| --- | --- | --- |
| `-u, --url` | Required* | Page to render |
| `-r, --resolution` | | Resolution preset (see below); cannot be combined with `--width` or `--height` |
| `--width` | `1280` | Viewport and video width in pixels |
| `--height` | `720` | Viewport and video height in pixels |
| `-d, --duration` | `10` | Video duration in seconds |
| `--fps` | `120` | Frames per second |
| `-o, --output` | `./videos` | Output folder, or a `.webm`/`.mp4` file path. The extension picks the format; for folders, file names are generated |
| `-f, --format` | `webm` | `webm` (VP9, 4:4:4) or `mp4` (H.264, 4:2:0, needs an even width and height) |
| `--overwrite` | Off | Replace an existing output file |
| `--headed` | Off | Show Chrome |
| `--keep-frames` | Off | Retain PNG frames |
| `--json-progress` | Off | Write JSON events to stderr |
| `--dry-run` | Off | Print settings without rendering |
| `-h, --help` | | Show usage |
| `-v, --version` | | Show version |

*Omit `--url` when using a positional source.

### Resolution Presets

Pass any preset name (case-insensitive) to `-r` or `--resolution`:

| Preset | Dimensions | Description |
| --- | --- | --- |
| `360p` | 640 × 360 | Low (16:9) |
| `480p` | 854 × 480 | SD (16:9) |
| `720p` | 1280 × 720 | HD (16:9) |
| `1080p` | 1920 × 1080 | Full HD (16:9) |
| `1440p` | 2560 × 1440 | QHD (16:9) |
| `4k` | 3840 × 2160 | UHD 4K (16:9) |
| `5k` | 5120 × 2880 | 5K (16:9) |
| `8k` | 7680 × 4320 | UHD 8K (16:9) |
| `instagram` | 1080 × 1080 | Instagram square (1:1) |
| `instagram-portrait` | 1080 × 1350 | Instagram portrait (4:5) |
| `instagram-story` | 1080 × 1920 | Instagram Story / Reel (9:16) |
| `tiktok` | 1080 × 1920 | TikTok (9:16) |
| `youtube` | 1920 × 1080 | YouTube (16:9) |
| `youtube-shorts` | 1080 × 1920 | YouTube Shorts (9:16) |

## How it works

- The main document advances in steps of `1000 / fps` milliseconds, starting at zero. Ten seconds at 120 FPS
  produces 1,200 frames, even when rendering takes longer than ten seconds.
- Fractional durations round to a whole frame, with a minimum of one frame.
- PNG frames require temporary disk space and are removed unless `--keep-frames`
  is set. WebM uses VP9 with 4:4:4 color and MP4 uses H.264 with 4:2:0 color, both at CRF 18; output is not lossless.
- The recorder controls CSS animations, transitions and Web Animations on the
  default document timeline, including animations created during capture.
- Before page scripts run, the recorder takes control of `requestAnimationFrame`,
  `setTimeout`, `setInterval`, their cancellation functions, `performance.now()`,
  `Date` and `document.timeline.currentTime`. Timers run at their scheduled times,
  even between frames. Each frame runs one batch of animation callbacks.
- Embedded video, animated images, workers, iframes, audio and scroll-driven
  timelines are outside this clock. No audio is recorded.

### Canvas, WebGL and JavaScript

Use elapsed time for motion. For example, this draws a bar that grows by 100 pixels
per second at any output FPS. A fixed increment per callback would change speed
when you change FPS.

```html
<canvas width="1280" height="720"></canvas>
<script>
  const ctx = document.querySelector('canvas').getContext('2d');
  function draw(time) {
    ctx.fillRect(0, 0, time / 10, 80);
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);
</script>
```

The same timing applies to Three.js WebGL scenes using
`renderer.setAnimationLoop(time => ...)`. WebGL availability depends on Chrome
and its graphics configuration.

### Optional readiness hooks

Network requests, asset decoding and other asynchronous work can finish at
different times across runs. Set these hooks during page load to tell the recorder
when it can capture. Ordinary animation loops need neither hook.

```js
if (window.chromeVideoRecorder) {
  window.chromeVideoRecorder.ready = loadSceneAssets();
  window.chromeVideoRecorder.renderFrame = async ({ time, frame, fps }) => {
    await drawSceneAt(time);
  };
}
```

The recorder awaits `ready` once before frame zero, then waits for fonts and
images. It calls `renderFrame` after each animation callback batch and awaits
its result before taking the screenshot. `frame` starts at zero and `time` is
`frame * 1000 / fps` in milliseconds. Use the hook as the drawing loop or to
wait for work started by the page. A rejected hook fails the render. Virtual
time stays fixed while a hook runs, so waiting for another timer or animation
frame will stall it. Page readiness and each frame have a 30-second real-time
deadline.

## Development Usage

Link to local binary

```sh
gh clone joshnuss/chrome-video-recorder
cd chrome-video-recorder
pnpm install
pnpm run build
cd packages/cli
npm link
```

The CLI lives in `packages/cli`. Run `pnpm test` or `pnpm dev` from the repository root.

### Releasing

Releases use [Changesets](https://changesets.dev). In a pull request that changes a published package, run `pnpm changeset` and describe the change. After it merges, GitHub Actions opens or updates a "Version Packages" pull request that bumps versions and changelogs. Merging that pull request publishes the new versions to npm.

## License

MIT
