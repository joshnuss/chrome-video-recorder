# chrome-video-recorder

## 0.6.0

### Minor Changes

- a891fe7: Add a local soundtrack to WebM and MP4 renders with `--audio` or the `audio` input on `render_video`. The recorder trims long tracks and pads short ones with silence to keep the video length unchanged.

### Patch Changes

- e84ae95: Save, copy or share a filmstrip selection directly from the video card, or use `trim_video` in chat. FFmpeg creates a separate clip without rendering the page again.

## 0.5.0

### Minor Changes

- a1835bb: Capture frames in parallel with the CLI's `--workers` option or the MCP `render_video` tool's `workers` parameter. Each worker launches a separate Chrome instance. Both options default to one worker.

## 0.4.0

### Minor Changes

- 5027705: Render JavaScript timers, animation frames, canvas and WebGL on the output timeline. Track CSS transitions and Web Animations started during capture and await optional page and frame readiness hooks.

## 0.3.1

### Patch Changes

- 658598a: Report captured frames by elapsed time rather than video seconds. Show measured progress during capture and an activity indicator while encoding.

## 0.3.0

### Minor Changes

- 3153a33: Render MP4 (H.264) as well as WebM. `-o intro.mp4` writes exactly that file and picks the format from its extension; a folder still gets a generated name, and `--format mp4` chooses the format there. An existing file stops the render before it starts unless `--overwrite` is passed. The MCP server's `render_video` tool gains matching `filename`, `format`, and `overwrite` inputs.

## 0.2.0

### Minor Changes

- 7f8eb8a: Add `--resolution` presets such as `1080p`, `4k`, `instagram-story`, and `tiktok`. A missing Google Chrome, or an FFmpeg without VP9 support, now stops the render before any frames are captured, with a message that says what to install.
