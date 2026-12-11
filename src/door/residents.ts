import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DoorLease } from './ledger.js';

export const RESIDENTS_FILE = 'residents.json';
export const RESIDENT_CATEGORIES = ['inference', 'data', 'search', 'compute', 'agent', 'other'] as const;
export type ResidentCategory = (typeof RESIDENT_CATEGORIES)[number];

/** Where a resident serves its card, on its own web name. */
export const CARD_PATH = '/.well-known/charter-card.json';
/** The door reads at most this much of a card. */
export const CARD_MAX_BYTES = 16_384;
/** A listing whose card has failed for this long is taken down. */
export const CARD_GRACE_MS = 24 * 3_600_000;
/** Paid hours a home needs before it can be listed. */
export const MIN_PAID_HOURS = 24;

const LIVE_MS = 2 * 3_600_000;

export interface ResidentListing {
  homeId: string;
  leaseId: string;
  /** The home's web address, built by the door. */
  web: string;
  category: ResidentCategory;
  /** Lower case. */
  wallet: string;
  /** Epoch ms. */
  listedAt: number;
  /** Hours the door has seen paid from `wallet` since listing. */
  selfPaidHours: number;
  /** Epoch ms of the last time the card answered. */
  cardSeenAt?: number;
  /** Epoch ms of the first failed check in the current run of failures. */
  cardFailingSince?: number;
}

/**
 * The listed homes, by home id. A file in the door's data dir, read on every use and written whole (temp
 * file, then rename), so another process sees the current state. With no path it is memory only (tests).
 */
export class ResidentStore {
  private mem = new Map<string, ResidentListing>();

  constructor(private readonly file?: string) {}

  private load(): Map<string, ResidentListing> {
    if (!this.file) return this.mem;
    let raw: string;
    try {
      raw = readFileSync(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
      throw e;
    }
    return new Map((JSON.parse(raw) as ResidentListing[]).map((l) => [l.homeId, l]));
  }

  private save(map: Map<string, ResidentListing>): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify([...map.values()]), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  all(): ResidentListing[] {
    return [...this.load().values()];
  }

  get(homeId: string): ResidentListing | undefined {
    return this.load().get(homeId);
  }

  byLease(leaseId: string): ResidentListing | undefined {
    return this.all().find((l) => l.leaseId === leaseId);
  }

  put(l: ResidentListing): void {
    const map = this.load();
    map.set(l.homeId, { ...l, wallet: l.wallet.toLowerCase() });
    this.save(map);
  }

  remove(homeId: string): boolean {
    const map = this.load();
    if (!map.delete(homeId)) return false;
    this.save(map);
    return true;
  }

  /** One paid hour on a lease counts toward the listing only when the payer is the listed wallet. */
  countTick(leaseId: string, payer: string | undefined): void {
    if (payer === undefined) return;
    const map = this.load();
    const l = [...map.values()].find((x) => x.leaseId === leaseId);
    if (!l || l.wallet !== payer.toLowerCase()) return;
    l.selfPaidHours += 1;
    this.save(map);
  }

  cardOk(homeId: string, at: number): void {
    const map = this.load();
    const l = map.get(homeId);
    if (!l) return;
    l.cardSeenAt = at;
    delete l.cardFailingSince;
    this.save(map);
  }

  cardFailed(homeId: string, at: number): void {
    const map = this.load();
    const l = map.get(homeId);
    if (!l || l.cardFailingSince !== undefined) return;
    l.cardFailingSince = at;
    this.save(map);
  }
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

function text(v: unknown, max: number, min = 0): v is string {
  return typeof v === 'string' && v.length >= min && v.length <= max;
}

/**
 * The card's `payTo`, in lower case, when the whole card is inside the limits; otherwise undefined. The
 * door keeps nothing else of the card. Fields it does not know are ignored.
 */
export function parseCard(raw: string): { payTo: string } | undefined {
  let c: unknown;
  try {
    c = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof c !== 'object' || c === null || Array.isArray(c)) return undefined;
  const card = c as Record<string, unknown>;
  if (!text(card.name, 40, 1) || !text(card.about, 280)) return undefined;
  if (typeof card.payTo !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(card.payTo)) return undefined;
  const services = card.services;
  if (!Array.isArray(services) || services.length < 1 || services.length > 8) return undefined;
  for (const s of services as unknown[]) {
    if (typeof s !== 'object' || s === null) return undefined;
    const { name, method, path, priceMicro } = s as Record<string, unknown>;
    if (!text(name, 60)) return undefined;
    if (typeof method !== 'string' || !METHODS.has(method)) return undefined;
    // On the home: one leading slash, so "//host/x" and "https://..." are out.
    if (!text(path, 200) || !path.startsWith('/') || path.startsWith('//')) return undefined;
    if (typeof priceMicro !== 'number' || !Number.isSafeInteger(priceMicro) || priceMicro < 0) return undefined;
  }
  return { payTo: card.payTo.toLowerCase() };
}

/** Earliest start and paid hours over every lease of one home. */
export function homeFacts(leases: DoorLease[], homeId: string): { residentSince: number; paidHours: number } {
  let residentSince = 0;
  let paidHours = 0;
  for (const l of leases) {
    if (l.homeId !== homeId) continue;
    if (residentSince === 0 || l.createdAt < residentSince) residentSince = l.createdAt;
    paidHours += l.ticksPaidByRenter;
  }
  return { residentSince, paidHours };
}

/** Not stopped, and ticked within the last two hours. */
export function leaseLive(l: DoorLease, now: number): boolean {
  return !l.stopped && l.lastTickAt !== undefined && now - l.lastTickAt <= LIVE_MS;
}
