import "server-only";
import { hasPin, type LatLon } from "./mapPoints";
import type { GuideItem, GuideStay, TripGuide } from "./types";

/**
 * Finds map pins for guide places from their address or map-search text.
 *  - Japanese addresses → GSI (Japan's Geospatial Information Authority), free and very accurate.
 *  - Place names → OpenStreetMap Nominatim (max 1 request per second, per its usage policy).
 * Nothing about the trip or its travellers is sent, only the place text.
 */
const UA = "TravelHub/1.0 (group trip planner; +https://trip.allanlee.uk)";
const JA = /[぀-ヿ㐀-鿿]/;

/** Tidy an address for lookup: drop the postcode, bracketed notes and building/floor names. */
export function cleanAddress(a: string): string {
  return a
    .replace(/〒?\s*\d{3}-\d{4}/g, "")
    .replace(/[（(\[［][^）)\]］]*[）)\]］]/g, "")
    .replace(/\s+\S*(ビル|館|駅|店|階)\S*/g, "")
    .replace(/\s+\d+F\b.*$/i, "")
    .trim();
}

type Fetch = typeof fetch;

export async function gsi(q: string, f: Fetch = fetch): Promise<LatLon | null> {
  const r = await f(`https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(q)}`, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) return null;
  const arr = (await r.json()) as { geometry?: { coordinates?: [number, number] } }[];
  const c = arr?.[0]?.geometry?.coordinates;
  return c ? { lat: Number(c[1]), lon: Number(c[0]) } : null;
}

let lastNominatim = 0;
export async function nominatim(q: string, f: Fetch = fetch, japan = JA.test(q)): Promise<LatLon | null> {
  const wait = lastNominatim + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNominatim = Date.now();
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1${japan ? "&countrycodes=jp" : ""}&q=${encodeURIComponent(q)}`;
  const r = await f(url, { headers: { "User-Agent": UA, "Accept-Language": "ja,en" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) return null;
  const arr = (await r.json()) as { lat?: string; lon?: string }[];
  return arr?.[0]?.lat ? { lat: Number(arr[0].lat), lon: Number(arr[0].lon) } : null;
}

/** Best pin for one place, trying the most reliable source first. */
export async function locate(p: { address?: string; map?: string }, f: Fetch = fetch): Promise<LatLon | null> {
  const tries: (() => Promise<LatLon | null>)[] = [];
  const addr = p.address ? cleanAddress(p.address) : "";
  if (addr && JA.test(addr)) tries.push(() => gsi(addr, f));
  if (p.map) tries.push(() => nominatim(p.map!, f));
  if (addr) tries.push(() => nominatim(addr, f));
  if (p.map && JA.test(p.map) && !addr) tries.push(() => gsi(p.map!, f));
  for (const t of tries) {
    try {
      const ll = await t();
      if (ll && hasPin(ll)) return ll;
    } catch {
      // network hiccup or timeout: try the next source
    }
  }
  return null;
}

export interface GeocodeReport {
  found: number;
  missed: string[];
  /** places skipped because time ran out (run again to continue) */
  remaining: number;
}

/**
 * Adds pins to items and hotels that have an address or map search but no pin yet.
 * Pins already there (found earlier or set by hand) are never changed.
 */
export async function geocodeGuide(g: TripGuide, budgetMs = 240_000, f: Fetch = fetch): Promise<GeocodeReport> {
  const started = Date.now();
  const places: (GuideItem | GuideStay)[] = [
    ...(g.flights ?? []),
    ...g.days.flatMap((d) => d.items.flatMap((it) => [it, ...(it.options ?? [])])),
    ...g.stays,
  ].filter((x) => !hasPin(x) && (x.address || x.map));
  const cache = new Map<string, LatLon | null>();
  const report: GeocodeReport = { found: 0, missed: [], remaining: 0 };
  for (const [i, x] of places.entries()) {
    if (Date.now() - started > budgetMs) {
      report.remaining = places.length - i;
      break;
    }
    const key = `${x.address ?? ""}|${x.map ?? ""}`;
    if (!cache.has(key)) cache.set(key, await locate(x, f));
    const ll = cache.get(key);
    if (ll) {
      x.lat = Math.round(ll.lat * 1e6) / 1e6;
      x.lon = Math.round(ll.lon * 1e6) / 1e6;
      report.found++;
    } else report.missed.push("title" in x ? x.title : x.name);
  }
  return report;
}
