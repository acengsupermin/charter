// The PayAI catalog behind scripts/bazaar-tick.mjs: whether it lists a route of this door.
// Split out of bazaar-tick.mjs so the paging can be tested without paying a tick.
export const CATALOG = 'https://facilitator.payai.network/discovery/resources';
const PAGE = 100;

/** Whether a catalog resource belongs to this door: the door URL must match at
 * a boundary, so a lookalike host such as `https://charterhome.dev.example.com/...`
 * does not count as listed. The character right after the door must be `/`, `?`,
 * `#`, or end-of-string. */
function isOwnRoute(resource, door) {
  if (typeof resource !== 'string' || !resource.startsWith(door)) return false;
  const next = resource[door.length];
  return next === undefined || next === '/' || next === '?' || next === '#';
}

/** Whether the catalog lists a route of this door.
 *
 * Pages through the whole catalog (offset/limit) instead of reading only the first
 * page: with more than 100 entries a door past page one used to report "not listed"
 * and invite a second paid tick. The "not listed" total is only quoted after every
 * page has been seen. A page that answers non-2xx aborts with the status, as before.
 */
export async function listed({ fetchFn = fetch, door, payTo, catalog = CATALOG }) {
  const q = (offset) =>
    payTo
      ? `?payTo=${encodeURIComponent(payTo)}&limit=${PAGE}&offset=${offset}`
      : `?limit=${PAGE}&offset=${offset}`;
  let offset = 0;
  let total = Infinity;
  while (offset < total) {
    const res = await fetchFn(`${catalog}${q(offset)}`);
    if (!res.ok) return `catalog answered ${res.status}`;
    const text = await res.text();
    let page;
    try {
      page = JSON.parse(text);
    } catch {
      page = { raw: text.slice(0, 200) };
    }
    const { items = [], pagination } = page;
    if (pagination?.total != null) total = pagination.total;
    const mine = items.filter((i) => isOwnRoute(i.resource, door));
    if (mine.length) return `LISTED: ${mine.map((i) => i.resource).join(', ')}`;
    if (items.length === 0) break;
    offset += items.length;
  }
  return `not listed: the catalog has ${Number.isFinite(total) ? total : offset} entries for payee ${payTo}, none from this door`;
}
