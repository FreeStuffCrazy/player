// A live stream stays open for hours, so nothing ends it but the viewer. A page that vanishes without its connection closing
// (a car's browser asleep, a network that dropped) never says goodbye, and would hold a tuner for no one. The page reports
// that it is alive every few seconds; with no report for `leaseMs` the stream is ended.
export function watchLease({ lastBeat, leaseMs = 120000, everyMs = 15000, onExpired, now = Date.now, setTimer = setInterval, clearTimer = clearInterval }) {
  const timer = setTimer(() => {
    if (now() - (lastBeat() ?? 0) > leaseMs) { clearTimer(timer); onExpired(); }
  }, everyMs);
  timer.unref?.();
  return () => clearTimer(timer);
}
