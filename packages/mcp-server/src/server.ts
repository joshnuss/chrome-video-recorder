import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { getUiCapability, registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { McpServer, type CallToolResult, type ServerContext } from '@modelcontextprotocol/server';
import { RESOLUTION_NAMES } from 'chrome-video-recorder/dist/resolutions.js';
import { z } from 'zod';
import { cancelJob, defaultOutputDir, getJob, getRequest, isFinished, newestJob, savedRender, startJob, waitForJob, type Job } from './jobs.js';
import { copyVideo, createPreview, previewFrames, revealFile, type Preview } from './preview.js';
import type { startMediaServer } from './media.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
// The build copies the plugin's author-video skill here, so the skill stays the one source.
const authoringGuide = readFileSync(new URL('./author-video.md', import.meta.url), 'utf8').replace(/^---[\s\S]*?---\s*/, '');

// The React view from packages/mcp-ui, bundled into one HTML file that the build copies here.
const VIEW_URI = 'ui://chrome-video-recorder/v2/render.html';
const previews = new Map<string, Promise<Preview>>();

const INITIAL_WAIT_SECONDS = 20;
const MAX_WAIT_SECONDS = 60;

const instructions = `Renders web pages and HTML/CSS animations into WebM or MP4 videos in the user's own Google Chrome.
Call render_video with a URL, an HTML file path, or a complete HTML document in "html". If the render card is active, it tracks progress and plays the video. Do not embed or attach another player unless asked. Otherwise, when render_video returns status "running", call get_render with the jobId and waitSeconds ${MAX_WAIT_SECONDS} until it finishes, and tell the user the progress.
The recorder advances main-document CSS and Web Animations, JavaScript timers and requestAnimationFrame on the output timeline. Use elapsed time for canvas and WebGL. Embedded video playback is unsynchronized. Get the create_video prompt for the full guide to writing pages for rendering.`;

/** MCP progress must increase within a request, so encoding counts as one step after the last frame. */
export function progressOf(job: Job): { progress: number; total: number; message: string } {
  const total = job.totalFrames + 1;
  switch (job.phase) {
    case 'rendering': return { progress: job.framesRendered, total, message: `Rendered ${job.framesRendered}/${job.totalFrames} frames` };
    case 'encoding': return { progress: job.totalFrames, total, message: 'Encoding…' };
    case 'completed': return { progress: total, total, message: 'Video saved' };
    case 'queued': return { progress: 0, total, message: 'Waiting for another render to finish' };
    default: return { progress: 0, total, message: 'Starting Chrome' };
  }
}

function summary(job: Job): string {
  switch (job.phase) {
    case 'completed': return `Saved the video to ${job.output}`;
    case 'failed': return `The render failed: ${job.error}`;
    case 'cancelled': return 'The render was cancelled.';
    default: return `${progressOf(job).message}. The render is still running: call get_render with jobId "${job.id}" and waitSeconds ${MAX_WAIT_SECONDS} to wait for it.`;
  }
}

/** The settings a render used, without its HTML, which can be long. */
function settingsOf(jobId: string) {
  const request = getRequest(jobId);
  if (!request) return undefined;
  const { html, ...settings } = request;
  return { ...settings, page: html === undefined ? settings.source : 'HTML from the chat' };
}

function result(job: Job, settings = settingsOf(job.id)): CallToolResult {
  const warnings = job.warnings.map(warning => `\nWarning: ${warning}`).join('');
  return {
    content: [{ type: 'text', text: summary(job) + warnings }],
    structuredContent: { ...job, status: isFinished(job) ? job.phase : 'running', settings },
    isError: job.phase === 'failed',
  };
}

/** Waits on the job, sending a progress notification each time the value grows. */
async function waitWithProgress(job: Job, seconds: number, ctx: ServerContext): Promise<CallToolResult> {
  const progressToken = ctx.mcpReq._meta?.progressToken;
  let last = -1;
  const notify = (current: Job) => {
    const { progress, total, message } = progressOf(current);
    if (progressToken === undefined || progress <= last) return;
    last = progress;
    void ctx.mcpReq.notify({ method: 'notifications/progress', params: { progressToken, progress, total, message } }).catch(() => {});
  };
  notify(job);
  return result(await waitForJob(job.id, seconds, notify, ctx.mcpReq.signal));
}

const notFound = (jobId: string): CallToolResult => ({ content: [{ type: 'text', text: `No render with jobId "${jobId}".` }], isError: true });

export function createServer(media?: Awaited<ReturnType<typeof startMediaServer>>): McpServer {
  const server = new McpServer({ name: 'chrome-video-recorder', version: pkg.version }, { instructions });
  const viewMeta = media ? { ui: { csp: { resourceDomains: [media.origin] } } } : undefined;

  // Reopened conversations can still request the original card URI.
  for (const uri of [VIEW_URI, 'ui://chrome-video-recorder/render.html']) {
    registerAppResource(server, 'Render view', uri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, _meta: viewMeta, text: await readFile(new URL('./render.html', import.meta.url), 'utf8') }],
    }));
  }

  const follow = (job: Job, ctx: ServerContext) => {
    // Some hosts deliver tool input to the card only after the first result.
    if (getUiCapability(server.server.getClientCapabilities())?.mimeTypes?.includes(RESOURCE_MIME_TYPE)) {
      return {
        content: [{ type: 'text' as const, text: 'The render card is active. It shows progress and plays the finished video. Do not poll or embed a second player unless asked.' }],
        structuredContent: { id: job.id, trim: job.trim, status: 'running', phase: job.phase, framesRendered: 0, totalFrames: job.totalFrames, warnings: [] },
      };
    }
    return waitWithProgress(job, INITIAL_WAIT_SECONDS, ctx);
  };

  registerAppTool(server, 'trim_video', {
    title: 'Trim video',
    _meta: { ui: { resourceUri: VIEW_URI } },
    description: 'Save part of a finished video as a new file beside the original without rendering the page again. Give start and end in seconds (end exclusive). Both snap to the nearest frame. Follow a running job with get_render.',
    inputSchema: z.object({ jobId: z.string(), start: z.number().nonnegative(), end: z.number().positive() }),
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async ({ jobId, start, end }, ctx) => {
    const saved = savedRender(jobId);
    if (!saved?.job.output) return notFound(jobId);
    const { fps } = saved.settings;
    const startFrame = Math.round(start * fps);
    const endFrame = Math.round(end * fps);
    const duration = saved.job.totalFrames / fps;
    if (end > duration || startFrame >= endFrame) {
      return { isError: true, content: [{ type: 'text', text: `Select at least one frame between 0 and ${duration} seconds.` }] };
    }
    return follow(startJob({
      ...saved.settings, duration: (endFrame - startFrame) / fps,
      outputDir: dirname(saved.job.output), format: saved.job.output.toLowerCase().endsWith('.mp4') ? 'mp4' : 'webm',
    }, { jobId, startFrame }), ctx);
  });

  // Hosts that support MCP Apps show the view next to this call; others use the text result.
  registerAppTool(server, 'render_video', {
    title: 'Render video',
    _meta: { ui: { resourceUri: VIEW_URI } },
    description: `Render a web page or HTML/CSS animation into a WebM or MP4 video. Pass exactly one of source (an http(s) URL or an HTML file path), html (a complete HTML document), or from (an earlier jobId to render again with the settings you pass). Waits up to ${INITIAL_WAIT_SECONDS} seconds, then returns the video path or a running jobId for get_render. Videos are saved to ${defaultOutputDir()} unless outputDir is set.`,
    inputSchema: z.object({
      source: z.string().optional().describe('http(s) URL or path to an HTML file'),
      html: z.string().optional().describe('A complete HTML document to render'),
      from: z.string().optional().describe('jobId of an earlier render to render again. Its page and settings are reused; settings passed here replace them'),
      resolution: z.enum(RESOLUTION_NAMES).optional().describe('Size preset; use instead of width and height'),
      width: z.number().int().positive().optional().describe('Video width in pixels (default 1280)'),
      height: z.number().int().positive().optional().describe('Video height in pixels (default 720)'),
      duration: z.number().positive().optional().describe('Video length in seconds, not render time (default 10)'),
      audio: z.string().regex(/\S/).optional().describe('Local audio file path on the server. Long tracks are trimmed and short tracks end in silence. Rerenders reuse the track unless replaced.'),
      fps: z.number().int().positive().optional().describe('Frames per second (default 60)'),
      workers: z.number().int().positive().optional().describe('Parallel Chrome instances (default 1). Each loads and runs the scene independently. Use multiple instances only for deterministic scenes.'),
      outputDir: z.string().optional().describe('Folder to save the video in'),
      filename: z.string().regex(/^[^/\\]+\.(webm|mp4)$/i).optional().describe('File name ending in .mp4 or .webm; the extension sets the format. Default: a generated name'),
      format: z.enum(['webm', 'mp4']).optional().describe('Video format when no filename is given (default webm). Use mp4 for QuickTime, phones, and social uploads'),
      overwrite: z.boolean().optional().describe('Replace an existing file with the same filename'),
    }),
    annotations: { readOnlyHint: false, openWorldHint: true },
  }, async (input, ctx) => {
    const { from, ...given } = input;
    if (from && (getJob(from) ?? savedRender(from)?.job)?.trim) {
      return { isError: true, content: [{ type: 'text', text: 'Use the original render to re-render the page, or trim_video to shorten this clip.' }] };
    }
    const base = from === undefined ? undefined : getRequest(from);
    if (from !== undefined && !base) {
      if (savedRender(from)) return { isError: true, content: [{ type: 'text', text: 'The original page is no longer in memory. Retry with the original source or HTML from the conversation instead of from.' }] };
      return notFound(from);
    }
    if ([given.source, given.html, base].filter(value => value !== undefined).length !== 1) {
      return { content: [{ type: 'text', text: 'Pass exactly one of source, html, or from.' }], isError: true };
    }
    if (given.filename && given.format && !given.filename.toLowerCase().endsWith(`.${given.format}`)) {
      return { content: [{ type: 'text', text: 'The filename extension and format disagree; pass one or make them match.' }], isError: true };
    }
    if (given.resolution && (given.width || given.height)) {
      return { content: [{ type: 'text', text: 'Pass resolution or width and height, not both.' }], isError: true };
    }
    // A re-render keeps the earlier page, size, and folder, but always gets a new file name.
    const sizeGiven = given.resolution !== undefined || given.width !== undefined || given.height !== undefined;
    const request = {
      ...(base && { source: base.source, html: base.html, audio: base.audio, outputDir: base.outputDir, format: base.format }),
      ...(base && !sizeGiven && { resolution: base.resolution, width: base.width, height: base.height }),
      ...Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)),
      duration: given.duration ?? base?.duration ?? 10,
      fps: given.fps ?? base?.fps ?? 60,
      workers: given.workers ?? base?.workers ?? 1,
    };
    return follow(startJob(request), ctx);
  });

  server.registerTool('get_render', {
    title: 'Get render status',
    description: `Return a render's phase, frames, and output path. Omit jobId for the newest render. Set waitSeconds (up to ${MAX_WAIT_SECONDS}) to wait for it to finish while receiving progress.`,
    inputSchema: z.object({
      jobId: z.string().optional(),
      waitSeconds: z.number().min(0).max(MAX_WAIT_SECONDS).default(0),
    }),
    annotations: { readOnlyHint: true },
  }, async ({ jobId, waitSeconds }, ctx) => {
    // The view gets render_video's jobId only when that call returns, so it follows the newest job until then.
    const job = jobId === undefined ? newestJob() : getJob(jobId);
    if (job) return waitWithProgress(job, waitSeconds, ctx);
    const saved = jobId && savedRender(jobId);
    if (saved) return result(saved.job, { ...saved.settings, page: undefined });
    return jobId === undefined ? { content: [{ type: 'text', text: 'No renders yet.' }], isError: true } : notFound(jobId);
  });

  server.registerTool('cancel_render', {
    title: 'Cancel render',
    description: 'Stop a queued or running render and delete its partial files.',
    inputSchema: z.object({ jobId: z.string() }),
    annotations: { destructiveHint: true, idempotentHint: true },
  }, async ({ jobId }, ctx) => {
    const job = cancelJob(jobId);
    if (!job) return notFound(jobId);
    return result(await waitForJob(jobId, 10, () => {}, ctx.mcpReq.signal));
  });

  const finishedRender = (jobId: string) => {
    const job = getJob(jobId);
    if (!job) return savedRender(jobId);
    return job.phase === 'completed' ? { job, settings: getRequest(jobId)! } : undefined;
  };
  const viewOnly = { ui: { visibility: ['app' as const] } };

  registerAppTool(server, 'get_preview', {
    title: 'Get video preview',
    description: 'Return a poster image and a small preview of a finished render as data URLs, for the view to play.',
    inputSchema: z.object({ jobId: z.string(), framesOnly: z.boolean().optional() }),
    annotations: { readOnlyHint: true },
    _meta: viewOnly,
  }, async ({ jobId, framesOnly }) => {
    const render = finishedRender(jobId);
    const output = render?.job.output;
    if (!output) return notFound(jobId);
    try {
      if (framesOnly) {
        const frames = await previewFrames(output, render.settings.duration);
        return { content: [], structuredContent: { frames } };
      }
      if (!previews.has(jobId)) {
        const preview = createPreview(output, render.settings.duration);
        preview.catch(() => previews.delete(jobId));
        previews.set(jobId, preview);
      }
      const preview = await previews.get(jobId)!;
      const localVideo = media?.url(jobId);
      return { content: [{ type: 'text', text: localVideo || preview.video ? 'Preview ready.' : 'Poster ready; the video is too long to preview.' }], structuredContent: { ...preview, localVideo } };
    } catch (error) {
      return { content: [{ type: 'text', text: `Could not create a preview: ${error instanceof Error ? error.message : error}` }], isError: true };
    }
  });

  registerAppTool(server, 'copy_output', {
    title: 'Copy video file',
    description: 'Copy a finished video file to the desktop clipboard.',
    inputSchema: z.object({ jobId: z.string() }),
    _meta: viewOnly,
  }, async ({ jobId }) => {
    const output = finishedRender(jobId)?.job.output;
    if (!output) return notFound(jobId);
    try {
      await copyVideo(output);
      return { content: [{ type: 'text', text: 'Video file copied.' }] };
    } catch {
      return { content: [{ type: 'text', text: 'Could not copy the video file.' }], isError: true };
    }
  });

  registerAppTool(server, 'reveal_output', {
    title: 'Show video in folder',
    description: 'Show a finished render in Finder or Explorer.',
    inputSchema: z.object({ jobId: z.string() }),
    _meta: viewOnly,
  }, async ({ jobId }) => {
    const output = finishedRender(jobId)?.job.output;
    if (!output) return notFound(jobId);
    try {
      await revealFile(output);
      return { content: [{ type: 'text', text: `Showed ${output}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `Could not open the folder: ${error instanceof Error ? error.message : error}` }], isError: true };
    }
  });

  server.registerPrompt('create_video', {
    title: 'Create a video',
    description: 'Write an HTML/CSS animation designed for rendering, then render it into a video.',
    argsSchema: z.object({ idea: z.string().describe('What the video should show, its size, and its length') }),
  }, ({ idea }) => ({
    messages: [{
      role: 'user',
      content: { type: 'text', text: `${authoringGuide}\nRender with the render_video tool instead of the CLI, passing the page as html.\n\nThe video to make: ${idea}` },
    }],
  }));

  return server;
}
