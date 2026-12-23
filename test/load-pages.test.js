import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPages } from '../public/load-pages.js';

const list = Array.from({ length: 25 }, (_, i) => ({ ratingKey: String(i) }));
const source = ({ total = true, paging = true } = {}) => {
  const asked = [];
  return { asked, fetchPage: async (start, size) => {
    asked.push(start);
    return { items: paging ? list.slice(start, start + size) : list, ...(total ? { total: list.length } : {}) };
  } };
};

test('a long list arrives a page at a time, whole and in order', async () => {
  const { asked, fetchPage } = source();
  const progress = [];
  const { items, total } = await loadPages(fetchPage, { pageSize: 10, onPage: (loaded, all) => progress.push([loaded.length, all]) });
  assert.deepEqual(asked, [0, 10, 20]);
  assert.deepEqual(items, list);
  assert.equal(total, 25);
  assert.deepEqual(progress, [[10, 25], [20, 25], [25, 25]]);
});

test('without a total it goes on until a page is not full', async () => {
  const { asked, fetchPage } = source({ total: false });
  assert.equal((await loadPages(fetchPage, { pageSize: 10 })).items.length, 25);
  assert.deepEqual(asked, [0, 10, 20]);
});

test('a source that cannot page is asked once', async () => {
  for (const total of [true, false]) {
    const { asked, fetchPage } = source({ paging: false, total });
    assert.deepEqual((await loadPages(fetchPage, { pageSize: 10 })).items, list);
    assert.deepEqual(asked, [0]);
  }
});

test('an item that moved between pages is listed once, and an empty list ends', async () => {
  const pages = [[list[0], list[1]], [list[1], list[2]], []];
  const { items } = await loadPages(async (start) => ({ items: pages[start / 2], total: 6 }), { pageSize: 2 });
  assert.deepEqual(items, list.slice(0, 3));
  assert.deepEqual(await loadPages(async () => ({ items: [], total: 0 }), { pageSize: 2 }), { items: [], total: 0 });
});

test('a page that fails is a failure, after what came before was shown', async () => {
  const shown = [];
  await assert.rejects(loadPages(async (start) => { if (start) throw new Error('down'); return { items: list.slice(0, 2), total: 4 }; }, { pageSize: 2, onPage: loaded => shown.push(loaded.length) }), /down/);
  assert.deepEqual(shown, [2]);
});
