// A long list, asked for a page at a time: one answer holding all of a large library can be too big or too slow.
// `fetchPage(start, size)` answers { items, total }; `onPage` gets everything loaded so far and the total.
export async function loadPages(fetchPage, { pageSize, onPage } = {}) {
  const items = [];
  const seen = new Set();
  let start = 0;
  let total = null;
  for (;;) {
    const page = await fetchPage(start, pageSize);
    const got = page.items || [];
    if (Number.isFinite(page.total)) total = page.total;
    // An item can move between pages when the library changes meanwhile; it is listed once.
    const fresh = got.filter((item) => !seen.has(String(item.ratingKey)));
    for (const item of fresh) seen.add(String(item.ratingKey));
    // Nothing new: the end, or a source that ignores `start` and sent the same page again.
    if (!fresh.length) break;
    items.push(...fresh);
    start += got.length;
    // Without a total, a page that is not full is the last. (A source that ignores paging sends everything at once.)
    const done = total === null ? got.length !== pageSize : start >= total;
    onPage?.(items.slice(), done ? items.length : Math.max(total ?? 0, items.length + 1));
    if (done) break;
  }
  return { items, total: items.length };
}
