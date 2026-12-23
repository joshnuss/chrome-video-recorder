import type { App } from '@modelcontextprotocol/ext-apps';
import check from '@iconify-icons/lucide/check';
import copy from '@iconify-icons/lucide/copy';
import folderOpen from '@iconify-icons/lucide/folder-open';
import info from '@iconify-icons/lucide/info';
import maximize from '@iconify-icons/lucide/maximize';
import minimize from '@iconify-icons/lucide/minimize';
import pauseIcon from '@iconify-icons/lucide/pause';
import playIcon from '@iconify-icons/lucide/play';
import rotateCcw from '@iconify-icons/lucide/rotate-ccw';
import scissors from '@iconify-icons/lucide/scissors';
import share from '@iconify-icons/lucide/share-2';
import volume from '@iconify-icons/lucide/volume-2';
import volumeX from '@iconify-icons/lucide/volume-x';
import dropbox from '@iconify-icons/simple-icons/dropbox';
import googleDrive from '@iconify-icons/simple-icons/googledrive';
import instagram from '@iconify-icons/simple-icons/instagram';
import tiktok from '@iconify-icons/simple-icons/tiktok';
import x from '@iconify-icons/simple-icons/x';
import youtube from '@iconify-icons/simple-icons/youtube';
// Icon data is bundled, because views can't fetch icons from Iconify's API.
import { Icon } from '@iconify/react';
import { useApp, useHostStyles } from '@modelcontextprotocol/ext-apps/react';
import { RESOLUTIONS, type ResolutionName } from 'chrome-video-recorder/dist/resolutions.js';
import {
  StrictMode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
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
  workers?: number;
  outputDir?: string;
  filename?: string;
  format?: 'webm' | 'mp4';
}

interface Job {
  id: string;
  trim?: { jobId: string; startFrame: number };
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
const destinations = [
  { label: 'X', icon: x, url: 'https://x.com/compose/post' },
  { label: 'Instagram', icon: instagram, url: 'https://www.instagram.com/' },
  { label: 'Google Drive', icon: googleDrive, url: 'https://drive.google.com/drive/my-drive' },
  { label: 'TikTok', icon: tiktok, url: 'https://www.tiktok.com/upload' },
  { label: 'YouTube', icon: youtube, url: 'https://www.youtube.com/upload' },
  { label: 'Dropbox', icon: dropbox, url: 'https://www.dropbox.com/home' },
];
const finished = (job?: Job) => job !== undefined && ['completed', 'failed', 'cancelled'].includes(job.phase);
const jobOf = (result: ToolResult) => (result.structuredContent?.id ? result.structuredContent as unknown as Job : undefined);
const textOf = (result: ToolResult) => result.content?.find(block => block.type === 'text')?.text ?? 'Something went wrong.';

const phaseLabels: Record<Job['phase'], string> = {
  queued: 'Queued',
  launching: 'Starting',
  starting: 'Loading',
  rendering: 'Rendering',
  encoding: 'Encoding',
  completed: 'Video saved',
  failed: 'Render failed',
  cancelled: 'Render cancelled',
};

function RenderView() {
  const [args, setArgs] = useState<RenderArgs>();
  const [result, setResult] = useState<ToolResult>();
  const { app, error } = useApp({
    appInfo: { name: 'Chrome Video Recorder', version: '1.0.0' },
    capabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
    onAppCreated: app => {
      app.ontoolinput = ({ arguments: input }) => setArgs(input as RenderArgs);
      app.ontoolresult = toolResult => setResult(toolResult as ToolResult);
    },
  });
  useHostStyles(app, app?.getHostContext());

  if (error) return <main className="card"><p className="error">{error.message}</p></main>;
  if (!app || (!args && !result)) return <main className="card"><h2 className="stage">Connecting</h2></main>;
  return <Render app={app} initialArgs={args ?? {}} initialResult={result} />;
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

  // MCP Apps hosts don't pass progress notifications to views, so poll during capture.
  // render_video's jobId arrives only when that call returns, so until then it follows the newest unfinished job.
  const jobId = job?.id;
  const polling = !failure && !finished(job);
  useEffect(() => {
    if (!polling) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await app.callServerTool({ name: 'get_render', arguments: jobId ? { jobId } : {} }) as ToolResult;
        const latest = jobOf(response);
        if (!stopped && jobId && response.isError && !latest) setFailure('This render is no longer available. Check the original video folder.');
        if (!stopped && latest && (jobId || !finished(latest))) setJob(latest);
      } catch { /* the next poll retries */ }
      if (!stopped) timer = setTimeout(poll, 250);
    };
    timer = setTimeout(poll, jobId ? 0 : 1000);
    return () => { stopped = true; clearTimeout(timer); };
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
  const edit = jobId && !job?.trim ? () => { setNote(undefined); setEditing(true); } : undefined;

  if (editing) return <RenderForm initial={args} onSubmit={rerender} onCancel={() => setEditing(false)} />;
  if (failure || job?.phase === 'failed') return <Failed app={app} message={failure ?? job?.error ?? 'The render failed.'} note={note} onEdit={edit} />;
  if (job?.phase === 'cancelled') {
    return (
      <main className="card">
        <h2>Render cancelled</h2>
        {note && <p className="muted small">{note}</p>}
        {edit && <div className="actions end"><button onClick={edit}><Icon icon={rotateCcw} />Re-render</button></div>}
      </main>
    );
  }
  if (job?.phase === 'completed') return <Completed key={job.id} app={app} job={job} args={args} note={note} onEdit={edit} />;
  return <Progress app={app} args={args} job={job} />;
}

function Progress({ app, args, job }: { app: App; args: RenderArgs; job?: Job }) {
  const firstFrame = useRef<{ at: number; frames: number }>(undefined);
  const frames = job?.framesRendered ?? 0;
  const total = job?.totalFrames ?? Math.round((args.duration ?? 10) * (args.fps ?? 60));
  if (job?.phase === 'rendering' && !firstFrame.current) firstFrame.current = { at: Date.now(), frames };
  // FFmpeg doesn't report a fraction. Don't show a frozen 100% while it encodes.
  const percent = job?.phase === 'rendering' ? Math.floor(frames / total * 100) : undefined;

  let remaining: string | undefined;
  const first = firstFrame.current;
  if (job?.phase === 'rendering' && first && frames > first.frames) {
    const perFrame = (Date.now() - first.at) / (frames - first.frames);
    remaining = `~${formatSeconds(Math.ceil((total - frames) * perFrame / 1000))} left`;
  }

  return (
    <main className="card">
      <div className="header">
        <h2 className="stage">{phaseLabels[job?.phase ?? 'launching']}</h2>
        {job?.output && <p className="muted small path" title={job.output}>{shortenPath(job.output, 48)}</p>}
      </div>
      <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        {percent !== undefined
          ? <div key="capture" style={{ width: `${frames / total * 100}%` }} />
          : <div className="indeterminate" />}
      </div>
      {percent !== undefined && (
        <p className="muted">{percent}%{remaining ? ` · ${remaining}` : ''}</p>
      )}
      <div className="actions end">
        <button disabled={!job} onClick={() => job && void app.callServerTool({ name: 'cancel_render', arguments: { jobId: job.id } })}>Cancel</button>
      </div>
    </main>
  );
}

function Completed({ app, job, args, note: rerenderNote, onEdit }: { app: App; job: Job; args: RenderArgs; note?: string; onEdit?: () => void }) {
  const [preview, setPreview] = useState<{ poster?: string; localVideo?: string; video?: string; hasAudio?: boolean; thumbnails?: string[]; frames?: string[] }>();
  const video = preview?.localVideo ?? preview?.video;
  const [useFrames, setUseFrames] = useState(false);
  const [playerNote, setNote] = useState<string>();
  const note = playerNote ?? rerenderNote;
  const [popup, setPopup] = useState<'info' | 'share'>();
  const showInfo = popup === 'info';
  const showShare = popup === 'share';
  const [copyState, setCopyState] = useState<'copied' | 'path' | 'manual'>();
  const [tipShift, setTipShift] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState<number>();
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [volumePercent, setVolumePercent] = useState(100);
  const muteLabel = muted ? 'Unmute' : 'Mute';
  const [speed, setSpeed] = useState(1);
  const [scrubbed, setScrubbed] = useState(false);
  const [trim, setTrim] = useState<{ start: number; end: number; clip?: Job }>();
  const [exporting, setExporting] = useState(false);
  const exportDisabled = exporting || (trim && trim.end - trim.start === job.totalFrames);
  const copyLabel = copyState === 'copied' ? 'Video file copied' : trim ? 'Copy selection' : 'Copy video file';
  const shareLabel = trim ? 'Share selection' : 'Share video';
  const fps = args.fps ?? 60;
  const start = trim ? trim.start / fps : 0;
  const end = trim ? trim.end / fps : 0;
  const cardRef = useRef<HTMLElement>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const shareRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const wasPlayingRef = useRef(false);
  const [fullscreen, setFullscreen] = useState(app.getHostContext()?.displayMode === 'fullscreen');
  const hostFullscreen = app.getHostContext()?.availableDisplayModes?.includes('fullscreen');
  const fullscreenLabel = fullscreen ? 'Exit fullscreen' : 'Enter fullscreen';

  const toggleFullscreen = async () => {
    setNote(undefined);
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (hostFullscreen || fullscreen) {
        const mode = fullscreen ? 'inline' : 'fullscreen';
        const result = await app.requestDisplayMode({ mode });
        setFullscreen(result.mode === 'fullscreen');
        if (result.mode !== mode) setNote('The host declined the display change.');
      } else await cardRef.current?.requestFullscreen();
    } catch {
      setNote('The host could not switch display modes.');
    }
  };

  useEffect(() => {
    const syncBrowser = () => setFullscreen(document.fullscreenElement === cardRef.current);
    const syncHost = ({ displayMode }: { displayMode?: string }) => {
      if (displayMode && !document.fullscreenElement) setFullscreen(displayMode === 'fullscreen');
    };
    document.addEventListener('fullscreenchange', syncBrowser);
    app.addEventListener('hostcontextchanged', syncHost);
    return () => {
      document.removeEventListener('fullscreenchange', syncBrowser);
      app.removeEventListener('hostcontextchanged', syncHost);
    };
  }, [app]);

  useEffect(() => {
    // A failed preview only leaves the placeholder; the video itself is still saved.
    app.callServerTool({ name: 'get_preview', arguments: { jobId: job.id } }).then(
      result => setPreview(result.isError ? {} : result.structuredContent ?? {}),
      () => setPreview({}),
    );
  }, [job.id]);

  // Keep the filmstrip playhead gliding smoothly in sync with the video player.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let raf = 0;
    const sync = () => {
      setCurrentTime(video.currentTime);
      if (!video.paused && !video.ended) raf = requestAnimationFrame(sync);
    };
    const onPlay = () => { setPlaying(true); cancelAnimationFrame(raf); raf = requestAnimationFrame(sync); };
    const onStop = () => { setPlaying(false); cancelAnimationFrame(raf); setCurrentTime(video.currentTime); };
    const onSync = () => setCurrentTime(video.currentTime);
    const onMeta = () => { if (Number.isFinite(video.duration) && video.duration > 0) setVideoDuration(video.duration); };
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onStop);
    video.addEventListener('ended', onStop);
    video.addEventListener('seeked', onSync);
    video.addEventListener('timeupdate', onSync);
    video.addEventListener('loadedmetadata', onMeta);
    setPlaying(!video.paused && !video.ended);
    if (!video.paused && !video.ended) raf = requestAnimationFrame(sync);
    onMeta();
    return () => {
      cancelAnimationFrame(raf);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onStop);
      video.removeEventListener('ended', onStop);
      video.removeEventListener('seeked', onSync);
      video.removeEventListener('timeupdate', onSync);
      video.removeEventListener('loadedmetadata', onMeta);
    };
  }, [video, useFrames]);

  // Only one toolbar popup can be open at a time.
  useEffect(() => {
    if (!popup) return;
    const dismissOutside = (event: Event) => {
      if (!anchorRef.current?.contains(event.target as Node)) setPopup(undefined);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (showShare) shareRef.current?.focus();
      setPopup(undefined);
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [popup]);

  // Keep the floating tooltip inside the card edges while the caret stays centered on the icon.
  useLayoutEffect(() => {
    if (!popup || !cardRef.current || !anchorRef.current || !tipRef.current) {
      setTipShift(0);
      return;
    }
    const update = () => {
      if (!cardRef.current || !anchorRef.current || !tipRef.current) return;
      const card = cardRef.current.getBoundingClientRect();
      const anchor = anchorRef.current.getBoundingClientRect();
      if (showShare) tipRef.current.style.setProperty('--room', `${anchor.top - card.top - 24}px`);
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
    const observer = new ResizeObserver(update);
    observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, [popup]);

  useEffect(() => {
    if (copyState !== 'copied' && copyState !== 'path') return;
    const timer = setTimeout(() => setCopyState(undefined), copyState === 'path' ? 5000 : 2000);
    return () => clearTimeout(timer);
  }, [copyState]);

  const copyFile = async (target: Job) => {
    const result = await app.callServerTool({ name: 'copy_output', arguments: { jobId: target.id } }).catch(() => null);
    if (result && !result.isError) return setCopyState('copied');
    try {
      await navigator.clipboard.writeText(target.output!);
      setCopyState('path');
    } catch {
      setCopyState('manual');
    }
  };

  const reveal = async (target: Job) => {
    setNote(undefined);
    try {
      const result = await app.callServerTool({ name: 'reveal_output', arguments: { jobId: target.id } }) as ToolResult;
      if (result.isError) setNote(textOf(result));
    } catch {
      setNote(`Could not open the folder. Video saved at ${target.output}`);
    }
  };
  const openDestination = async (target: Job, url: string) => {
    const result = await app.openLink({ url }).catch(() => null);
    if (!result || result.isError) {
      setNote(`Open ${url} in your browser and upload ${target.output}`);
      return;
    }
    await reveal(target);
  };
  const name = job.output?.split(/[/\\]/).pop();

  const duration = trim ? job.totalFrames / fps : videoDuration ?? args.duration ?? 10;
  const preset = args.resolution ? RESOLUTIONS[args.resolution] : undefined;
  const aspect = (args.width ?? preset?.width ?? 1280) / (args.height ?? preset?.height ?? 720);
  const frames = preview?.frames;
  useEffect(() => {
    if (!useFrames) return;
    let stopped = false;
    app.callServerTool({ name: 'get_preview', arguments: { jobId: job.id, framesOnly: true } }).then(result => {
      if (stopped) return;
      const images = (result as ToolResult).structuredContent?.frames;
      if (Array.isArray(images) && images.length) setPreview(previous => ({ ...previous, frames: images }));
      else setNote('Open the saved video from its folder to play it.');
    }, () => { if (!stopped) setNote('Open the saved video from its folder to play it.'); });
    return () => { stopped = true; };
  }, [app, job.id, useFrames]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = speed;
  }, [video, speed]);

  useLayoutEffect(() => {
    if (videoRef.current) videoRef.current.volume = volumePercent / 100;
  }, [video, volumePercent]);

  useEffect(() => {
    if (!playing || !frames) return;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const elapsed = (now - last) / 1000;
      last = now;
      setCurrentTime(time => (time + elapsed * speed) % duration);
    }, 1000 / 30);
    return () => clearInterval(timer);
  }, [playing, frames, duration, speed]);

  const playbackFailed = () => {
    setPlaying(false);
    if (preview?.localVideo && preview.video) setPreview({ ...preview, localVideo: undefined });
    else setUseFrames(true);
  };
  const play = (video: HTMLVideoElement) => {
    video.play().catch(error => {
      if (error.name !== 'AbortError') playbackFailed();
    });
  };
  const togglePlay = () => {
    const video = videoRef.current;
    if (trim && !playing && (currentTime < start || currentTime >= end)) seek(start);
    if (!video) return setPlaying(active => !active);
    if (video.paused || video.ended) play(video);
    else video.pause();
  };
  const scrubStart = () => {
    wasPlayingRef.current = playing;
    if (playing) togglePlay();
  };
  const seek = (time: number) => {
    setCurrentTime(time);
    setScrubbed(true);
    if (videoRef.current) videoRef.current.currentTime = time;
  };
  useEffect(() => {
    if (trim && playing && (currentTime >= end || currentTime < start)) seek(start);
  }, [trim, playing, currentTime, start, end]);

  const exportVideo = async (action: (target: Job) => void | Promise<void>) => {
    setExporting(true);
    setCopyState(undefined);
    setNote(undefined);
    try {
      if (!trim) return await action(job);
      if (playing) togglePlay();
      if (trim.clip) return await action(trim.clip);

      let result = await app.callServerTool({ name: 'trim_video', arguments: { jobId: job.id, start, end } }) as ToolResult;
      let clip = jobOf(result);
      while (clip && !finished(clip) && !result.isError) {
        result = await app.callServerTool({ name: 'get_render', arguments: { jobId: clip.id, waitSeconds: 5 } }) as ToolResult;
        clip = jobOf(result);
      }
      if (result.isError || clip?.phase !== 'completed' || !clip.output) return setNote(textOf(result));
      // Copy, Share and Save reuse the same file until either handle moves.
      setTrim({ ...trim, clip });
      await action(clip);
    } catch {
      setNote('Could not export the selection. Check the video folder and try again.');
    } finally {
      setExporting(false);
    }
  };
  const closeTrim = () => {
    setTrim(undefined);
    setCopyState(undefined);
    setNote(undefined);
  };
  const scrubEnd = () => {
    if (wasPlayingRef.current) {
      wasPlayingRef.current = false;
      togglePlay();
    }
  };
  const navigateShare = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = event.currentTarget.querySelectorAll('button');
    const index = Array.from(items).indexOf(event.target as HTMLButtonElement);
    let next;
    switch (event.key) {
      case 'ArrowDown': next = (index + 1) % items.length; break;
      case 'ArrowUp': next = (index + items.length - 1) % items.length; break;
      case 'Home': next = 0; break;
      case 'End': next = items.length - 1; break;
      case 'Tab':
        shareRef.current?.focus();
        setPopup(undefined);
        return;
      default: return;
    }
    event.preventDefault();
    items[next].focus();
  };
  const playable = Boolean((!useFrames && video) || frames);
  const images = frames ?? (scrubbed ? preview?.thumbnails : undefined);
  const stillImage = (images?.length
    ? images[Math.min(images.length - 1, Math.floor((currentTime / duration) * images.length))]
    : undefined) ?? preview?.poster;
  const hasTimeline = Boolean(preview?.thumbnails && preview.thumbnails.length > 0);

  return (
    <main className={fullscreen ? 'card fullscreen' : 'card'} ref={cardRef}>
      <div className={`player${hasTimeline && playable ? (playing ? ' playing' : ' paused') : ''}`}>
        {!useFrames && video
          ? <video
              key={video === preview?.localVideo ? 'local' : 'inline'}
              ref={videoRef}
              className={hasTimeline ? 'clickable' : undefined}
              src={video}
              poster={preview?.poster}
              controls={!hasTimeline}
              onError={playbackFailed}
              loop
              muted={muted}
              playsInline
              onClick={hasTimeline ? togglePlay : undefined}
            />
          : stillImage ? <img src={stillImage} className={frames ? 'clickable' : undefined} onClick={frames ? togglePlay : undefined} alt="Preview frame of the video" /> : <div className="placeholder">{preview ? 'No preview' : 'Loading preview…'}</div>}
        {hasTimeline && playable && (
          <button
            type="button"
            className="player-play"
            aria-label={playing ? 'Pause' : 'Play'}
            title={playing ? 'Pause' : 'Play'}
            onClick={togglePlay}
          >
            <Icon icon={playing ? pauseIcon : playIcon} />
          </button>
        )}
        {(hasTimeline || fullscreen) && (
          <div className="player-controls small">
            {hasTimeline && !useFrames && video && preview?.hasAudio !== false && (
              <div className="player-volume">
                <button type="button" aria-label={muteLabel} title={muteLabel} onClick={() => setMuted(!muted)}>
                  <Icon icon={muted ? volumeX : volume} />
                </button>
                <input type="range" aria-label="Volume" min={0} max={100} value={muted ? 0 : volumePercent}
                  aria-valuetext={`${muted ? 0 : volumePercent}%`}
                  onChange={event => {
                    const level = event.currentTarget.valueAsNumber;
                    setMuted(level === 0);
                    if (level > 0) setVolumePercent(level);
                  }} />
              </div>
            )}
            {hasTimeline && playable && (
              <select aria-label="Playback speed" title="Playback speed" value={speed} onChange={event => setSpeed(Number(event.target.value))}>
                {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map(rate => (
                  <option key={rate} value={rate}>{rate}×</option>
                ))}
              </select>
            )}
            {hasTimeline && <span className="player-time">{formatClock(currentTime)} / {formatClock(duration)}</span>}
            {(fullscreen || (playable && (hostFullscreen || document.fullscreenEnabled))) && (
              <button type="button" aria-label={fullscreenLabel} title={fullscreenLabel} onClick={toggleFullscreen}>
                <Icon icon={fullscreen ? minimize : maximize} />
              </button>
            )}
          </div>
        )}
      </div>
      {hasTimeline && preview?.thumbnails && (
        <div className={trim ? 'trim-track' : undefined}>
          <Timeline
            thumbnails={preview.thumbnails}
            aspect={aspect}
            duration={duration}
            currentTime={currentTime}
            playing={playing}
            onSeek={time => seek(Math.max(start, Math.min(trim ? (trim.end - 1) / fps : duration, time)))}
            onScrubStart={scrubStart}
            onScrubEnd={scrubEnd}
            onTogglePlay={playable ? togglePlay : undefined}
          />
          {trim && <>
            <div className="trim-mask">
              <div className="trim-window" style={{ left: `${100 * trim.start / job.totalFrames}%`, right: `${100 * (1 - trim.end / job.totalFrames)}%` }} />
            </div>
            <strong className="trim-duration small" style={{ left: `clamp(20px, ${50 * (trim.start + trim.end) / job.totalFrames}%, calc(100% - 20px))` }}>
              {Number((end - start).toFixed(3))}s
            </strong>
            {(['start', 'end'] as const).map(edge => (
              <input key={edge} className={`trim-handle ${edge}`} type="range" aria-label={`Trim ${edge}`}
                aria-valuetext={`${(trim[edge] / fps).toFixed(3)} seconds`} min={0} max={job.totalFrames} value={trim[edge]} disabled={exporting}
                onChange={event => {
                  if (playing) togglePlay();
                  const value = event.target.valueAsNumber;
                  const frame = edge === 'start' ? Math.min(value, trim.end - 1) : Math.max(value, trim.start + 1);
                  setCopyState(undefined);
                  setNote(undefined);
                  setTrim({ start: trim.start, end: trim.end, [edge]: frame });
                  // Seek inside the retained frame, away from rounded container timestamps.
                  seek((edge === 'start' ? frame + 0.5 : frame - 0.5) / fps);
                }} />
            ))}
          </>}
        </div>
      )}
      {trim && <div className="trim-times small"><span>{start.toFixed(3)}s</span><span>{end.toFixed(3)}s</span></div>}
      <div className="title">
        <h2 title={job.output}>{name}</h2>
        <button className="icon" title={copyLabel} aria-label={copyLabel} disabled={exportDisabled} onClick={() => exportVideo(copyFile)}>
          <Icon icon={copyState === 'copied' ? check : copy} />
        </button>
        <span className="popup-anchor" ref={showShare ? anchorRef : null}>
          <button ref={shareRef} className={`icon${showShare ? ' on' : ''}`} title={showShare ? undefined : shareLabel}
            aria-label={shareLabel} disabled={exportDisabled} aria-haspopup="menu" aria-expanded={showShare}
            onClick={() => setPopup(showShare ? undefined : 'share')}
            onKeyDown={event => {
              if (event.key !== 'ArrowDown') return;
              event.preventDefault();
              setPopup('share');
            }}>
            <Icon icon={share} />
          </button>
          {showShare && (
            <div ref={tipRef} className="tooltip share" style={{ '--shift': `${tipShift}px` } as CSSProperties}>
              <div role="menu" aria-label={shareLabel} onKeyDown={navigateShare}>
                {destinations.map(({ label, icon, url }, index) => (
                  <button key={url} role="menuitem" tabIndex={-1} autoFocus={index === 0} onClick={() => {
                    setPopup(undefined);
                    exportVideo(target => openDestination(target, url));
                  }}>
                    <Icon icon={icon} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </span>
        <button className="icon" title="Show in folder" aria-label="Show in folder" onClick={() => void reveal(job)}><Icon icon={folderOpen} /></button>
        <span className="popup-anchor" ref={showInfo ? anchorRef : null}>
          <button
            className={`icon${showInfo ? ' on' : ''}`}
            title={showInfo ? undefined : 'Video details'}
            aria-label="Video details"
            aria-expanded={showInfo}
            onClick={() => setPopup(showInfo ? undefined : 'info')}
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
      {!fullscreen && copyState === 'path' && <p role="status" className="muted small">Couldn’t copy the file. Copied its path instead.</p>}
      {!fullscreen && copyState === 'manual' && (
        <label className="manual-copy small">Couldn’t copy the file. Select and copy its path:
          <input readOnly value={(trim?.clip ?? job).output} onFocus={event => event.target.select()} />
        </label>
      )}
      {job.warnings.map(warning => <p key={warning} className="warning small">{warning}</p>)}
      {exporting && trim && !trim.clip ? <p role="status" className="muted small">Preparing clip…</p>
        : note && <p role="status" className="muted small export-note">{note}</p>}
      <div className="actions end">
        {trim ? <>
          <button disabled={exporting} onClick={closeTrim}>Cancel</button>
          <button className="primary" disabled={exportDisabled} onClick={() => exportVideo(clip => {
            closeTrim();
            setNote(`Clip saved to ${clip.output}`);
          })}>Save</button>
        </> : <>
          {hasTimeline && job.totalFrames > 1 && <button disabled={exporting} onClick={() => {
            if (playing) togglePlay();
            setCopyState(undefined);
            setNote(undefined);
            const time = videoRef.current?.currentTime ?? currentTime;
            const startFrame = Math.min(Math.round(time * fps), job.totalFrames - 1);
            setTrim({ start: startFrame, end: job.totalFrames });
            seek(startFrame / fps);
          }}><Icon icon={scissors} />Trim</button>}
          {onEdit && <button onClick={onEdit}><Icon icon={rotateCcw} />Re-render</button>}
        </>}
      </div>
    </main>
  );
}

/** A scrubbable filmstrip of evenly spaced frames under the player. */
function Timeline({ thumbnails, aspect, duration, currentTime, playing, onSeek, onScrubStart, onScrubEnd, onTogglePlay }: {
  thumbnails: string[];
  aspect: number;
  duration: number;
  currentTime: number;
  playing: boolean;
  onSeek: (time: number) => void;
  onScrubStart: () => void;
  onScrubEnd: () => void;
  onTogglePlay?: () => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragPointer, setDragPointer] = useState<number>();
  const dragging = dragPointer !== undefined;
  const [hoverRatio, setHoverRatio] = useState<number>();
  const [trackWidth, setTrackWidth] = useState(0);

  // Adapt the visible frame count to the track width so thumbnails keep natural proportions on narrow cards.
  useLayoutEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const measure = () => setTrackWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const ratioAt = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragging || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragPointer(event.pointerId);
    onScrubStart();
    onSeek(ratioAt(event.clientX) * duration);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragging || event.pointerType !== 'mouse') return;
    const ratio = ratioAt(event.clientX);
    if (!playing && event.ctrlKey) onSeek(ratio * duration);
    setHoverRatio(ratio);
  };

  // Embedded views can lose pointer capture as the knob moves outside the track.
  const moveDrag = useEffectEvent((x: number) => onSeek(ratioAt(x) * duration));
  const finishDrag = useEffectEvent(() => {
    setDragPointer(undefined);
    setHoverRatio(undefined);
    onScrubEnd();
  });
  useEffect(() => {
    if (dragPointer === undefined) return;
    const move = (e: PointerEvent) => { if (e.pointerId === dragPointer) moveDrag(e.clientX); };
    const end = (e: PointerEvent) => { if (e.pointerId === dragPointer) finishDrag(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', finishDrag);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', finishDrag);
    };
  }, [dragPointer]);

  // Clear hover if the pointer leaves the iframe or misses pointerleave after pointer capture ends.
  useEffect(() => {
    if (hoverRatio === undefined || dragging) return;
    const clear = (event: PointerEvent) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect || event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
        setHoverRatio(undefined);
      }
    };
    document.addEventListener('pointermove', clear);
    return () => document.removeEventListener('pointermove', clear);
  }, [hoverRatio !== undefined, dragging]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = Math.max(0.25, duration / 20);
    if (event.key === 'ArrowLeft') { event.preventDefault(); onSeek(currentTime - step); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); onSeek(currentTime + step); }
    else if (event.key === 'Home') { event.preventDefault(); onSeek(0); }
    else if (event.key === 'End') { event.preventDefault(); onSeek(duration); }
    else if (event.key === ' ' && onTogglePlay) { event.preventDefault(); onTogglePlay(); }
  };

  const slotWidth = Math.max(36, Math.min(72, Math.round(44 * aspect * 0.85)));
  const visibleCount = trackWidth > 0
    ? Math.max(2, Math.min(thumbnails.length, Math.round(trackWidth / slotWidth)))
    : thumbnails.length;
  const visibleThumbs = visibleCount >= thumbnails.length
    ? thumbnails
    : Array.from({ length: visibleCount }, (_, i) =>
        thumbnails[Math.round((i * (thumbnails.length - 1)) / (visibleCount - 1))]);

  const progress = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
  const badgeRatio = dragging ? progress : hoverRatio;

  return (
    <div
      ref={trackRef}
      className={`timeline${dragging ? ' dragging' : ''}`}
      role="slider"
      tabIndex={0}
      aria-label="Video timeline"
      aria-valuemin={0}
      aria-valuemax={Number(duration.toFixed(1))}
      aria-valuenow={Number(currentTime.toFixed(1))}
      aria-valuetext={`${formatTimestamp(currentTime)} of ${formatTimestamp(duration)}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerLeave={() => setHoverRatio(undefined)}
      onMouseLeave={() => setHoverRatio(undefined)}
      onKeyDown={onKeyDown}
    >
      <div className="timeline-frames">
        {visibleThumbs.map((src, index) => <img key={index} src={src} alt="" draggable={false} />)}
        <div className="timeline-unplayed" style={{ left: `${progress * 100}%` }} />
      </div>
      {hoverRatio !== undefined && !dragging && (
        <div className="timeline-hover" style={{ left: `${hoverRatio * 100}%` }} />
      )}
      <div className="timeline-playhead" style={{ left: `${progress * 100}%` }} />
      {badgeRatio !== undefined && (
        <span className="timeline-badge small" style={{ left: `clamp(24px, ${badgeRatio * 100}%, calc(100% - 24px))` }}>
          {formatTimestamp(badgeRatio * duration)}
        </span>
      )}
    </div>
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
  const [workers, setWorkers] = useState(initial.workers ?? 1);
  const [format, setFormat] = useState(initial.format ?? (initial.filename?.toLowerCase().endsWith('.mp4') ? 'mp4' : 'webm'));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // The server reuses the earlier render's page and folder, and gives the video a new dated name.
    onSubmit({
      ...(resolution === 'custom' ? { width, height } : { resolution: resolution as ResolutionName }),
      duration, fps, workers, format,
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
        Capture workers
        <input type="number" min={1} step={1} required value={workers} onChange={e => setWorkers(Number(e.target.value))} />
        <span className="muted small">Each worker launches a separate Chrome instance. Use 1 for random or live content.</span>
      </label>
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
    `Length: ${Number((args.duration ?? 10).toFixed(3))}s at ${args.fps ?? 60} fps`,
    ...(job.trim ? ['Trimmed clip'] : [`Capture workers: ${args.workers ?? 1}`]),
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

function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function formatTimestamp(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs.toFixed(1)}`;
}

createRoot(document.getElementById('root')!).render(<StrictMode><RenderView /></StrictMode>);
