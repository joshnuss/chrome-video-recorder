import type { App } from '@modelcontextprotocol/ext-apps';
import folderOpen from '@iconify-icons/lucide/folder-open';
import info from '@iconify-icons/lucide/info';
import rotateCcw from '@iconify-icons/lucide/rotate-ccw';
// Icon data is bundled, because views can't fetch icons from Iconify's API.
import { Icon } from '@iconify/react';
import { useApp, useHostStyles } from '@modelcontextprotocol/ext-apps/react';
import { RESOLUTIONS, type ResolutionName } from 'chrome-video-recorder/dist/resolutions.js';
import { StrictMode, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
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
  /** The settings the server used, without the HTML; a re-render's input holds only what changed. */
  settings?: RenderArgs;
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
  const [job, setJob] = useState<Job>();
  const [failure, setFailure] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState<string>();
  const args = job?.settings ?? initialArgs;

  useEffect(() => {
    if (!initialResult) return;
    const settled = jobOf(initialResult);
    if (settled) setJob(settled);
    else if (initialResult.isError) setFailure(textOf(initialResult));
  }, [initialResult]);

  // MCP Apps hosts don't pass progress notifications to views, so the view polls once a second.
  // render_video's jobId arrives only when that call returns, so until then it follows the newest unfinished job.
  const jobId = job?.id;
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

  // A re-render is a new render_video call from the model, so it gets its own card and this video stays in the chat.
  const rerender = async (settings: RenderArgs) => {
    setEditing(false);
    const text = `Render this video again: call render_video with ${JSON.stringify({ from: jobId, ...settings })}.`;
    try {
      const { isError } = await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] });
      setNote(isError ? 'This app could not start a new render. Ask for one in the chat.' : 'A new render will appear below.');
    } catch {
      setNote('This app could not start a new render. Ask for one in the chat.');
    }
  };
  const edit = jobId ? () => { setNote(undefined); setEditing(true); } : undefined;

  if (editing) return <RenderForm initial={args} onSubmit={rerender} onCancel={() => setEditing(false)} />;
  if (failure || job?.phase === 'failed') return <Failed app={app} message={failure ?? job?.error ?? 'The render failed.'} note={note} onEdit={edit} />;
  if (job?.phase === 'cancelled') {
    return (
      <main className="card">
        <h2>Render cancelled</h2>
        {note && <p className="muted small">{note}</p>}
        <div className="actions end"><button onClick={edit}><Icon icon={rotateCcw} />Re-render</button></div>
      </main>
    );
  }
  if (job?.phase === 'completed') return <Completed app={app} job={job} args={args} note={note} onEdit={edit!} />;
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

function Completed({ app, job, args, note: rerenderNote, onEdit }: { app: App; job: Job; args: RenderArgs; note?: string; onEdit: () => void }) {
  const [preview, setPreview] = useState<{ poster?: string; video?: string }>();
  const [revealError, setNote] = useState<string>();
  const note = revealError ?? rerenderNote;
  const [showInfo, setShowInfo] = useState(false);
  const [tipShift, setTipShift] = useState(0);
  const cardRef = useRef<HTMLElement>(null);
  const infoRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // A failed preview only leaves the placeholder; the video itself is still saved.
    app.callServerTool({ name: 'get_preview', arguments: { jobId: job.id } }).then(
      result => setPreview(result.isError ? {} : result.structuredContent ?? {}),
      () => setPreview({}),
    );
  }, [job.id]);

  // Dismiss the floating tooltip on outside click or Escape.
  useEffect(() => {
    if (!showInfo) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!infoRef.current?.contains(event.target as Node)) setShowInfo(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowInfo(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showInfo]);

  // Keep the floating tooltip inside the card edges while the caret stays centered on the icon.
  useLayoutEffect(() => {
    if (!showInfo || !cardRef.current || !infoRef.current || !tipRef.current) {
      setTipShift(0);
      return;
    }
    const update = () => {
      if (!cardRef.current || !infoRef.current || !tipRef.current) return;
      const card = cardRef.current.getBoundingClientRect();
      const anchor = infoRef.current.getBoundingClientRect();
      const tip = tipRef.current.getBoundingClientRect();
      const pad = 12;
      const center = anchor.left + anchor.width / 2;
      const half = tip.width / 2;
      const minLeft = card.left + pad;
      const maxRight = card.right - pad;
      let next = 0;
      if (center + half > maxRight) next = maxRight - (center + half);
      else if (center - half < minLeft) next = minLeft - (center - half);
      setTipShift(Math.round(next));
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [showInfo]);

  const reveal = async () => {
    const result = await app.callServerTool({ name: 'reveal_output', arguments: { jobId: job.id } }) as ToolResult;
    if (result.isError) setNote(textOf(result));
  };
  const name = job.output?.split(/[/\\]/).pop();

  return (
    <main className="card" ref={cardRef}>
      <div className="player">
        {preview?.video
          ? <video src={preview.video} poster={preview.poster} controls autoPlay loop muted playsInline />
          : preview?.poster ? <img src={preview.poster} alt="First look at the video" /> : <div className="placeholder">{preview ? 'No preview' : 'Loading preview…'}</div>}
      </div>
      <div className="title">
        <h2 title={job.output}>{name}</h2>
        <button className="icon" title="Show in folder" aria-label="Show in folder" onClick={() => void reveal()}><Icon icon={folderOpen} /></button>
        <span className="info-anchor" ref={infoRef}>
          <button
            className={`icon${showInfo ? ' on' : ''}`}
            title={showInfo ? undefined : 'Video details'}
            aria-label="Video details"
            aria-expanded={showInfo}
            onClick={() => setShowInfo(open => !open)}
          >
            <Icon icon={info} />
          </button>
          {showInfo && (
            <div
              ref={tipRef}
              role="tooltip"
              className="tooltip small"
              style={{ '--shift': `${tipShift}px` } as CSSProperties}
            >
              <ul className="details">{details(job, args).map(line => <li key={line}>{line}</li>)}</ul>
            </div>
          )}
        </span>
      </div>
      {job.warnings.map(warning => <p key={warning} className="warning small">{warning}</p>)}
      {note && <p className="muted small">{note}</p>}
      <div className="actions end">
        <button onClick={onEdit}><Icon icon={rotateCcw} />Re-render</button>
      </div>
    </main>
  );
}

function Failed({ app, message, note, onEdit }: { app: App; message: string; note?: string; onEdit?: () => void }) {
  // Playwright appends a debugging call log that means nothing to most users.
  message = message.split(/\n\s*Call log:/)[0];
  const needsSetup = /chrome is required|ffmpeg/i.test(message);
  return (
    <main className="card">
      <h2>Render failed</h2>
      <p className="error">{message}</p>
      {note && <p className="muted small">{note}</p>}
      <div className="actions">
        {needsSetup && <button className="primary" onClick={() => void app.openLink({ url: SETUP_URL })}>Setup instructions</button>}
        {onEdit && <button onClick={onEdit}>Edit and retry</button>}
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
    // The server reuses the earlier render's page and folder, and gives the video a new dated name.
    onSubmit({
      ...(resolution === 'custom' ? { width, height } : { resolution: resolution as ResolutionName }),
      duration, fps, format,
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
