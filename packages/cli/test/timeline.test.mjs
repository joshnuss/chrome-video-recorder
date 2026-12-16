import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { parseOptions } from '../dist/options.js';
import { render } from '../dist/render.js';
import { installTimeline } from '../dist/timeline.js';

async function openScene(t, html) {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await installTimeline(page);
  await page.goto('data:text/html,' + encodeURIComponent(html));
  return {
    page,
    tick: (frame, fps = 10) => page.evaluate(
      sample => window.chromeVideoRecorder.advance(sample), { frame, fps, time: frame * 1000 / fps },
    ),
  };
}

test('scripts see virtual time from startup and frames run once at fractional timestamps', async t => {
  const { page, tick } = await openScene(t, `<script>
    window.log = [];
    const start = Date.now();
    const bad = () => log.push('cancelled');
    function draw(t) {
      log.push([t, performance.now(), document.timeline.currentTime, Date.now() - start, new Date().getTime() - start]);
      cancelAnimationFrame(cancelled);
      requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
    const cancelled = requestAnimationFrame(bad);
    clearTimeout(setTimeout(bad, 0));
    clearInterval(setInterval(bad, 1));
  </script>`);
  await page.waitForTimeout(50);
  assert.deepEqual(await page.evaluate(() => [log.length, performance.now(), Date.parse('1970-01-01'), +new Date(42)]), [0, 0, 0, 42]);
  for (let frame = 0; frame < 4; frame++) await tick(frame, 120);
  assert.deepEqual(await page.evaluate(() => log), [0, 1, 2, 3].map(frame => {
    const time = frame * 1000 / 120;
    return [time, time, time, Math.floor(time), Math.floor(time)];
  }));
});

test('timers run at their deadlines, drain microtasks and support cancellation and nesting', async t => {
  const { page, tick } = await openScene(t, `<script>
    window.log = [];
    const add = name => log.push([name, performance.now()]);
    const id = setInterval(() => {
      add('interval');
      if (performance.now() === 60) clearInterval(id);
    }, 20);
    setTimeout(label => {
      add(label);
      Promise.resolve().then(() => Promise.resolve().then(() => add('promise')));
      setTimeout(add, 5, 'nested');
      requestAnimationFrame(() => add('frame'));
    }, 25, 'first');
    setTimeout(add, 25, 'second');
    window.calls = 0;
    setTimeout(function loop() { calls++; setTimeout(loop, 0); }, 0);
  </script>`);
  await tick(0);
  await tick(1);
  assert.deepEqual(await page.evaluate(() => log), [
    ['interval', 20], ['first', 25], ['promise', 25], ['second', 25], ['nested', 30],
    ['interval', 40], ['interval', 60], ['frame', 100],
  ]);
  assert.ok(await page.evaluate(() => calls > 5 && calls < 100));
});

test('CSS, transitions and Web Animations use their own virtual start times and playback states', async t => {
  const { page, tick } = await openScene(t, `
    <style>
      @keyframes grow {from {width: 0px} to {width: 1000px}}
      .grow {animation: grow 1s linear forwards}
      p {width:0; transition:width 1s linear}
    </style>
    <div class="grow"></div><section></section><p></p><main></main>
    <script>
      setTimeout(() => {
        document.querySelector('section').className = 'grow';
        document.querySelector('p').style.width = '1000px';
        window.anim = document.querySelector('main').animate([{width:'0px'}, {width:'1000px'}], 1000);
        anim.playbackRate = 2;
      }, 25);
      setTimeout(() => anim.pause(), 150);
      setTimeout(() => { anim.currentTime = 10; anim.play(); }, 250);
      setTimeout(() => anim.cancel(), 350);
    </script>`);
  const widths = () => page.evaluate(() => [...document.querySelectorAll('div,section,p,main')].map(el => el.offsetWidth));
  assert.equal(await tick(0), 1);
  assert.equal(await tick(1), 4);
  assert.deepEqual(await widths(), [100, 75, 75, 150]);
  await page.waitForTimeout(80);
  assert.deepEqual(await widths(), [100, 75, 75, 150]);
  await tick(2);
  assert.deepEqual(await widths(), [200, 175, 175, 250]);
  await tick(3);
  assert.deepEqual(await widths(), [300, 275, 275, 110]);
  assert.equal(await tick(4), 4);
  assert.equal(await page.evaluate(() => anim.playState), 'idle');
});

test('render waits for async hooks and records canvas pixels in sync with CSS at 120 fps', async t => {
  const root = await mkdtemp(join(tmpdir(), 'timeline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const html = join(root, 'scene.html');
  await writeFile(html, `
    <style>
      body {margin:0; background:black}
      div {height:10px; background:white; animation:move 1s linear}
      @keyframes move {from {width:0} to {width:1200px}}
    </style>
    <div></div><canvas width="128" height="20"></canvas>
    <script>
      const ctx = document.querySelector('canvas').getContext('2d');
      ctx.fillStyle = 'white';
      const task = () => new Promise(resolve => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(null);
      });
      let ready = false;
      chromeVideoRecorder.ready = task().then(() => { ready = true; });
      let callbacks = 0;
      function draw(t) {
        callbacks++;
        ctx.fillRect(0, 0, Math.round(t * 1.2), 10);
        requestAnimationFrame(draw);
      }
      requestAnimationFrame(draw);
      let nextFrame = 0;
      chromeVideoRecorder.renderFrame = async ({ frame, fps, time }) => {
        if (!ready || fps !== 120 || time !== performance.now() || frame !== nextFrame++ || callbacks !== frame + 1) {
          throw Error('bad frame');
        }
        await task();
        ctx.fillRect(0, 10, frame * 10, 10);
      };
    </script>`);
  const { options } = parseOptions([html, '-o', join(root, 'test.webm'), '--width', '128', '--height', '30',
    '--duration', '0.1', '--fps', '120']);
  const video = await render(options, () => {});
  const pixels = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', video, '-f', 'rawvideo', '-pix_fmt', 'gray', '-']);
  assert.equal(pixels.length, 12 * 30 * 128);
  for (let frame = 0; frame < 12; frame++) {
    for (const y of [5, 15, 25]) {
      const start = (frame * 30 + y) * 128;
      assert.equal(pixels.subarray(start, start + 128).filter(v => v > 128).length, frame * 10, `frame ${frame}, y=${y}`);
    }
  }
  assert.equal(JSON.parse(await readFile(join(root, 'test.json'), 'utf8')).animations, 1);

  // An uneven split still needs every callback on each page, including frames it skips capturing.
  const parallel = await render({ ...options, workers: 5, file: join(root, 'parallel.webm') }, () => {});
  const parallelPixels = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', parallel, '-f', 'rawvideo', '-pix_fmt', 'gray', '-']);
  assert.deepEqual(parallelPixels, pixels);
  const report = JSON.parse(await readFile(join(root, 'parallel.json'), 'utf8'));
  assert.equal(report.workers, 5);
  assert.equal(report.animations, 1);
});

test('a WebGL 2 scene reaches the screenshot at the requested frame time', async t => {
  const { page, tick } = await openScene(t, `
    <body style="margin:0"><canvas width="32" height="32"></canvas>
    <script>
      window.gl = document.querySelector('canvas').getContext('webgl2');
      if (gl) requestAnimationFrame(function draw(t) {
        const brightness = t / 1000;
        gl.clearColor(brightness, brightness, brightness, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        requestAnimationFrame(draw);
      });
    </script>`);
  if (!await page.evaluate(() => !!gl)) return t.skip('WebGL 2 unavailable in Chrome');
  for (let frame = 0; frame < 3; frame++) {
    await tick(frame, 4);
    const png = await page.screenshot({ clip: { x: 0, y: 0, width: 32, height: 32 } });
    const pixels = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', '-', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { input: png });
    assert.equal(pixels.length, 32 * 32 * 3);
    assert.ok(pixels.every(v => Math.abs(v - frame * 255 / 4) <= 1), `frame ${frame}`);
  }
});

test('a rejected hook fails capture with the author error and cleans up the frames', async t => {
  const root = await mkdtemp(join(tmpdir(), 'hook-error-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const html = join(root, 'error.html');
  await writeFile(html, `<script>
    chromeVideoRecorder.renderFrame = async ({ frame }) => {
      if (frame === 1) throw new Error('scene failed to draw');
    };
  </script>`);
  const { options } = parseOptions([html, '-o', join(root, 'out'), '--fps', '2', '-d', '1', '--workers', '3']);
  await assert.rejects(render(options, () => {}), /scene failed to draw/);
  assert.deepEqual(await readdir(options.output), []);
});
