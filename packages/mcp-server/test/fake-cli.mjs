// Emits the CLI's --json-progress events for a 3-frame render, then prints the video path.
const out = (e) => console.error(JSON.stringify(e));
const delay = (ms) => new Promise(r => setTimeout(r, ms));
const args = process.argv.slice(2);
if (args[0] === 'http://audio.example') {
  const track = args.includes('--audio') ? args[args.indexOf('--audio') + 1] : 'silent';
  out({ type: 'completed', output: `/videos/${track}.webm` });
  process.exit(0);
}
if (args[0] === 'http://workers.example') {
  out({ type: 'completed', output: '/videos/workers-' + args[args.indexOf('--workers') + 1] + '.webm' });
  process.exit(0);
}
if (args[0].includes('fail')) { out({ type: 'error', message: 'chrome-video-recorder: Google Chrome is required.' }); process.exit(1); }
process.on('SIGTERM', () => process.exit(143));
if (args[0].includes('hang')) { out({ type: 'progress', phase: 'starting', framesRendered: 0, totalFrames: 3, message: 's' }); setInterval(() => {}, 1000); await new Promise(() => {}); }
await delay(50);
out({ type: 'progress', phase: 'starting', framesRendered: 0, totalFrames: 3, message: 's' });
for (const n of [1, 2, 3]) { await delay(args[0].includes('slow') ? 400 : 30); out({ type: 'progress', phase: 'rendering', framesRendered: n, totalFrames: 3, message: 'r' }); }
out({ type: 'progress', phase: 'encoding', framesRendered: 3, totalFrames: 3, message: 'e' });
await delay(30);
const output = process.env.TEST_VIDEO ?? '/videos/out.webm';
out({ type: 'completed', output, message: 'done' });
console.log(output);
