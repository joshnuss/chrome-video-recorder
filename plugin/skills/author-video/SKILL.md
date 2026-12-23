---
name: author-video
description: Writes HTML/CSS pages designed to be rendered into videos with chrome-video-recorder, such as title cards, intros, lower thirds, animated text, logo reveals, and social media clips. Use when the user asks to make, design, or animate a video, motion graphic, or animated scene with HTML/CSS, or when a page renders as a still or wrongly timed video. For rendering an existing page, use render-video.
---

# Author a video in HTML/CSS

The recorder advances the main document to each output timestamp, starting at zero. Frame `n` is captured at `n * 1000 / fps` milliseconds, regardless of how long rendering takes.

## What moves and what doesn't

- CSS keyframes, transitions and Web Animations on the document timeline can start at page load or during recording.
- JavaScript timers run at their deadlines. `requestAnimationFrame` runs once per output frame. For canvas and WebGL, use the callback timestamp or `performance.now()` in milliseconds to calculate motion. A fixed increment per callback changes speed with output FPS.
- For asynchronous work, set `window.chromeVideoRecorder.ready` to a promise during load or supply `window.chromeVideoRecorder.renderFrame = async ({ time, frame, fps }) => { ... }`. Guard both with `if (window.chromeVideoRecorder)` for browser previews. The renderer waits for the hook to finish before capturing. Never await a virtual timer or another frame inside a hook.
- Avoid embedded video, animated images, iframes, Web Workers and scroll-driven animations. Their timelines are unsynchronized.

## Rules that get videos wrong when skipped

- **Keep motion smooth between pixels.** Animate position with `transform: translate()` instead of `top`, `left`, or margins. Set `will-change: transform` on the moving element or wrapper before motion starts. Keep fractional offsets so Chrome can move text smoothly without snapping it to whole pixels.
- **Sequence with `animation-delay` and use `animation-fill-mode: both`.** A delayed element without `backwards` or `both` shows its final un-animated style until its delay ends, so it flashes on screen at frame 0. Without `forwards` or `both`, it snaps back when the animation ends.
- **Fit the timeline inside `--duration`.** The last frame is sampled at `(frames - 1) / fps`, just before the duration. Finish the last movement at least half a second early and hold the final state, so the video doesn't end mid-motion.
- **Design for exactly the video size.** The viewport is the video's width × height at 1× pixel ratio, and only the viewport is captured. Set `html, body { margin: 0; width: 100vw; height: 100vh; overflow: hidden; }` and lay out with `vw`/`vh` or the exact pixel size, so nothing scrolls or crops.
- **Set a background.** The video has no transparency; an unset background renders white.
- **Load assets before time 0.** The renderer waits for web fonts in use and for `<img>` elements to decode. Use each font on visible text from the start, and use `<img>` (or an inline `data:` URL) for any image that must be in the first frame.
- **Keep it in one file.** Put CSS and any script inline in one `.html` file and render it by path. Remote fonts and images work but need the network at render time.

## Workflow

1. Choose the viewport and duration before laying out the page. Honor explicit sizes and use higher resolutions only on request. Otherwise use 320p: keep the short side at 320 pixels and scale the other to the requested aspect ratio, rounding to the nearest even pixel (default 568×320).
2. Write the page, then open it in a browser if you can and check that it plays as intended in real time.
3. Render a draft with the `render-video` skill. Pass the viewport as `width` and `height` on MCP `render_video` with `fps: 30`, or `--width` and `--height` on the CLI with `--fps 30 --keep-frames`. Check the start, middle, and end for flashes, cropping, or unfinished motion. The CLI logs the folder containing `frame-00000000.png` and subsequent frames.
4. Keep the chosen viewport for the final render unless the user requests a different size. Use the requested duration and frame rate.

## Example

A 4-second title card for `--width 568 --height 320 --duration 4`: the title slides in, the subtitle follows half a second later, and both hold until the end.

```html
<!doctype html>
<html>
<head>
<style>
  html, body { margin: 0; width: 100vw; height: 100vh; overflow: hidden; }
  body { display: grid; place-content: center; text-align: center; background: #0f172a; color: white; font-family: system-ui, sans-serif; }
  h1, p { will-change: transform; }
  h1 { font-size: 9vw; margin: 0; animation: rise 1s ease-out both; }
  p { font-size: 3vw; color: #cbd5e1; animation: rise 1s ease-out 0.5s both; }
  @keyframes rise { from { opacity: 0; transform: translateY(4vh); } to { opacity: 1; transform: none; } }
</style>
</head>
<body>
  <h1>Launch Day</h1>
  <p>December 2026</p>
</body>
</html>
```
