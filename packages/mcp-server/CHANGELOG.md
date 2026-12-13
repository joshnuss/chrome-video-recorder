# @chrome-video-recorder/mcp

## 0.2.0

### Minor Changes

- c9e99d4: Replace the duplicate native video scrub bar with a single scrubbable filmstrip timeline under the player (play/pause button, responsive thumbnail count matching card width and aspect ratio, playhead grab handle, timestamp readout, and start-to-final-frame sampling). Clicking the video or pressing Space toggles playback, dragging scrubs smoothly, and long videos without an inline video preview scrub through thumbnail frames.
- 603aa79: Show a React view in MCP Apps hosts such as Claude Desktop, Cursor, and VS Code: live render progress with Cancel, an in-chat preview player with a Show in folder icon and render details, a Re-render form with sliders for length and frame rate that asks the model for a new render, so earlier videos stay in the chat, and an error screen with setup help. Videos without a filename are now named after the date and time, such as `video-2026-12-11-10-05-37.mp4`. `render_video` takes `from`, an earlier jobId, to render the same page again with new settings. `get_render` now follows the newest render when called without a jobId.
- 3153a33: Render MP4 (H.264) as well as WebM. `-o intro.mp4` writes exactly that file and picks the format from its extension; a folder still gets a generated name, and `--format mp4` chooses the format there. An existing file stops the render before it starts unless `--overwrite` is passed. The MCP server's `render_video` tool gains matching `filename`, `format`, and `overwrite` inputs.

### Patch Changes

- Updated dependencies [3153a33]
  - chrome-video-recorder@0.3.0
