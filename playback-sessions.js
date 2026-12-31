import { inSession } from './screen-id.js';

export function createPlaybackSessions({ maximum = 8, idleMs = 1800000, stop, now = Date.now }) {
  const viewers = new Map();
  const locks = new Map();
  const idled = new Map(); // owner -> the playback whose stream was stopped for being idle
  // Waits for the owner's operation in progress to end, for at most `waitMs` (or until `signal` says not to bother).
  async function lockReleased(owner, waitMs, signal) {
    let timer, stopWaiting;
    const enough = new Promise(resolve => { stopWaiting = resolve; timer = setTimeout(resolve, waitMs); });
    signal?.addEventListener('abort', stopWaiting, { once: true });
    try { if (!signal?.aborted) await Promise.race([locks.get(owner), enough]); }
    finally { clearTimeout(timer); signal?.removeEventListener('abort', stopWaiting); }
    signal?.throwIfAborted();
  }
  // With `waitMs`, an operation in progress for the same viewer is waited for instead of being an error.
  async function run(owner, operation, { create = true, waitMs = 0, signal } = {}) {
    if (!owner) throw new Error('Not authenticated');
    // (Checked again after each wait, as another that was waiting may have gone first.)
    for (const until = Date.now() + waitMs; locks.has(owner) && Date.now() < until;) await lockReleased(owner, until - Date.now(), signal);
    // Reject simultaneous mutations for one viewer instead of allowing races
    // between a start, a retry, and an unload beacon.
    if (locks.has(owner)) throw new Error('Playback operation already in progress');
    let unlock;
    locks.set(owner, new Promise(resolve => { unlock = resolve; }));
    try {
      let state = viewers.get(owner);
      if (!state && !create) return;
      if (!state) {
        if (viewers.size >= maximum) throw new Error('Playback capacity reached');
        state = { active: null, tuned: null, touched: now() }; viewers.set(owner, state);
      }
      state.touched = now();
      if (create) idled.delete(owner);
      try { return await operation(state); }
      finally { if (!state.active && !state.tuned) viewers.delete(owner); }
    } finally { locks.delete(owner); unlock(); }
  }
  async function stopState(state) {
    const active = state.active;
    state.active = null; state.tuned = null; state.inUse = null;
    // active is whatever the source recorded when it started the stream.
    if (active) await stop(active);
  }
  return {
    run, stopState,
    owns(owner, id) {
      const state = viewers.get(owner);
      if (!state || state.active?.sessionId !== id) return false;
      state.touched = now(); return true;
    },
    // Whether a stream with this ID was started by any screen of the session.
    ownsInSession(sessionId, id) {
      for (const [owner, state] of viewers) {
        if (inSession(owner, sessionId) && state.active?.sessionId === id) { state.touched = now(); return true; }
      }
      return false;
    },
    async stopOwner(owner, { waitMs = 0 } = {}) { return run(owner, stopState, { create: false, waitMs }); },
    // Stops the stream only if it is the one this page started (state.playbackId, set when it began). A page that
    // is being left can have its report arrive after the page that replaced it on the same screen has begun.
    async stopPlayback(owner, playbackId) {
      return run(owner, async state => { if (state.playbackId === playbackId) await stopState(state); }, { create: false });
    },
    // Every screen is attempted; if any couldn't be stopped (one is busy starting), that is
    // reported, so a profile switch doesn't go ahead while a stream is still being set up.
    async stopSession(sessionId) {
      const results = await Promise.allSettled([...viewers.keys()].filter(owner => inSession(owner, sessionId))
        .map(owner => run(owner, stopState, { create: false })));
      const failed = results.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
    },
    // The stream this page started, if it still has one. Looking is not using it: only media requests put off the
    // idle limit, so a page left paused does not hold its stream for ever.
    streamOf(owner, playbackId) {
      const state = viewers.get(owner);
      return state?.active && state.playbackId === playbackId ? state.active : null;
    },
    // Whether this page's stream was stopped for being idle, with no other started since.
    wentIdle(owner, playbackId) { return idled.has(owner) && idled.get(owner) === playbackId; },
    async prune() {
      // A stream that is one long request (live TV) asks for nothing more while it is watched; it says itself whether it is in use.
      for (const state of viewers.values()) if (state.inUse?.()) state.touched = now();
      await Promise.all([...viewers].filter(([owner, state]) => !locks.has(owner) && now() - state.touched >= idleMs)
        .map(([owner, state]) => {
          if (state.active && state.playbackId) idled.set(owner, state.playbackId);
          if (idled.size > 1000) idled.delete(idled.keys().next().value);
          return run(owner, stopState, { create: false });
        }));
    },
    async close() { await Promise.all([...viewers.values()].map(stopState)); viewers.clear(); },
  };
}
