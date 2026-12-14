# Chrome Video Recorder

Record browser and outputs high-quality video.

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

Then install the CLI:

```sh
npm install chrome-video-recorder
```

## Usage

Render a video for any URL:

```sh
chrome-video-recorder \
  --url http://localhost:5173/demo.html \
  --resolution 4k \
  --duration 10 \
  --fps 120 \
  --output example.mp4
```

Or specify custom dimensions directly with `--width` and `--height`:

```sh
chrome-video-recorder \
  --url http://localhost:5173/demo.html \
  --width 3840 \
  --height 2160 \
  --duration 10 \
  --fps 120 \
  --output example.webm
```

## Options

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

- Animations are paused and sampled at exact timestamps. Ten seconds at 120 FPS
  produces 1,200 frames, even when rendering takes longer than ten seconds.
- Fractional durations round to a whole frame, with a minimum of one frame.
- PNG frames require temporary disk space and are removed unless `--keep-frames`
  is set. WebM uses VP9 with 4:4:4 color and MP4 uses H.264 with 4:2:0 color, both at CRF 18; output is not lossless.
- Only CSS/WAAPI animations found in the main document at capture setup are
  controlled. JavaScript timers, canvas/WebGL, video, animated images, iframes,
  scroll-driven animations, and animations created later are not synchronized.
- No audio is recorded.

## MCP server

`@chrome-video-recorder/mcp` lets MCP clients such as Claude Desktop, Cursor, and VS Code render videos. Add it to your client's MCP settings:

```json
{
  "mcpServers": {
    "chrome-video-recorder": { "command": "npx", "args": ["-y", "@chrome-video-recorder/mcp"] }
  }
}
```

It provides `render_video`, `get_render`, and `cancel_render` tools, which report render progress, and a `create_video` prompt for writing pages to render. Videos are saved to `~/Movies/Chrome Video Recorder` on macOS and `~/Videos/Chrome Video Recorder` elsewhere. Run it with `--http` to serve Streamable HTTP on port 3001 (or `$PORT`) instead of stdio.

In stdio mode, the server also starts a local video player endpoint on `127.0.0.1` with an automatically selected port. The card requests permission to stream the original video from that origin. If the host blocks local playback, the card tries an inline preview and then a lower-frame-rate preview made from still images. The saved video keeps its original quality.

To reopen previews after a restart, the server saves the output path, file size, modification time and render settings in `~/.chrome-video-recorder/renders/`. It does not save the page HTML or source URL there. Deleting these records leaves the videos intact but prevents their cards from reopening.

## Agent plugin

The `plugin/` folder teaches coding agents to render videos with this CLI and to write HTML/CSS pages made for rendering. It works in Claude Code, Codex, and Amp.

Claude Code:

```sh
claude plugin marketplace add joshnuss/chrome-video-recorder
claude plugin install chrome-video-recorder@chrome-video-recorder
```

Codex: run `codex plugin marketplace add joshnuss/chrome-video-recorder`, then install Chrome Video Recorder from the Plugins directory.

Amp: copy the folder into your plugins directory, then reload configuration.

```sh
git clone --depth 1 https://github.com/joshnuss/chrome-video-recorder /tmp/chrome-video-recorder
cp -R /tmp/chrome-video-recorder/plugin ~/.config/amp/plugins/chrome-video-recorder
```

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
