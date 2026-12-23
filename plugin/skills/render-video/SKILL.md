---
name: render-video
description: Renders a web page, local HTML file, or HTML/CSS animation into a WebM or MP4 video with the chrome-video-recorder CLI, frame by frame at an exact frame rate. Use when the user asks to record, render, export, or capture a page, animation, title card, or intro as a video or MP4/WebM, including for Instagram, TikTok, or YouTube sizes. Not for screen-recording live interaction or recording audio.
---

# Render a video with chrome-video-recorder

chrome-video-recorder opens a page in the user's own Google Chrome, advances CSS and JavaScript animations to each frame timestamp, screenshots each frame, and encodes the frames with FFmpeg into a VP9 WebM or an H.264 MP4. A 10-second video at 60 FPS is always 600 frames, however long rendering takes. When the page itself still needs to be written, also load the `author-video` skill.

If the chrome-video-recorder MCP server's tools are connected, use them instead of running the CLI.

When the user supplies a soundtrack, pass its local path as `audio` on `render_video` or `--audio "voice over.wav"` on the CLI. The track starts at zero. The recorder trims long tracks and pads short ones with silence to preserve the video length. It never captures page audio. Rerenders with `from` reuse the track unless you supply another. The preview starts muted, so open the saved file to check sound.

## Choose the render size

Default to **320p** for drafts and final renders. Honor explicit dimensions or resolutions, and use a higher resolution only when the user asks for it. A platform or aspect ratio alone sets the shape, not the resolution.

For 320p, set the short side to 320 pixels and scale the other side to the requested aspect ratio, rounding to the nearest even pixel. Use 568×320 for 16:9 (default), 320×568 for 9:16, 320×400 for 4:5, or 320×320 for square.

Always pass the size. Neither tool has a `320p` preset. Use `--width 568 --height 320` on the CLI or `{"width":568,"height":320}` on MCP `render_video`. For an explicit preset that matches the requested shape, pass `--resolution` or MCP `resolution` instead of dimensions. For example, use `720p` for landscape 720p but 720×1280 for portrait 720p.

Supported presets: `360p`, `480p`, `720p`, `1080p`, `1440p`, `4k`, `5k`, `8k`, `instagram` (1080×1080), `instagram-portrait` (1080×1350), `instagram-story`, `tiktok`, `youtube-shorts` (all 1080×1920), and `youtube` (1920×1080).

## Run it

Run the published CLI with `npx`, so nothing needs installing first:

```sh
npx -y chrome-video-recorder <URL or HTML file> --width 568 --height 320 --duration 10 --fps 60 -o <folder or file.mp4> --json-progress
```

- The source is an `http(s)://` URL or a path to an HTML file. A local dev server such as `http://localhost:5173` must already be running.
- `-o` is either a video file or a folder. A path ending in `.mp4` or `.webm` is the exact file, and its extension sets the format; any other path is a folder where the CLI generates a name such as `videos/3f2a….webm`. A `.json` report with the same name goes beside the video. Default: `./videos`.
- Format: use `.mp4` (H.264) when the user wants to share, upload to social media, or play in QuickTime or on a phone; it needs an even width and height, which every preset has. WebM (VP9, sharper color) is the default. With a folder, pick the format with `--format mp4`.
- If the named file already exists, the CLI stops before rendering. Pass `--overwrite` only when the user wants it replaced; otherwise choose a new name.
- Stdout holds only the finished video's path. Read it from there and give the user that path.
- `--duration` is the video's length in seconds, not how long rendering takes. `--fps` defaults to 120, which doubles the work compared with 60; use 60 unless the user asks for more, and 30 for a quick draft.
- `--workers 4` (MCP `workers: 4`) captures screenshots across four isolated Chrome instances. Each instance loads the source and runs the full timeline. Keep the default of 1 for live data, unseeded randomness or pages with side effects.

Rendering is slower than real time, because every frame is a full screenshot. A long or high-resolution render can take many minutes, so run it in the background when your environment allows, and read its progress instead of waiting in silence.

## Read progress

`--json-progress` writes one JSON object per line to stderr:

- `{"type":"progress","phase":"starting","framesRendered":0,"totalFrames":600}` once Chrome has loaded the page.
- `{"type":"progress","phase":"rendering","framesRendered":120,"totalFrames":600}` after each second of video.
- `{"type":"progress","phase":"encoding",...}` once all frames are captured. FFmpeg reports nothing while it encodes, so this phase can sit silently for a while.
- `{"type":"completed","output":"/abs/path/video.webm"}` when the video is saved.
- `{"type":"warning",...}` and `{"type":"error","message":"..."}` for problems. The last line before a non-zero exit is the error.

Before a long render, `--dry-run` prints the plan, including the frame count, as JSON without launching Chrome.

## When it fails

- "Google Chrome is required" or "FFmpeg is required" / "cannot encode VP9": tell the user what to install, using the command in the message. Don't try another browser or encoder.
- "Could not load … HTTP 401/403": the CLI uses a fresh Chrome session without the user's logins, so pages behind a login can't be rendered as is.
- For stalled pages, check whether a readiness hook waits for a virtual timer or another animation frame. See `author-video` for timing guidance.
- Exit code 130 or 143 means the render was cancelled. The CLI deletes its partial files.

To check what a render looks like before encoding a long one, add `--keep-frames`. The CLI then keeps the PNG frames and logs their folder ("PNG frames: …"), and you can open a few to inspect them.
