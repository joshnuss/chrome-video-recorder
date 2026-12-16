import type { Page } from 'playwright';

interface Frame {
  frame: number;
  fps: number;
  time: number;
}

declare global {
  interface Window {
    chromeVideoRecorder: {
      ready?: Promise<unknown>;
      renderFrame?: (frame: Frame) => void | Promise<void>;
      advance: (frame: Frame) => Promise<number>;
    };
  }
}

export async function installTimeline(page: Page): Promise<void> {
  // Freeze the document before its first paint, including animations that would
  // otherwise finish during load. Individual animations retain their play state.
  const session = await page.context().newCDPSession(page);
  await session.send('Animation.enable');
  await session.send('Animation.setPlaybackRate', { playbackRate: 0 });
  await page.addInitScript(installClock);
}

// Playwright serializes this function into Chrome. Keep it self-contained.
function installClock(): void {
  if (window !== window.top) return;
  const scope: Window = window;
  let now = 0;
  const epoch = Math.floor(performance.timeOrigin);
  const NativeDate = Date;
  const dateNow = () => epoch + Math.floor(now);
  window.Date = new Proxy(NativeDate, {
    apply: () => new NativeDate(dateNow()).toString(),
    construct: (target, args, ctor) => Reflect.construct(target, args.length ? args : [dateNow()], ctor),
  });
  Date.prototype.constructor = Date;
  Date.now = dateNow;
  performance.now = () => now;
  Object.defineProperty(document.timeline, 'currentTime', { configurable: true, get: () => now });

  let nextId = 1;
  const frames = new Map<number, FrameRequestCallback>();
  scope.requestAnimationFrame = callback => {
    const id = nextId++;
    frames.set(id, callback);
    return id;
  };
  scope.cancelAnimationFrame = id => { frames.delete(Number(id)); };

  interface Timer {
    id: number;
    due: number;
    delay: number;
    repeat: boolean;
    nesting: number;
    callback: () => void;
  }
  let nesting = 0;
  const timers = new Map<number, Timer>();
  function schedule(repeat: boolean, handler: TimerHandler, delay = 0, ...args: unknown[]): number {
    const id = nextId++;
    // Like the browser, clamp chains of nested timeouts to prevent starvation.
    const ms = Math.max(nesting >= 5 ? 4 : repeat ? 1 : 0, delay | 0);
    const callback = typeof handler === 'function'
      ? () => handler.apply(window, args)
      : () => window.eval(handler);
    timers.set(id, { id, due: now + ms, delay: ms, repeat, nesting: nesting + 1, callback });
    return id;
  }
  scope.setTimeout = schedule.bind(null, false);
  scope.setInterval = schedule.bind(null, true);
  scope.clearTimeout = scope.clearInterval = id => { timers.delete(Number(id)); };

  // Yield between tasks so promise continuations (including nested ones) run
  // before the next callback, without waiting for a wall-clock timeout.
  const channel = new MessageChannel();
  function checkpoint(): Promise<void> {
    return new Promise(resolve => {
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(null);
    });
  }

  // Sample before each time change, including changes between output frames.
  // Thus a transition started by a 25ms timer is already 75ms old at 100ms.
  // Keep the unrounded position across seeks to avoid Chrome's time rounding.
  const positions = new WeakMap<Animation, { exact: number; sampled: number }>();
  const seen = new WeakSet<Animation>();
  let count = 0;
  function seek(time: number): void {
    for (const animation of document.getAnimations()) {
      if (animation.timeline !== document.timeline) continue;
      if (!seen.has(animation)) {
        seen.add(animation);
        count++;
      }
      const current = animation.currentTime;
      if (animation.playState !== 'running' || typeof current !== 'number' || time === now) continue;
      const previous = positions.get(animation);
      const start = previous?.sampled === current ? previous.exact : current;
      const exact = start + (time - now) * animation.playbackRate;
      animation.currentTime = exact;
      positions.set(animation, { exact, sampled: animation.currentTime });
    }
    now = time;
  }

  async function runTimers(until: number): Promise<void> {
    let calls = 0;
    while (true) {
      let next: Timer | undefined;
      for (const timer of timers.values()) {
        if (timer.due <= until && (!next || timer.due < next.due)) next = timer;
      }
      if (!next) return;
      if (++calls > 10000) throw new Error('Too many timer callbacks in one frame. Check for a zero-delay loop.');
      seek(next.due);
      if (next.repeat) next.due += next.delay;
      else timers.delete(next.id);
      nesting = next.nesting;
      next.callback();
      await checkpoint();
      nesting = 0;
    }
  }

  window.chromeVideoRecorder = {
    async advance(sample) {
      await runTimers(sample.time);
      seek(sample.time);
      // New callbacks wait for the next frame. Earlier callbacks may cancel later ones.
      for (const id of [...frames.keys()]) {
        const callback = frames.get(id);
        if (!callback) continue;
        frames.delete(id);
        callback.call(window, now);
        await checkpoint();
      }
      await this.renderFrame?.(sample);
      seek(sample.time);
      document.documentElement.getBoundingClientRect();
      return count;
    },
  };
}
