import { Input, BufferSource, ALL_FORMATS } from '../vendor/mediabunny.mjs';
import { mp4InitEnd, joinBytes } from './mp4-init.js';
import { HLS_LOAD_POLICIES } from './media-retry.js';

// The video element and hls.js load the start address themselves, not through fetch, so the page's
// screen goes in the address; the server keeps this screen's stream apart from the other screen's.
export function withScreen(url, env = globalThis) {
  const id = env.playerScreenId;
  if (!id) return url;
  try {
    const target = new URL(url, env.location?.origin || 'http://localhost');
    if (env.location?.origin && target.origin !== env.location.origin) return url;
    target.searchParams.set('screen', id);
    return /^[a-z][a-z0-9+.-]*:/i.test(String(url)) ? target.href : target.pathname + target.search;
  } catch { return url; }
}
const MediaSourceClass = () => globalThis.MediaSource || globalThis.ManagedMediaSource;

function eventPromise(target, event, signal, timeoutMs = 20000, operation) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      target.removeEventListener(event, done);
      target.removeEventListener('error', failed);
      signal?.removeEventListener('abort', aborted);
    };
    const done = () => { cleanup(); resolve(); };
    const failed = () => { cleanup(); reject(new Error('Browser could not play this media. Try Canvas in playback settings.')); };
    const aborted = () => { cleanup(); reject(new DOMException('Playback cancelled', 'AbortError')); };
    const timer = setTimeout(() => { cleanup(); reject(new Error('Playback timed out')); }, timeoutMs);
    target.addEventListener(event, done, { once: true });
    target.addEventListener('error', failed, { once: true });
    signal?.addEventListener('abort', aborted, { once: true });
    if (signal?.aborted) { aborted(); return; }
    if (operation) {
      try { operation(); } catch (err) { cleanup(); reject(err); }
    }
  });
}

async function updateBuffer(buffer, operation, signal) {
  await eventPromise(buffer, 'updateend', signal, 20000, operation);
}

// Safari's built-in HLS is the best player on Apple devices (AirPlay, lock
// screen). Chromium's newer built-in HLS stalls on Plex and Jellyfin streams,
// so Chromium browsers (desktop Chrome, Edge, Tesla) use hls.js instead.
export function prefersNativeHls(video, env = globalThis) {
  if (!video.canPlayType('application/vnd.apple.mpegurl')) return false;
  const brands = env.navigator?.userAgentData?.brands || [];
  const chromium = brands.some(({ brand }) => /Chromium/.test(brand))
    || /\b(Chrome|Chromium|Edg)\//.test(env.navigator?.userAgent || '');
  return !chromium || !MediaSourceClass();
}

export class StandardPlayer {
  static supports({ video, live = false }) {
    if (live) return !!MediaSourceClass();
    return !!video.canPlayType('application/vnd.apple.mpegurl')
      || !!MediaSourceClass()?.isTypeSupported('video/mp4; codecs="avc1.42E01E,mp4a.40.2"');
  }

  constructor({ video, onStateChange = () => {}, onStats = () => {}, onMediaWait = () => {} }) {
    this.video = video;
    this.onStateChange = onStateChange;
    this.onMediaWait = onMediaWait;
    this.state = 'idle';
    // Where this stream's own clock starts, in the video's time: a stream asked to start part-way (see load) counts
    // from there, and the clock the rest of the page sees is the video's.
    this.base = 0;
    this.pauses = 0; // how many times it has been told to pause
    const player = this;
    this.clock = { get currentTime() { return video.currentTime + player.base; } };
    this.listeners = [];
    for (const [event, state] of [['playing', 'playing'], ['pause', 'paused'], ['waiting', 'buffering'], ['ended', 'ended']]) {
      const listener = () => { if (!this.resetting) this.setState(state); };
      video.addEventListener(event, listener);
      this.listeners.push([event, listener]);
    }
    const error = () => { if (!this.resetting) this.fail(new Error(video.error?.message || 'Browser video playback failed')); };
    video.addEventListener('error', error);
    this.listeners.push(['error', error]);
    // A seek the browser may not have taken (see seek()) is applied again as the video gets ready.
    this.pendingSeek = null;
    this.pendingTries = 0;
    for (const event of ['durationchange', 'loadedmetadata', 'loadeddata', 'canplay', 'play', 'playing']) {
      const listener = () => this.applyPendingSeek(event === 'playing');
      video.addEventListener(event, listener);
      this.listeners.push([event, listener]);
    }
    const seeked = () => {
      // Taken (near where asked: a stream may land a segment short).
      if (this.pendingSeek != null && Math.abs(video.currentTime - this.pendingSeek) <= 8) this.pendingSeek = null;
    };
    video.addEventListener('seeked', seeked);
    this.listeners.push(['seeked', seeked]);
    this.statsTimer = setInterval(() => onStats({ state: this.state, mediaTime: this.clock.currentTime }), 250);
  }
  get duration() { return this.isLive ? Infinity : (this.video.duration ? this.video.duration + this.base : 0); }
  setState(state, detail = {}) { this.state = state; this.onStateChange(state, detail); }
  fail(error) { this.setState('error', { error }); }
  reset() {
    this.pendingSeek = null;
    this.resetting = true;
    this.liveAbort?.abort();
    this.hls?.destroy(); this.hls = null;
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
    this.liveAbort = new AbortController();
    this.resetting = false;
  }
  // `urlForOffset(seconds)`, when given, makes the address of the same stream starting that far in (Safari cannot be
  // trusted to jump to the middle of a stream: it fetches everything before it first). `startOffset` is where this
  // one starts, and `fullDuration` how long the video is, to tell whether the stream counts from that point.
  async load(url, { startOffset = 0, fullDuration = 0, urlForOffset = null } = {}) {
    url = withScreen(url);
    this.urlForOffset = urlForOffset;
    this.fullDuration = fullDuration;
    this.base = 0;
    this.reset(); this.isLive = false; this.setState('loading');
    const signal = this.liveAbort.signal;
    const ready = eventPromise(this.video, 'loadedmetadata', signal);
    ready.catch(() => {});
    if (prefersNativeHls(this.video)) {
      this.video.src = url;
    } else {
      let Hls;
      try {
        ({ default: Hls } = await import('/vendor/hls.mjs'));
        if (!Hls.isSupported()) throw new Error('Standard HLS playback is unavailable. Try Canvas in playback settings.');
      } catch (err) {
        this.liveAbort.abort();
        await ready.catch(() => {});
        throw err;
      }
      this.hls = new Hls({ backBufferLength: 30, maxBufferLength: 20, ...HLS_LOAD_POLICIES });
      this.hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          this.fail(new Error(`Stream failed: ${data.details}`));
          this.liveAbort.abort();
        } else if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          this.onMediaWait({ status: data.response?.code ?? 0 });
        }
      });
      this.hls.loadSource(url);
      this.hls.attachMedia(this.video);
    }
    await ready;
    if (urlForOffset && startOffset > 0) {
      const length = this.video.duration;
      // A stream that starts part-way is that much shorter, unless it keeps the original clock.
      const counted = !(Number.isFinite(length) && fullDuration > 0) || length < fullDuration - startOffset / 2;
      this.base = counted ? startOffset : 0;
    }
    this.setState('paused');
  }
  // Start the stream again at `time` (when a jump is too far for the browser to make by itself), keeping playing if it was.
  restartAt(time) {
    // (A restart that failed must not make every later one fail too.)
    this.restarting = (this.restarting || Promise.resolve()).catch(() => {}).then(async () => {
      const playing = !this.video.paused;
      const pausesBefore = this.pauses;
      const at = Math.max(0, Math.floor(time));
      await this.load(this.urlForOffset(at), { startOffset: at, fullDuration: this.fullDuration, urlForOffset: this.urlForOffset });
      // (Not if it was paused while the new stream was starting: that is the viewer's say.)
      if (playing && this.pauses === pausesBefore) await this.play();
    });
    return this.restarting;
  }
  // Let go of the live stream because another is about to replace it (its reader says nothing once aborted).
  stopLive() { if (this.isLive) this.liveAbort?.abort(); }
  async loadLiveMpegTs(url, { response, abortController } = {}) {
    this.reset(); this.isLive = true; this.setState('loading');
    if (abortController) { this.liveAbort.abort(); this.liveAbort = abortController; }
    const signal = this.liveAbort.signal;
    try {
      response ||= await fetch(url, { signal });
      if (!response.ok || !response.body) throw new Error(`Live stream failed (${response.status})`);
      const reader = response.body.getReader();
      signal.addEventListener('abort', () => { reader.cancel().catch(() => {}); }, { once: true });
      let initial = new Uint8Array();
      let end;
      while (!(end = mp4InitEnd(initial))) {
        const { value, done } = await reader.read();
        if (done) throw new Error('Live stream ended before it was ready');
        initial = joinBytes(initial, value);
        if (initial.length > 8 * 1024 * 1024) throw new Error('Live stream initialization is too large');
      }
      // Inspect only the init segment. Decoding and presentation stay in <video>.
      const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(initial.subarray(0, end)) });
      const codecs = [];
      try {
        for (const track of await input.getTracks()) {
          if (track.type === 'video' || track.type === 'audio') codecs.push((await track.getDecoderConfig()).codec);
        }
      } finally { input.dispose(); }
      const mime = `video/mp4; codecs="${codecs.join(',')}"`;
      const MSC = MediaSourceClass();
      if (!MSC?.isTypeSupported(mime)) throw new Error('Standard playback cannot decode this stream. Try Canvas in settings.');
      const source = new MSC();
      const opened = eventPromise(source, 'sourceopen', signal);
      this.video.disableRemotePlayback = true;
      this.objectUrl = URL.createObjectURL(source);
      this.video.src = this.objectUrl;
      await opened;
      const buffer = source.addSourceBuffer(mime);
      const ready = eventPromise(this.video, 'loadedmetadata', signal);
      ready.catch(() => {});
      const pump = async () => {
        let bytes = initial;
        for (;;) {
          if (signal.aborted) return;
          // Bound decoded media retention and stop pulling when playback is paused.
          while (buffer.buffered.length && buffer.buffered.end(buffer.buffered.length - 1) - this.video.currentTime > 20) {
            await new Promise(resolve => setTimeout(resolve, 200));
            if (signal.aborted) return;
          }
          const removeUntil = this.video.currentTime - 15;
          if (removeUntil > 0 && buffer.buffered.length && buffer.buffered.start(0) < removeUntil) {
            await updateBuffer(buffer, () => buffer.remove(0, removeUntil), signal);
          }
          await updateBuffer(buffer, () => buffer.appendBuffer(bytes), signal);
          if (!this.startedAtLive && buffer.buffered.length) {
            this.startedAtLive = true;
            this.video.currentTime = buffer.buffered.start(0);
          }
          const result = await reader.read();
          if (result.done) throw new Error('Live stream ended');
          bytes = result.value;
        }
      };
      this.startedAtLive = false;
      void pump().catch(err => { if (!signal.aborted) { this.fail(err); this.liveAbort.abort(); } });
      await ready;
      this.setState('paused');
    } catch (err) { this.liveAbort.abort(); throw err; }
  }
  async play() {
    try { await this.video.play(); }
    catch (err) {
      if (err.name === 'NotAllowedError') this.onStateChange(this.state, { audioResumeBlocked: true });
      else if (err.name !== 'AbortError') this.fail(err);
    }
  }
  pause() { this.pauses += 1; this.video.pause(); }
  // The browser's video volume tops out at 1, so there is no boost here.
  setVolume(multiplier) { this.video.volume = Math.min(1, Math.max(0, Number.isFinite(multiplier) ? multiplier : 1)); }
  // Resolves once the browser has moved there (the Canvas player's seek resolves when its stream has restarted, so
  // a caller can tell the move is over).
  async seek(time) {
    const video = this.video;
    // A stream being started again has its own clock; wait for it before placing anything on it.
    if (this.restarting) await this.restarting.catch(() => {});
    const wanted = Math.max(0, Math.min(time, this.duration > 0 ? this.duration : Infinity));
    // A jump of more than a few seconds, or one outside what this stream covers, starts the stream again there,
    // unless the place is already loaded.
    if (this.urlForOffset && !this.isLive) {
      const inside = wanted - this.base;
      const loaded = [...Array(video.buffered?.length ?? 0).keys()].some(i => inside >= video.buffered.start(i) && inside <= video.buffered.end(i));
      const near = video.readyState >= 1 && Number.isFinite(video.duration) && inside >= 0 && inside <= video.duration && (Math.abs(inside - video.currentTime) <= 20 || loaded);
      if (!near) { await this.restartAt(wanted); return; }
    }
    // (Before the video has loaded its length is not known: no upper limit then.)
    const target = Math.max(0, wanted - this.base);
    // Safari ignores a position set before the stream's length is known or before it has started playing (a video
    // resumed from the middle then starts from the beginning), so the target is kept and set again as the video
    // gets ready (applyPendingSeek) until the browser has taken it.
    this.pendingSeek = this.isLive ? null : target;
    this.pendingTries = 0;
    // Only a video that is playing is waited for (one that has not started may not say "seeked" until it does, and
    // nobody is waiting on it). Before it has loaded, or when it is already there, no "seeked" is coming either.
    const waits = !video.paused && video.readyState >= 1 && Math.abs(video.currentTime - target) > 0.001;
    const seeked = waits ? new Promise(resolve => {
      const finish = () => { clearTimeout(timer); video.removeEventListener('seeked', finish); resolve(); };
      const timer = setTimeout(finish, 5000);
      video.addEventListener('seeked', finish);
    }) : null;
    video.currentTime = target;
    await seeked;
  }
  // Set the position kept by seek() if the browser has not taken it, once the video can be sought (its length is
  // known, and is at least as long as the position). `last` is when playback has started: the last try.
  applyPendingSeek(last = false) {
    const target = this.pendingSeek;
    if (target == null || this.isLive) return;
    const video = this.video;
    if (video.readyState < 1) return;
    if (Number.isFinite(video.duration) && video.duration < target) return;
    if (Math.abs(video.currentTime - target) > 1 && this.pendingTries < 6) {
      this.pendingTries += 1;
      video.currentTime = target;
    }
    if (last) this.pendingSeek = null;
  }
  destroy() {
    clearInterval(this.statsTimer);
    for (const [event, listener] of this.listeners) this.video.removeEventListener(event, listener);
    this.reset();
    this.liveAbort.abort();
  }
}
