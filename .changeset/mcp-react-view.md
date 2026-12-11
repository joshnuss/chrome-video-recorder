---
"@chrome-video-recorder/mcp": minor
---

Show a React view in MCP Apps hosts such as Claude Desktop, Cursor, and VS Code: live render progress with Cancel, an in-chat preview player with a Show in folder icon and render details, a Re-render form with sliders for length and frame rate that asks the model for a new render, so earlier videos stay in the chat, and an error screen with setup help. Videos without a filename are now named after the date and time, such as `video-2026-12-11-10-05-37.mp4`. `render_video` takes `from`, an earlier jobId, to render the same page again with new settings. `get_render` now follows the newest render when called without a jobId.
