// Run: node --test scripts/bazaar-catalog.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listed } from './bazaar-catalog.mjs';

const DOOR = 'https://charterhome.dev';
const PAY_TO = '0x90b0dC893406d6eA63bb077ED59F5e8340f98d84';
const other = (n) => ({ resource: `https://someone.else/tools/${n}` });
const mine = (n) => ({ resource: `${DOOR}/v1/rent` + (n ? `?${n}` : '') });

/** A stub catalog: `pages` is an array of item arrays, served by offset/limit. */
function stubCatalog(pages, { total, status = 200 } = {}) {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    if (status !== 200) return { ok: false, status, text: async () => '' };
    const u = new URL(url);
    const offset = Number(u.searchParams.get('offset') ?? 0);
    const limit = Number(u.searchParams.get('limit') ?? 100);
    const items = [];
    for (let i = offset; i < Math.min(offset + limit, pages.flat().length); i++) {
      items.push(pages.flat()[i]);
    }
    return {
      ok: true,
      text: async () =>
        JSON.stringify({ items, pagination: { limit, offset, total: total ?? pages.flat().length } }),
    };
  };
  return { fetchFn, calls };
}

test('finds a door listed past the first 100 entries', async () => {
  const entries = Array.from({ length: 250 }, (_, i) => other(i));
  entries[210] = mine();
  const pages = [entries.slice(0, 100), entries.slice(100, 200), entries.slice(200)];
  const { fetchFn, calls } = stubCatalog(pages, { total: 250 });
  const out = await listed({ fetchFn, door: DOOR, payTo: PAY_TO });
  assert.match(out, /^LISTED: https:\/\/charterhome\.dev\/v1\/rent$/);
  assert.equal(calls.length, 3, `expected 3 page fetches, got ${calls.length}: ${calls.join(' | ')}`);
  assert.match(calls[2], /offset=200/);
});

test('reports not listed only after exhausting every page', async () => {
  const entries = Array.from({ length: 250 }, (_, i) => other(i));
  const pages = [entries.slice(0, 100), entries.slice(100, 200), entries.slice(200)];
  const { fetchFn, calls } = stubCatalog(pages, { total: 250 });
  const out = await listed({ fetchFn, door: DOOR, payTo: PAY_TO });
  assert.equal(out, `not listed: the catalog has 250 entries for payee ${PAY_TO}, none from this door`);
  assert.equal(calls.length, 3);
  assert.match(calls[2], /offset=200/);
});

test('finds a door on the first page with a single fetch', async () => {
  const entries = [mine(), ...Array.from({ length: 99 }, (_, i) => other(i))];
  const { fetchFn, calls } = stubCatalog([entries], { total: 250 });
  const out = await listed({ fetchFn, door: DOOR, payTo: PAY_TO });
  assert.match(out, /^LISTED: /);
  assert.equal(calls.length, 1);
});

test('a lookalike host sharing the door prefix does not count as listed', async () => {
  const entries = [
    { resource: 'https://charterhome.dev.example.com/v1/rent' },
    { resource: 'https://charterhome.dev.evil.test/v1/rent' },
    ...Array.from({ length: 98 }, (_, i) => other(i)),
  ];
  const { fetchFn } = stubCatalog([entries], { total: 100 });
  const out = await listed({ fetchFn, door: DOOR, payTo: PAY_TO });
  assert.equal(out, `not listed: the catalog has 100 entries for payee ${PAY_TO}, none from this door`);
});

test('a door route reached by path, query, fragment, or exact match still counts', async () => {
  for (const suffix of ['/v1/rent', '?v=1', '#top', '']) {
    const { fetchFn } = stubCatalog([[{ resource: `${DOOR}${suffix}` }]], { total: 1 });
    const out = await listed({ fetchFn, door: DOOR, payTo: PAY_TO });
    assert.match(out, /^LISTED: /, `expected LISTED for ${DOOR}${suffix}, got ${out}`);
  }
});

test('a non-2xx catalog answer aborts with the status', async () => {
  const { fetchFn } = stubCatalog([], { status: 503 });
  assert.equal(await listed({ fetchFn, door: DOOR, payTo: PAY_TO }), 'catalog answered 503');
});

test('pages until an empty page when the catalog reports no total', async () => {
  const entries = Array.from({ length: 150 }, (_, i) => other(i));
  const { fetchFn, calls } = stubCatalog([entries.slice(0, 100), entries.slice(100)]);
  // Stub without a total: override pagination to omit it.
  const noTotalFetch = async (url) => {
    const res = await fetchFn(url);
    if (!res.ok) return res;
    const body = JSON.parse(await res.text());
    delete body.pagination.total;
    return { ok: true, text: async () => JSON.stringify(body) };
  };
  const out = await listed({ fetchFn: noTotalFetch, door: DOOR, payTo: PAY_TO });
  assert.match(out, /^not listed: the catalog has 150 entries/);
  assert.equal(calls.length, 3, 'third fetch is the empty page that ends paging');
});
