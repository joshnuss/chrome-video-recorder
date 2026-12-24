# @chrome-video-recorder/mcp

## 0.4.2

### Patch Changes

- fe87f79: Adjust preview volume with a slider next to the speaker button. Unmuting restores the last audible level.

## 0.4.1

### Patch Changes

- 5993a90: Show sharing destinations in a keyboard-accessible menu above Share so the video card stays the same height.
- d2e2a7c: Paste copied videos and trimmed selections into Nemo on Linux Mint. On X11, Copy can now use GTK 3 without requiring `xclip`.
- f73b8dd: Keep soundtracks in video previews and add a speaker button to unmute or mute playback.

## 0.4.0

### Minor Changes

- a891fe7: Add a local soundtrack to WebM and MP4 renders with `--audio` or the `audio` input on `render_video`. The recorder trims long tracks and pads short ones with silence to keep the video length unchanged.
- 32f3190: Copy a finished video file to the desktop clipboard or open its folder alongside X, Instagram, Google Drive, TikTok, YouTube or Dropbox to upload it yourself.
- e84ae95: Save, copy or share a filmstrip selection directly from the video card, or use `trim_video` in chat. FFmpeg creates a separate clip without rendering the page again.

### Patch Changes

- Updated dependencies [a891fe7]
- Updated dependencies [e84ae95]
  - chrome-video-recorder@0.6.0

## 0.3.0

### Minor Changes

- a1835bb: Capture frames in parallel with the CLI's `--workers` option or the MCP `render_video` tool's `workers` parameter. Each worker launches a separate Chrome instance. Both options default to one worker.

### Patch Changes

- Updated dependencies [a1835bb]
  - chrome-video-recorder@0.5.0

## 0.2.3

### Patch Changes

- 5027705: Render JavaScript timers, animation frames, canvas and WebGL on the output timeline. Track CSS transitions and Web Animations started during capture and await optional page and frame readiness hooks.
- Updated dependencies [5027705]
  - chrome-video-recorder@0.4.0

## 0.2.2

### Patch Changes

- d3f4cd3: Toggle fullscreen in supported preview players while keeping the filmstrip and speed controls available.
- 3754172: Choose playback speeds from 0.25× to 2× in the preview player without changing the saved video.

## 0.2.1

### Patch Changes

- b39d5fa: Start the render card sooner, prefer H.264 previews, and let users drag the playhead or hover to seek while paused.
- 516fdf4: Restore completed previews after a restart, stream the original video over loopback for local clients, and play sampled frames where the host blocks video.
- d753a65: Select the rendered video in Linux file managers and show a usable path if opening the folder fails.
- 658598a: Report captured frames by elapsed time rather than video seconds. Show measured progress during capture and an activity indicator while encoding.
- 632211b: Keep the playhead still on hover. Click or drag to seek, or hold Ctrl while moving over the paused timeline.
- Updated dependencies [658598a]
  - chrome-video-recorder@0.3.1

## 0.2.0

### Minor Changes

- c9e99d4: Replace the duplicate native video scrub bar with a single scrubbable filmstrip timeline under the player (play/pause button, responsive thumbnail count matching card width and aspect ratio, playhead grab handle, timestamp readout, and start-to-final-frame sampling). Clicking the video or pressing Space toggles playback, dragging scrubs smoothly, and long videos without an inline video preview scrub through thumbnail frames.
- 603aa79: Show a React view in MCP Apps hosts such as Claude Desktop, Cursor, and VS Code: live render progress with Cancel, an in-chat preview player with a Show in folder icon and render details, a Re-render form with sliders for length and frame rate that asks the model for a new render, so earlier videos stay in the chat, and an error screen with setup help. Videos without a filename are now named after the date and time, such as `video-2026-12-11-10-05-37.mp4`. `render_video` takes `from`, an earlier jobId, to render the same page again with new settings. `get_render` now follows the newest render when called without a jobId.
- 3153a33: Render MP4 (H.264) as well as WebM. `-o intro.mp4` writes exactly that file and picks the format from its extension; a folder still gets a generated name, and `--format mp4` chooses the format there. An existing file stops the render before it starts unless `--overwrite` is passed. The MCP server's `render_video` tool gains matching `filename`, `format`, and `overwrite` inputs.

### Patch Changes

- Updated dependencies [3153a33]
  - chrome-video-recorder@0.3.0
