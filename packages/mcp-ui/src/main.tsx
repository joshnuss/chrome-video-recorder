import type { App } from '@modelcontextprotocol/ext-apps';
import folderOpen from '@iconify-icons/lucide/folder-open';
import info from '@iconify-icons/lucide/info';
import rotateCcw from '@iconify-icons/lucide/rotate-ccw';
// Icon data is bundled, because views can't fetch icons from Iconify's API.
import { Icon } from '@iconify/react';
import { useApp, useHostStyles } from '@modelcontextprotocol/ext-apps/react';
import { RESOLUTIONS, type ResolutionName } from 'chrome-video-recorder/dist/resolutions.js';
import { StrictMode, useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

// Mirrors the server's render_video input and Job result (packages/mcp-server/src).
interface RenderArgs {
  source?: string;
  html?: string;
  resolution?: ResolutionName;
  width?: number;
  height?: number;
  duration?: number;
  fps?: number;
  outputDir?: string;
  filename?: string;
  format?: 'webm' | 'mp4';
}

interface Job {
  id: string;
  phase: 'queued' | 'launching' | 'starting' | 'rendering' | 'encoding' | 'completed' | 'failed' | 'cancelled';
  framesRendered: number;
  totalFrames: number;
  output?: string;
  error?: string;
  warnings: string[];
  startedAt?: number;
  finishedAt?: number;
}

interface ToolResult {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
}

const SETUP_URL = 'https://github.com/joshnuss/chrome-video-recorder#setup';
const finished = (job?: Job) => job !== undefined && ['completed', 'failed', 'cancelled'].includes(job.phase);
const jobOf = (result: ToolResult) => (result.structuredContent?.id ? result.structuredContent as unknown as Job : undefined);
const textOf = (result: ToolResult) => result.content?.find(block => block.type === 'text')?.text ?? 'Something went wrong.';

const phaseLabels: Record<Job['phase'], string> = {
  queued: 'Waiting for another render to finish',
  launching: 'Starting Chrome',
  starting: 'Loading the page',
  rendering: 'Rendering',
  encoding: 'Encoding video',
  completed: 'Video saved',
  failed: 'Render failed',
  cancelled: 'Render cancelled',
};

function RenderView() {
  const [args, setArgs] = useState<RenderArgs>();
  const [result, setResult] = useState<ToolResult>();
  const { app, error } = useApp({
    appInfo: { name: 'Chrome Video Recorder', version: '1.0.0' },
    capabilities: {},
    onAppCreated: app => {
      app.ontoolinput = ({ arguments: input }) => setArgs(input as RenderArgs);
      app.ontoolresult = toolResult => setResult(toolResult as ToolResult);
    },
  });
  useHostStyles(app, app?.getHostContext());

  if (error) return <main className="card"><p className="error">{error.message}</p></main>;
  if (!app || !args) return <main className="card"><p className="muted">Waiting for the render…</p></main>;
  return <Render app={app} initialArgs={args} initialResult={result} />;
}

function Render({ app, initialArgs, initialResult }: { app: App; initialArgs: RenderArgs; initialResult?: ToolResult }) {
  const [args, setArgs] = useState(initialArgs);
  // A render the view started itself, rather than the model's render_video call.
  const [ownCall, setOwnCall] = useState<Promise<ToolResult>>();
  const [job, setJob] = useState<Job>();
  const [jobId, setJobId] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [editing, setEditing] = useState(false);

  const settle = (toolResult: ToolResult) => {
    const settled = jobOf(toolResult);
    if (settled) {
      setJobId(settled.id);
      setJob(settled);
    } else if (toolResult.isError) {
      setFailure(textOf(toolResult));
    }
  };

  useEffect(() => { if (initialResult && !ownCall) settle(initialResult); }, [initialResult]);

  useEffect(() => {
    if (!ownCall) return;
    let current = true;
    ownCall.then(toolResult => current && settle(toolResult), (e: Error) => current && setFailure(e.message));
    return () => { current = false; };
  }, [ownCall]);

  // MCP Apps hosts don't pass progress notifications to views, so the view polls once a second.
  // render_video's jobId arrives only when that call returns, so until then it follows the newest unfinished job.
  const polling = !failure && !finished(job);
  useEffect(() => {
    if (!polling) return;
    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const latest = jobOf(await app.callServerTool({ name: 'get_render', arguments: jobId ? { jobId } : {} }) as ToolResult);
        if (latest && (jobId || !finished(latest))) setJob(latest);
      } catch { /* the next poll retries */ } finally {
        busy = false;
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [app, jobId, polling]);

  // Tell the model about renders the user started from the view; it already sees its own call's result.
  useEffect(() => {
    if (ownCall && job?.phase === 'completed') {
      void app.updateModelContext({ content: [{ type: 'text', text: `The user re-rendered the video from the view with ${JSON.stringify({ ...args, html: args.html ? '(same HTML)' : undefined })}. It was saved to ${job.output}.` }] });
    }
  }, [job?.phase]);

  const start = (next: RenderArgs) => {
    setArgs(next);
    setJob(undefined);
    setJobId(undefined);
    setFailure(undefined);
    setEditing(false);
    setOwnCall(app.callServerTool({ name: 'render_video', arguments: { ...next } }) as Promise<ToolResult>);
  };

  if (editing) return <RenderForm initial={args} onSubmit={start} onCancel={() => setEditing(false)} />;
  if (failure || job?.phase === 'failed') return <Failed app={app} message={failure ?? job?.error ?? 'The render failed.'} onEdit={() => setEditing(true)} />;
  if (job?.phase === 'cancelled') {
    return (
      <main className="card">
        <h2>Render cancelled</h2>
        <div className="actions end"><button onClick={() => setEditing(true)}><Icon icon={rotateCcw} />Re-render</button></div>
      </main>
    );
  }
  if (job?.phase === 'completed') return <Completed app={app} job={job} args={args} onEdit={() => setEditing(true)} />;
  return <Progress app={app} args={args} job={job} />;
}

function Progress({ app, args, job }: { app: App; args: RenderArgs; job?: Job }) {
  const firstFrame = useRef<{ at: number; frames: number }>(undefined);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const frames = job?.framesRendered ?? 0;
  const total = job?.totalFrames ?? Math.round((args.duration ?? 10) * (args.fps ?? 60));
  if (job?.phase === 'rendering' && !firstFrame.current) firstFrame.current = { at: Date.now(), frames };
  // Encoding counts as one step after the last frame, like the server's MCP progress.
  const fraction = job?.phase === 'encoding' ? total / (total + 1) : frames / (total + 1);

  let remaining: string | undefined;
  const first = firstFrame.current;
  if (job?.phase === 'rendering' && first && frames > first.frames) {
    const perFrame = (now - first.at) / (frames - first.frames);
    remaining = `~${formatSeconds(((total - frames) * perFrame) / 1000)} left`;
  }

  return (
    <main className="card">
      <div className="header">
        <h2>{phaseLabels[job?.phase ?? 'launching']}</h2>
        {job?.output && <p className="muted small path" title={job.output}>{shortenPath(job.output, 48)}</p>}
      </div>
      <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
        {frames > 0 || job?.phase === 'encoding'
          ? <div style={{ width: `${fraction * 100}%` }} />
          : <div className="indeterminate" />}
      </div>
      {(frames > 0 || job?.phase === 'encoding') && (
        <p className="muted">{Math.round(fraction * 100)}%{remaining ? ` · ${remaining}` : ''}</p>
      )}
      <div className="actions end">
        <button disabled={!job} onClick={() => job && void app.callServerTool({ name: 'cancel_render', arguments: { jobId: job.id } })}>Cancel</button>
      </div>
    </main>
  );
}

function Completed({ app, job, args, onEdit }: { app: App; job: Job; args: RenderArgs; onEdit: () => void }) {
  const [preview, setPreview] = useState<{ poster?: string; video?: string }>();
  const [note, setNote] = useState<string>();
  const [showInfo, setShowInfo] = useState(false);
  useEffect(() => {
    // A failed preview only leaves the placeholder; the video itself is still saved.
    app.callServerTool({ name: 'get_preview', arguments: { jobId: job.id } }).then(
      result => setPreview(result.isError ? {} : result.structuredContent ?? {}),
      () => setPreview({}),
    );
  }, [job.id]);

  const reveal = async () => {
    const result = await app.callServerTool({ name: 'reveal_output', arguments: { jobId: job.id } }) as ToolResult;
    if (result.isError) setNote(textOf(result));
  };
  const name = job.output?.split(/[/\\]/).pop();

  return (
    <main className="card">
      <div className="player">
        {preview?.video
          ? <video src={preview.video} poster={preview.poster} controls autoPlay loop muted playsInline />
          : preview?.poster ? <img src={preview.poster} alt="First look at the video" /> : <div className="placeholder">{preview ? 'No preview' : 'Loading preview…'}</div>}
      </div>
      <div className="title">
        <h2 title={job.output}>{name}</h2>
        <button className="icon" title="Show in folder" aria-label="Show in folder" onClick={() => void reveal()}><Icon icon={folderOpen} /></button>
        <button className={`icon${showInfo ? ' on' : ''}`} title={details(job, args).join('\n')} aria-label="Video details" aria-expanded={showInfo}
          onClick={() => setShowInfo(!showInfo)}><Icon icon={info} /></button>
      </div>
      {showInfo && <ul className="details small muted">{details(job, args).map(line => <li key={line}>{line}</li>)}</ul>}
      {job.warnings.map(warning => <p key={warning} className="warning small">{warning}</p>)}
      {note && <p className="muted small">{note}</p>}
      <div className="actions end">
        <button onClick={onEdit}><Icon icon={rotateCcw} />Re-render</button>
      </div>
    </main>
  );
}

function Failed({ app, message, onEdit }: { app: App; message: string; onEdit: () => void }) {
  // Playwright appends a debugging call log that means nothing to most users.
  message = message.split(/\n\s*Call log:/)[0];
  const needsSetup = /chrome is required|ffmpeg/i.test(message);
  return (
    <main className="card">
      <h2>Render failed</h2>
      <p className="error">{message}</p>
      <div className="actions">
        {needsSetup && <button className="primary" onClick={() => void app.openLink({ url: SETUP_URL })}>Setup instructions</button>}
        <button onClick={onEdit}>Edit and retry</button>
      </div>
    </main>
  );
}

const resolutionNames = Object.keys(RESOLUTIONS) as ResolutionName[];

function RenderForm({ initial, onSubmit, onCancel }: { initial: RenderArgs; onSubmit: (args: RenderArgs) => void; onCancel: () => void }) {
  const [resolution, setResolution] = useState<string>(initial.resolution ?? (initial.width || initial.height ? 'custom' : '720p'));
  const preset = initial.resolution ? RESOLUTIONS[initial.resolution] : undefined;
  const [width, setWidth] = useState(initial.width ?? preset?.width ?? 1280);
  const [height, setHeight] = useState(initial.height ?? preset?.height ?? 720);
  const [duration, setDuration] = useState(initial.duration ?? 10);
  const [fps, setFps] = useState(initial.fps ?? 60);
  const [format, setFormat] = useState(initial.format ?? (initial.filename?.toLowerCase().endsWith('.mp4') ? 'mp4' : 'webm'));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // Re-renders keep the same page, and get a new dated file name so they never replace the first video.
    onSubmit({
      ...(initial.html !== undefined ? { html: initial.html } : { source: initial.source }),
      ...(resolution === 'custom' ? { width, height } : { resolution: resolution as ResolutionName }),
      duration, fps, format,
      ...(initial.outputDir ? { outputDir: initial.outputDir } : {}),
    });
  };

  return (
    <form className="card form" onSubmit={submit}>
      <h2>Render settings</h2>
      <label>
        Size
        <select value={resolution} onChange={e => setResolution(e.target.value)}>
          {resolutionNames.map(name => <option key={name} value={name}>{name} · {RESOLUTIONS[name].description}, {RESOLUTIONS[name].width}×{RESOLUTIONS[name].height}</option>)}
          <option value="custom">Custom size</option>
        </select>
      </label>
      {resolution === 'custom' && (
        <div className="row">
          <label>Width<input type="number" min={2} value={width} onChange={e => setWidth(Number(e.target.value))} /></label>
          <label>Height<input type="number" min={2} value={height} onChange={e => setHeight(Number(e.target.value))} /></label>
        </div>
      )}
      <Slider label="Length" unit="s" min={1} max={Math.max(60, initial.duration ?? 0)} step={0.5} marks={[5, 10, 30, 60]} value={duration} onChange={setDuration} />
      <Slider label="Frame rate" unit=" fps" min={1} max={120} step={1} marks={[30, 60, 120]} value={fps} onChange={setFps} />
      <label>
        Format
        <select value={format} onChange={e => setFormat(e.target.value as 'webm' | 'mp4')}>
          <option value="webm">WebM</option>
          <option value="mp4">MP4</option>
        </select>
      </label>
      <div className="actions apart">
        <button type="button" onClick={onCancel}>Back</button>
        <button className="primary" type="submit">Render</button>
      </div>
    </form>
  );
}

/** A thumb-friendly slider that never opens a keyboard; tapping a mark jumps to that common value. */
function Slider({ label, unit, min, max, step, marks, value, onChange }: {
  label: string; unit: string; min: number; max: number; step: number; marks: number[]; value: number; onChange: (value: number) => void;
}) {
  const at = (mark: number) => (mark - min) / (max - min);
  return (
    <div className="slider">
      <div className="slider-head"><span>{label}</span><strong>{value}{unit}</strong></div>
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value} onChange={e => onChange(Number(e.target.value))} />
      <div className="marks">
        {marks.filter(mark => mark <= max).map(mark => (
          // The 16px thumb's center travels from 8px to (width - 8px), so marks line up with it.
          <button key={mark} type="button" className={mark === value ? 'on' : ''} style={{ left: `calc(${at(mark) * 100}% + ${8 - at(mark) * 16}px)` }}
            onClick={() => onChange(mark)}>{mark}</button>
        ))}
      </div>
    </div>
  );
}

/** The settings and stats behind the info icon on the finished card. */
function details(job: Job, args: RenderArgs): string[] {
  const preset = args.resolution ? RESOLUTIONS[args.resolution] : undefined;
  const size = `${args.width ?? preset?.width ?? 1280}×${args.height ?? preset?.height ?? 720}`;
  return [
    `Size: ${args.resolution ? `${args.resolution} (${size})` : size}`,
    `Length: ${args.duration ?? 10}s at ${args.fps ?? 60} fps`,
    `Format: ${job.output?.split('.').pop()?.toUpperCase()}`,
    ...(job.startedAt && job.finishedAt ? [`Rendered in ${formatSeconds((job.finishedAt - job.startedAt) / 1000)}`] : []),
    `Folder: ${job.output?.replace(/[/\\][^/\\]*$/, '')}`,
  ];
}

/** Shortens a long path: a long folder becomes its last folder, and a long file name loses its middle. */
function shortenPath(path: string, max = 64): string {
  if (path.length <= max) return path;
  const parts = path.split(/([/\\])/);
  const name = parts.pop()!;
  const folder = parts.join('');
  const shownFolder = folder.length > max / 2 && parts.length > 3 ? `…${parts.slice(-3).join('')}` : folder;
  const room = Math.max(16, max - shownFolder.length);
  if (name.length <= room) return shownFolder + name;
  const tail = Math.ceil((room - 1) / 2);
  return `${shownFolder}${name.slice(0, room - 1 - tail)}…${name.slice(-tail)}`;
}

function formatSeconds(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

createRoot(document.getElementById('root')!).render(<StrictMode><RenderView /></StrictMode>);
