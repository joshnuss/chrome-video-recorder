---
"chrome-video-recorder": minor
"@chrome-video-recorder/mcp": minor
---

Render MP4 (H.264) as well as WebM. `-o intro.mp4` writes exactly that file and picks the format from its extension; a folder still gets a generated name, and `--format mp4` chooses the format there. An existing file stops the render before it starts unless `--overwrite` is passed. The MCP server's `render_video` tool gains matching `filename`, `format`, and `overwrite` inputs.
