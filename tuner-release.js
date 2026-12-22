// Letting go of a tuner (or a live stream's other resources) has to happen even when the first try fails: the media
// server may be busy for a moment, or the network may have dropped with the page. A release is tried once at once; if it
// fails it is kept and tried again from `sweep()` until it works or has been tried for long enough.
export function createReleaser({ giveUpAfterMs = 600000, now = Date.now, onGiveUp = () => {} } = {}) {
  const pending = new Map();
  async function attempt(key, work) {
    try { await work(); pending.delete(key); return true; } catch { return false; }
  }
  return {
    // `work` throws when the release did not happen. Resolves true when it did.
    async release(key, work) {
      if (await attempt(key, work)) return true;
      if (!pending.has(key)) pending.set(key, { work, since: now() });
      return false;
    },
    async sweep() {
      for (const [key, entry] of [...pending]) {
        if (now() - entry.since > giveUpAfterMs) { pending.delete(key); onGiveUp(key); continue; }
        await attempt(key, entry.work);
      }
    },
    get pending() { return pending.size; },
  };
}
