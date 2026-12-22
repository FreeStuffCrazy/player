import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { StandardPlayer, prefersNativeHls } from '../public/engine/standard-player.js';

test('built-in HLS is used on Safari, but Chromium uses hls.js', () => {
  const hls = { canPlayType: () => 'maybe' };
  const ua = userAgent => ({ navigator: { userAgent } });
  assert.equal(prefersNativeHls(hls, ua('Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/18.7 Mobile/15E148 Safari/604.1')), true);
  assert.equal(prefersNativeHls(hls, ua('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/19.0 Safari/605.1.15')), true);
  const originalMS = globalThis.MediaSource;
  globalThis.MediaSource = class {};
  try {
    assert.equal(prefersNativeHls(hls, ua('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/156.0.0.0 Safari/537.36')), false);
    assert.equal(prefersNativeHls(hls, ua('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/148.0.0.0 Safari/537.36')), false, 'Tesla');
    assert.equal(prefersNativeHls(hls, { navigator: { userAgent: '', userAgentData: { brands: [{ brand: 'Chromium' }] } } }), false);
  } finally { globalThis.MediaSource = originalMS; }
  assert.equal(prefersNativeHls({ canPlayType: () => '' }, ua('Safari')), false, 'no built-in HLS at all');
});

class Video extends EventTarget {
  currentTime = 0;
  duration = 20;
  paused = true;
  canPlayType() { return ''; }
  removeAttribute() {}
  load() {}
  pause() { this.paused = true; }
  async play() { this.paused = false; this.dispatchEvent(new Event('playing')); }
}

test('native HLS loading, seeking, autoplay prompt, and disposal', async () => {
  const video = new Video();
  video.canPlayType = () => 'probably';
  Object.defineProperty(video, 'src', { set() { queueMicrotask(() => video.dispatchEvent(new Event('loadedmetadata'))); } });
  let lastDetail;
  const player = new StandardPlayer({ video, onStateChange: (_state, detail) => { lastDetail = detail; } });
  try {
    await player.load('/api/start');
    assert.equal(player.state, 'paused');
    await player.seek(12); assert.equal(player.clock.currentTime, 12);
    await player.play(); assert.equal(player.state, 'playing');
    video.play = async () => { throw new DOMException('Tap to play', 'NotAllowedError'); };
    await player.play(); assert.equal(lastDetail.audioResumeBlocked, true);
  } finally { player.destroy(); }
  assert.equal(player.liveAbort.signal.aborted, true);
});

function nativeVideo() {
  const video = new Video();
  video.canPlayType = () => 'probably';
  video.src = '';
  Object.defineProperty(video, 'src', { set() { queueMicrotask(() => video.dispatchEvent(new Event('loadedmetadata'))); }, get() { return ''; } });
  return video;
}

test('a stream started part-way counts from there, and the clock the page sees is the video\'s', async () => {
  const video = nativeVideo();
  video.duration = 20; // a stream asked to start at 20 s of a 40 s video is 20 s long
  const player = new StandardPlayer({ video });
  try {
    await player.load('/api/start?offset=20', { startOffset: 20, fullDuration: 40, urlForOffset: n => `/api/start?offset=${n}` });
    video.currentTime = 5;
    assert.equal(player.clock.currentTime, 25);
    assert.equal(player.duration, 40);
    // A stream that keeps the original clock (as long as the video) needs no base.
    video.duration = 40;
    await player.load('/api/start?offset=20', { startOffset: 20, fullDuration: 40, urlForOffset: n => `/api/start?offset=${n}` });
    assert.equal(player.base, 0);
  } finally { player.destroy(); }
});

test('a long jump starts the stream again there, a short one or one already loaded does not, and one failure does not stop the rest', async () => {
  const video = nativeVideo();
  video.duration = 100;
  video.readyState = 4;
  video.buffered = { length: 1, start: () => 0, end: () => 80 };
  const player = new StandardPlayer({ video });
  const loads = [];
  try {
    await player.load('/api/start', { urlForOffset: n => `/api/start?offset=${n}`, startOffset: 0, fullDuration: 100 });
    const real = player.load.bind(player);
    player.load = async (url, options) => { loads.push(url); if (loads.length === 1) throw new Error('start failed'); return real(url, options); };
    video.currentTime = 10;
    await player.seek(15); // near
    await player.seek(60); // far, but loaded
    assert.deepEqual(loads, []);
    video.buffered = { length: 1, start: () => 0, end: () => 20 };
    await assert.rejects(player.seek(90), /start failed/); // far and not loaded: the stream starts again there
    await player.seek(95); // the failure above does not stop this one
    assert.deepEqual(loads, ['/api/start?offset=90', '/api/start?offset=95']);
  } finally { player.destroy(); }
});

test('a pause while a long jump is starting the stream again is kept', async () => {
  const video = nativeVideo();
  video.duration = 100;
  video.readyState = 4;
  video.buffered = { length: 1, start: () => 0, end: () => 10 };
  video.paused = false;
  const player = new StandardPlayer({ video });
  try {
    await player.load('/api/start', { urlForOffset: n => `/api/start?offset=${n}`, startOffset: 0, fullDuration: 100 });
    video.paused = false;
    const real = player.load.bind(player);
    let loads = 0;
    player.load = async (url, options) => { if (++loads === 1) player.pause(); return real(url, options); }; // the viewer pauses as the first new stream loads
    let played = 0;
    const play = player.play.bind(player);
    player.play = async () => { played += 1; return play(); };
    await player.seek(90);
    assert.equal(played, 0, 'it was paused meanwhile, so it stays paused');
    video.paused = false;
    await player.seek(40); // a restart nobody pauses carries on
    assert.equal(played, 1);
  } finally { player.destroy(); }
});

test('a position the browser ignored because the video was not ready is set again when it is', async () => {
  const video = nativeVideo();
  video.duration = 100;
  video.readyState = 0;
  let ready = false;
  let at = 0;
  Object.defineProperty(video, 'currentTime', { get: () => at, set: value => { if (ready) at = value; } });
  const player = new StandardPlayer({ video });
  try {
    await player.seek(30); // Safari ignores this one
    assert.equal(video.currentTime, 0);
    ready = true;
    video.readyState = 1;
    video.dispatchEvent(new Event('loadedmetadata'));
    assert.equal(video.currentTime, 30);
  } finally { player.destroy(); }
});

test('a seek on a video that is not playing does not wait for the browser to say it has finished', async () => {
  const video = nativeVideo();
  video.duration = 100;
  video.readyState = 1;
  const player = new StandardPlayer({ video });
  try {
    const began = Date.now();
    await player.seek(50); // paused: no "seeked" is awaited (it would be 5 s)
    assert.ok(Date.now() - began < 500);
  } finally { player.destroy(); }
});

test('fragmented MP4 uses actual codec configuration and cancels the stream on disposal', async t => {
  const result = spawnSync('ffmpeg', [
    '-v','error','-f','lavfi','-i','testsrc2=size=160x90:rate=10',
    '-f','lavfi','-i','sine=frequency=440:sample_rate=48000',
    '-t','1','-c:v','libx264','-preset','ultrafast','-g','5','-c:a','aac',
    '-movflags','+frag_keyframe+delay_moov+default_base_moof','-f','mp4','pipe:1',
  ]);
  if (result.error?.code === 'ENOENT') { t.skip('FFmpeg is not installed'); return; }
  assert.equal(result.status, 0, result.stderr.toString());
  const video = new Video();
  let mime, appended = 0, cancelled = false;
  class Buffer extends EventTarget {
    buffered = { length: 0, start: () => 0, end: () => 1 };
    appendBuffer(bytes) {
      appended += bytes.length;
      this.buffered.length = 1;
      queueMicrotask(() => { this.dispatchEvent(new Event('updateend')); video.dispatchEvent(new Event('loadedmetadata')); });
    }
  }
  class Source extends EventTarget {
    static isTypeSupported(value) { return value.includes('avc1') && value.includes('mp4a.40.2'); }
    addSourceBuffer(value) { mime = value; return new Buffer(); }
  }
  const originalMS = globalThis.MediaSource;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  globalThis.MediaSource = Source;
  URL.createObjectURL = source => { queueMicrotask(() => source.dispatchEvent(new Event('sourceopen'))); return 'blob:test'; };
  URL.revokeObjectURL = () => {};
  const player = new StandardPlayer({ video });
  try {
    const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(result.stdout)); }, cancel() { cancelled = true; } });
    await player.loadLiveMpegTs('/test', { response: new Response(stream) });
    assert.match(mime, /avc1\./); assert.match(mime, /mp4a\.40\.2/);
    assert.equal(appended, result.stdout.length);
    assert.equal(player.duration, Infinity);
    player.destroy();
    await Promise.resolve();
    assert.equal(cancelled, true);
  } finally {
    player.destroy(); globalThis.MediaSource = originalMS;
    URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke;
  }
});


test('VOD loading falls back once on direct failure and propagates proxy failures', async () => {
  const html = readFileSync(new URL('../public/canvas2.html', import.meta.url), 'utf8');
  const start = html.indexOf('        // Say so rather than leave the spinner running');
  const end = html.indexOf('        seekBar.max', start);
  assert.ok(start > 0 && end > start);
  const source = `(async () => { ${html.slice(start, end)} })()`;
  for (const mode of ['success', 'direct-fails', 'both-fail', 'forced-proxy']) {
    const urls = [];
    const banners = [];
    let hidden = 0;
    const context = {
      startUrl: '/api/start?key=123', offsetStart: null, startingAt: extra => () => '/api/start?key=123' + extra, offsetOptions: () => ({}), readAheadSeconds: 60, readAheadMaxBytes: undefined, readAheadParallelism: undefined, startTime: 0, directAttempt: mode !== 'forced-proxy', vodLoading: true,
      // As if the media server was slow to answer and "Waking the media server…" is up.
      waitingForServer: mode === 'forced-proxy', hideBanner: () => { hidden += 1; },
      showBanner: (text, options = {}) => banners.push({ text, ...options }), rejectBlockedPlayback: async () => false,
      selection: { mode: 'standard' }, document: { getElementById: () => ({}) },
      player: { async load(url) {
        urls.push(url);
        if (mode === 'both-fail' || (mode === 'direct-fails' && urls.length === 1)) throw new Error('unreachable');
      } },
    };
    const result = vm.runInNewContext(source, context);
    if (mode === 'both-fail') {
      await assert.rejects(result, /unreachable/);
      // Not left on the spinner: the failure is shown, with a way to try again.
      assert.match(banners.at(-1).text, /could not start/);
      assert.equal(typeof banners.at(-1).onClick, 'function');
    } else {
      await result;
      assert.equal(context.vodLoading, false);
      assert.equal(hidden, mode === 'forced-proxy' ? 1 : 0, 'the waiting banner goes once the stream has started');
      if (mode === 'direct-fails') assert.equal(context.waitingForServer, false, 'the fallback to the relay starts with no waiting banner up, so it can show its own');
    }
    assert.deepEqual(urls, mode === 'forced-proxy' ? ['/api/start?key=123']
      : mode === 'success' ? ['/api/start?key=123&direct=1']
      : ['/api/start?key=123&direct=1', '/api/start?key=123']);
  }
});

test('Canvas playback never checks or attempts direct Plex delivery', async () => {
  const html = readFileSync(new URL('../public/canvas2.html', import.meta.url), 'utf8');
  const start = html.indexOf("      directAttempt = selection.mode === 'standard'");
  const end = html.indexOf('      const dialog =', start);
  assert.ok(start > 0 && end > start);
  let fetches = 0;
  const context = {
    selection: { mode: 'canvas', error: '' }, isLive: false,
    urlParams: new URLSearchParams(), directAttempt: false,
    directCapablePromise: Promise.resolve(false),
    fetch() { fetches++; throw new Error('Canvas must not check direct capability'); },
  };
  vm.runInNewContext(html.slice(start, end), context);
  assert.equal(context.directAttempt, false);
  assert.equal(await context.directCapablePromise, false);
  assert.equal(fetches, 0);
});

test('the waiting banner goes up once, however often the player waits', () => {
  const html = readFileSync(new URL('../public/canvas2.html', import.meta.url), 'utf8');
  assert.match(html, /onMediaWait: \(\) => \{\s+if \(!vodLoading \|\| isLive\) return;\s+\/\/[^\n]*\n\s+if \(waitingForServer\) return;\s+waitingForServer = true;\s+log\('waiting for the media server…'\);\s+showBanner\('Waking the media server…', \{ persist: true \}\);/);
});
