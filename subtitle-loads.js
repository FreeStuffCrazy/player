// A text subtitle can take minutes to get the first time: the media server extracts it from a large file, and
// stops if nobody is waiting. So the wait belongs to a job of its own, not to one request. A request waits a
// while and then says "not yet"; the job carries on, and the player's next ask finds it, done or still going.

const NOT_YET = Symbol('not yet');

export function createSubtitleLoads({ waitMs = 20_000, jobMs = 180_000, keepMs = 120_000, maxJobs = 8, maxKept = 16, now = Date.now } = {}) {
  const jobs = new Map(); // key -> { done, value, finishedAt, promise }

  function tidy() {
    const done = [...jobs].filter(([, job]) => job.done);
    for (const [key, job] of done) if (now() - job.finishedAt > keepMs) jobs.delete(key);
    const kept = [...jobs].filter(([, job]) => job.done);
    for (const [key] of kept.slice(0, Math.max(0, kept.length - maxKept))) jobs.delete(key);
  }

  function start(key, load) {
    const job = { done: false, value: null, finishedAt: 0 };
    let timer;
    job.promise = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Subtitle extraction took too long')), jobMs);
      timer.unref?.(); // a job still waiting never keeps the server from stopping
      Promise.resolve().then(load).then(resolve, reject);
    });
    job.promise.then(
      value => { clearTimeout(timer); job.done = true; job.value = value; job.finishedAt = now(); },
      () => { clearTimeout(timer); if (jobs.get(key) === job) jobs.delete(key); }, // a failure is tried afresh next time
    );
    return job;
  }

  // The text (or null, for a track there is none of) once it is ready, `{ pending: true }` if it is not
  // ready within waitMs, and a thrown error if it failed. Callers with the same key share one job, so the key
  // must name who is asking: each caller's own access is what the load checks.
  async function get(key, load) {
    tidy();
    let job = jobs.get(key);
    if (!job) {
      if ([...jobs.values()].filter(other => !other.done).length >= maxJobs) {
        const error = new Error('Too many captions are being prepared');
        error.code = 'SUBTITLES_BUSY';
        throw error;
      }
      job = start(key, load);
      jobs.set(key, job);
    }
    if (job.done) return { text: job.value };
    let timer;
    const wait = new Promise(resolve => { timer = setTimeout(() => resolve(NOT_YET), waitMs); });
    try {
      const result = await Promise.race([job.promise, wait]);
      return result === NOT_YET ? { pending: true } : { text: result };
    } finally {
      clearTimeout(timer);
    }
  }

  return { get, size: () => jobs.size };
}
