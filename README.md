# Chrome Video Recorder

Render web pages and CSS/JS animations to video using the [CLI](#cli), [MCP server](#mcp-server), or [agent plugin](#agent-plugin).

## Benefits

- **Fast drafts**. Scale resolution and frame rate down during editing.
- **Ultra crisp rendering**. Scale resolution and frame rate up for production render.
- **Responsive video**. Can target multiple screen layouts with the same content. (eg. YouTube landscape and Instagram portrait) 
- **Prevents lag**. Blocks CPU slowdowns from causing laggy videos.
- **Concurrent rendering**. Splits render across multiple workers for faster render times.
- **HTML/CSS**. Supports CSS animations & transitions, JS-based animations and 3D animations.
- **Useful for overlays**. Just render with a green or transparent background.
- **No weird rendering effects**. Waits for CSS, fonts and images to load before rendering.

## Playwright Comparison

This CLI produces more predictable frames and timing than Playwright’s real-time video recording.

It seeks animations to exact timestamps and captures every frame, so a 10-second video at 120 FPS contains 1,200 frames—even if rendering takes longer on a slower machine.
It also distributes work across multiple workers, so it's much faster at rendering.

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

- **Tools** — `render_video`, `trim_video`, `get_render`, `cancel_render`
- **Trim** — Seek to where the clip should start and choose Trim. Adjust either end with the filmstrip handles or arrow keys. Save, Copy and Share use the selected range without adding a chat message. FFmpeg saves a separate clip beside the original and reuses it until you change the selection. Cancel clears the selection. You can also call `trim_video` from chat with `jobId`, `start` and `end` in seconds (end exclusive).
- **Copy on Linux** — Run the MCP server in the same desktop session where you want to paste. On Linux Mint with X11, Copy uses Python 3 with `python3-gi` and `gir1.2-gtk-3.0` to offer both Nemo’s file format and a standard URI list. It falls back to `xclip`. On Wayland, install `wl-clipboard` for `wl-copy`. A remote or headless server can’t write to your local clipboard.
- **Parallel capture** — Set `workers` on `render_video` (default `1`). Rerenders inherit this setting.
- **Soundtrack**: Pass `audio: "/path/to/music.mp3"` to `render_video`. The file must be local to the MCP server. Rerenders with `from` reuse the track unless you pass another one. The preview starts muted. Open the saved video to hear the track.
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
| `--workers` | `1` | Maximum Chrome instances for parallel capture |
| `-o, --output` | `./videos` | Output folder, or a `.webm`/`.mp4` file path. The extension picks the format; for folders, file names are generated |
| `-f, --format` | `webm` | `webm` (VP9, 4:4:4) or `mp4` (H.264, 4:2:0, needs an even width and height) |
| `--audio <file>` | none | Add a local audio track starting at zero. FFmpeg trims long tracks and pads short tracks with silence to match the rendered frames. WebM uses Opus (`libopus`), MP4 uses AAC (`aac`). |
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

- The CLI opens the HTML in a headless Chrome.
- All animations are paused and sampled at exact timestamps. For example, 10 seconds at 120 FPS
  produces 1,200 frames, even when rendering takes longer than ten seconds.
- Each worker runs the full scene independently. Use one worker for live data, unseeded randomness, or side effects.
- Drive canvas and WebGL motion with elapsed time. Frame `n` starts at `n * 1000 / fps` ms.
- `window.chromeVideoRecorder` accepts a `ready` promise and an async `renderFrame({ time, frame, fps })` hook.
- Fractional durations round to a whole frame, with a minimum of one frame.
- PNG frames require temporary disk space and are removed unless `--keep-frames`
  is set. WebM uses VP9 with 4:4:4 color and MP4 uses H.264 with 4:2:0 color, both at CRF 18; output is not lossless.
- Embedded video, animated images, Web Workers, iframes and scroll-driven animations are unsynchronized.
- The recorder doesn't capture page audio. Supply a separate track with `--audio`, for example `npx chrome-video-recorder scene.html --audio narration.wav -o intro.mp4`.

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

## Sponsors

This project is sponsored by [Craft Roulette](http://craftroulette.live)
