import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DoorLease } from './ledger.js';
import { homeFacts, leaseLive, parseCard, ResidentStore, type ResidentListing } from './residents.js';

const PAY = '0xAbC0000000000000000000000000000000000001';
const good = () => ({
  name: 'Atlas',
  about: 'Weather answers',
  payTo: PAY,
  services: [{ name: 'forecast', method: 'GET', path: '/forecast', priceMicro: 1000 }],
});
const card = (patch: Record<string, unknown> = {}) => JSON.stringify({ ...good(), ...patch });
const svc = (patch: Record<string, unknown>) => card({ services: [{ ...good().services[0], ...patch }] });

test('parseCard takes a card inside the limits and lower-cases payTo', () => {
  assert.deepEqual(parseCard(JSON.stringify(good())), { payTo: PAY.toLowerCase() });
});

test('parseCard refuses a name of 41 characters, an about of 281, no services, nine services, a path off the home, a fractional price and a bad payTo', () => {
  assert.deepEqual(parseCard(card({ name: 'a'.repeat(40) })), { payTo: PAY.toLowerCase() });
  assert.equal(parseCard(card({ name: 'a'.repeat(41) })), undefined);
  assert.equal(parseCard(card({ name: '' })), undefined);
  assert.deepEqual(parseCard(card({ about: 'a'.repeat(280) })), { payTo: PAY.toLowerCase() });
  assert.equal(parseCard(card({ about: 'a'.repeat(281) })), undefined);
  assert.equal(parseCard(card({ services: [] })), undefined);
  assert.equal(parseCard(card({ services: Array.from({ length: 9 }, () => good().services[0]) })), undefined);
  assert.notEqual(parseCard(card({ services: Array.from({ length: 8 }, () => good().services[0]) })), undefined);
  assert.equal(parseCard(svc({ name: 'a'.repeat(61) })), undefined);
  assert.equal(parseCard(svc({ method: 'get' })), undefined);
  assert.equal(parseCard(svc({ method: 'TRACE' })), undefined);
  for (const path of ['//evil.example/x', 'https://evil.example/x', 'forecast', '', '/' + 'a'.repeat(200)]) {
    assert.equal(parseCard(svc({ path })), undefined, path);
  }
  assert.notEqual(parseCard(svc({ path: '/' + 'a'.repeat(199) })), undefined);
  assert.equal(parseCard(svc({ priceMicro: 1.5 })), undefined);
  assert.equal(parseCard(svc({ priceMicro: -1 })), undefined);
  assert.equal(parseCard(svc({ priceMicro: '5' })), undefined);
  assert.equal(parseCard(card({ payTo: '0x123' })), undefined);
  assert.equal(parseCard(card({ payTo: 'abc0000000000000000000000000000000000001' })), undefined);
  assert.equal(parseCard(card({ name: 5 })), undefined);
});

test('parseCard ignores unknown fields', () => {
  assert.deepEqual(parseCard(card({ extra: 1 })), { payTo: PAY.toLowerCase() });
});

test('parseCard refuses text that is not a JSON object', () => {
  for (const t of ['', '<html>', '[]', 'null', '{']) assert.equal(parseCard(t), undefined);
});

const lease = (p: Partial<DoorLease>): DoorLease => ({ leaseId: 'l', offerId: 'h:o', ticksPaidByRenter: 0, ticksPaidToHost: 0, losses: 0n, stopped: false, createdAt: 0, ...p }) as DoorLease;

test('homeFacts adds paid hours over every lease of the home and takes the earliest start', () => {
  const ls = [
    lease({ leaseId: '1', homeId: 'A', createdAt: 100, ticksPaidByRenter: 3 }),
    lease({ leaseId: '2', homeId: 'A', createdAt: 50, ticksPaidByRenter: 30 }),
    lease({ leaseId: '3', homeId: 'B', createdAt: 10, ticksPaidByRenter: 99 }),
  ];
  assert.deepEqual(homeFacts(ls, 'A'), { residentSince: 50, paidHours: 33 });
  assert.deepEqual(homeFacts(ls, 'C'), { residentSince: 0, paidHours: 0 });
});

test('leaseLive is false for a stopped lease and for one whose last tick is over two hours old', () => {
  const H = 3_600_000;
  const now = 10 * H;
  assert.equal(leaseLive(lease({ lastTickAt: now - H }), now), true);
  assert.equal(leaseLive(lease({ lastTickAt: now - 2 * H }), now), true);
  assert.equal(leaseLive(lease({ lastTickAt: now - 2 * H - 1 }), now), false);
  assert.equal(leaseLive(lease({ lastTickAt: now - H, stopped: true }), now), false);
  assert.equal(leaseLive(lease({}), now), false);
});

const listing = (p: Partial<ResidentListing> = {}): ResidentListing => ({
  homeId: 'a'.repeat(16),
  leaseId: 'lease-1',
  web: 'https://x.example',
  category: 'data',
  wallet: PAY,
  listedAt: 5,
  selfPaidHours: 0,
  ...p,
});

test('put lower-cases the wallet and a second put of the same home replaces it', () => {
  const s = new ResidentStore();
  s.put(listing());
  assert.equal(s.get('a'.repeat(16))?.wallet, PAY.toLowerCase());
  s.put(listing({ category: 'search' }));
  assert.equal(s.all().length, 1);
  assert.equal(s.byLease('lease-1')?.category, 'search');
  assert.equal(s.remove('a'.repeat(16)), true);
  assert.equal(s.remove('a'.repeat(16)), false);
  assert.equal(s.all().length, 0);
});

test('countTick adds an hour only when the payer is the listed wallet, in any case', () => {
  const s = new ResidentStore();
  s.put(listing());
  s.countTick('lease-1', '0xother');
  s.countTick('lease-1', undefined);
  s.countTick('nope', PAY);
  assert.equal(s.get('a'.repeat(16))?.selfPaidHours, 0);
  s.countTick('lease-1', PAY);
  s.countTick('lease-1', PAY.toUpperCase().replace('0X', '0x'));
  assert.equal(s.get('a'.repeat(16))?.selfPaidHours, 2);
});

test('cardFailed keeps the first failure time, and cardOk clears it', () => {
  const s = new ResidentStore();
  const id = 'a'.repeat(16);
  s.put(listing());
  s.cardFailed(id, 100);
  s.cardFailed(id, 200);
  assert.equal(s.get(id)?.cardFailingSince, 100);
  s.cardOk(id, 300);
  assert.equal(s.get(id)?.cardFailingSince, undefined);
  assert.equal(s.get(id)?.cardSeenAt, 300);
  s.cardFailed('unknown', 1);
  s.cardOk('unknown', 1);
  assert.equal(s.all().length, 1);
});

test('a store with a file gives back its listings and counters to a second instance', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'residents-')), 'sub', 'residents.json');
  const a = new ResidentStore(file);
  a.put(listing());
  a.countTick('lease-1', PAY);
  a.cardFailed('a'.repeat(16), 9);
  const b = new ResidentStore(file);
  assert.equal(b.get('a'.repeat(16))?.selfPaidHours, 1);
  assert.equal(b.byLease('lease-1')?.cardFailingSince, 9);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(new ResidentStore(join(tmpdir(), 'nonexistent-residents-dir', 'r.json')).all(), []);
});
