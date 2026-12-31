// Which lyric line is being sung: the last that has started. Lines are in order of their start time, apart from any
// that have none (a line the timing left out), which are never the one; plain lyrics (no times) have none at all.
export function activeLine(lines, ms) {
  let found = -1;
  for (let i = 0; i < lines.length; i++) {
    const start = lines[i].startMs;
    if (start === null || start === undefined) continue;
    if (start > ms) break;
    found = i;
  }
  return found;
}
