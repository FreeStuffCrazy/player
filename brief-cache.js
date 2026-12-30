// Keeps the answer to an expensive question for a moment, so asking again (the next page of a list) costs nothing.
// Whoever asks while it is being worked out gets the same answer; a failure is not kept.
export function createBriefCache({ ttlMs, maximum, now = Date.now }) {
  const entries = new Map(); // key -> { value: Promise, until }
  return {
    get(key, load) {
      const kept = entries.get(key);
      if (kept && kept.until > now()) return kept.value;
      entries.delete(key);
      while (entries.size >= maximum) entries.delete(entries.keys().next().value);
      const entry = { value: null, until: Infinity };
      entry.value = Promise.resolve().then(load).then(
        value => { entry.until = now() + ttlMs; return value; },
        error => { if (entries.get(key) === entry) entries.delete(key); throw error; });
      entries.set(key, entry);
      return entry.value;
    },
  };
}
