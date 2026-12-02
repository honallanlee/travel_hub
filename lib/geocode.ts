import "server-only";
import { distanceKm, hasPin, type LatLon } from "./mapPoints";
import type { GuideItem, GuidePlace, GuideStay, TripGuide } from "./types";

/**
 * Finds map pins for guide places from their address or map-search text.
 *  - Japanese addresses → GSI (Japan's Geospatial Information Authority), free and very accurate.
 *  - US street addresses → US Census Bureau geocoder (free, no key, house-number accurate).
 *  - UK addresses → OpenStreetMap first, then the postcode via postcodes.io (Royal Mail/ONS data).
 *  - Everything else, and place names → OpenStreetMap Nominatim (max 1 request per second).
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

/** UK postcode inside an address, e.g. "SW1A 1AA" or "EH1 2NG". */
export const UK_POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;
/** US address: "…, NY 10001", "…, CA 94103-1234" or mentions the USA. */
export const US_ADDRESS = /\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\b|\b(USA|United States)\b/;

export async function ukPostcode(address: string, f: Fetch = fetch): Promise<LatLon | null> {
  const m = UK_POSTCODE.exec(address);
  if (!m) return null;
  const r = await f(`https://api.postcodes.io/postcodes/${encodeURIComponent(`${m[1]}${m[2]}`.toUpperCase())}`, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) return null;
  const d = (await r.json()) as { result?: { latitude?: number; longitude?: number } };
  return d.result?.latitude != null ? { lat: Number(d.result.latitude), lon: Number(d.result.longitude) } : null;
}

export async function usCensus(address: string, f: Fetch = fetch): Promise<LatLon | null> {
  const r = await f(
    `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=${encodeURIComponent(address)}`,
    { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(10000) },
  );
  if (!r.ok) return null;
  const d = (await r.json()) as { result?: { addressMatches?: { coordinates?: { x: number; y: number } }[] } };
  const c = d.result?.addressMatches?.[0]?.coordinates;
  return c ? { lat: Number(c.y), lon: Number(c.x) } : null;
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

/**
 * Best pin for one place, trying the most reliable source first. `accept` can reject an answer
 * (e.g. hundreds of km from the rest of the day), in which case the next source is tried.
 */
export async function locate(
  p: { address?: string; map?: string },
  f: Fetch = fetch,
  accept: (ll: LatLon) => boolean = () => true,
): Promise<LatLon | null> {
  const tries: (() => Promise<LatLon | null>)[] = [];
  const addr = p.address ? (JA.test(p.address) ? cleanAddress(p.address) : p.address.trim()) : "";
  if (addr && JA.test(addr)) tries.push(() => gsi(addr, f));
  if (addr && US_ADDRESS.test(addr)) tries.push(() => usCensus(addr, f));
  if (p.map) tries.push(() => nominatim(p.map!, f));
  if (addr) tries.push(() => nominatim(addr, f));
  // UK: the postcode alone pins the street (within ~100 m) when the full address isn't found.
  if (addr && UK_POSTCODE.test(addr) && !JA.test(addr)) tries.push(() => ukPostcode(addr, f));
  if (p.map && JA.test(p.map)) tries.push(() => gsi(p.map!, f));
  for (const t of tries) {
    try {
      const ll = await t();
      if (ll && hasPin(ll) && accept(ll)) return ll;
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
  /** pins already there that sit far from the rest of their day — worth checking by hand */
  suspicious: string[];
}

/** A pin further than this from every other pin of its day (and its hotels) is treated as wrong. */
export const MAX_KM_FROM_DAY = 150;

type Target = { obj: GuideItem | GuideStay | GuidePlace; label: string; query: { address?: string; map?: string }; refs: () => LatLon[] };

const townOf = (dayTitle: string) => dayTitle.split(/→|->|·|&|\/|,/).map((x) => x.trim()).filter(Boolean).pop() ?? "";

/**
 * Adds pins to items, named places and hotels that have something to search for but no pin yet.
 * Flights are skipped (pinned from the airport list). Pins already there are never changed, but
 * ones that look misplaced are reported.
 */
export async function geocodeGuide(g: TripGuide, budgetMs = 240_000, f: Fetch = fetch): Promise<GeocodeReport> {
  const started = Date.now();
  const stayOf = (key?: string) => g.stays.find((s) => s.key === key);
  const pinsOfDay = (i: number): LatLon[] => {
    const d = g.days[i];
    if (!d) return [];
    const items = d.items.filter((x) => x.kind !== "flight");
    const pts: LatLon[] = [...items, ...items.flatMap((x) => x.places ?? [])].filter(hasPin) as LatLon[];
    for (const s of [stayOf(d.stay), i > 0 ? stayOf(g.days[i - 1].stay) : undefined]) if (hasPin(s)) pts.push(s);
    return pts;
  };

  const targets: Target[] = [];
  const report: GeocodeReport = { found: 0, missed: [], remaining: 0, suspicious: [] };
  g.days.forEach((d, i) => {
    for (const it of d.items) {
      if (it.kind === "flight") continue;
      const refs = () => pinsOfDay(i).filter((p) => p !== (it as LatLon));
      for (const x of [it, ...(it.options ?? [])]) {
        if (hasPin(x)) {
          const others = pinsOfDay(i).filter((p) => p !== (x as LatLon));
          if (others.length && others.every((o) => distanceKm(o, x) > MAX_KM_FROM_DAY)) report.suspicious.push(`Day ${d.day}: ${x.title}`);
        } else if (x.address || x.map) targets.push({ obj: x, label: x.title, query: x, refs });
      }
      for (const p of it.places ?? []) {
        if (!hasPin(p)) targets.push({ obj: p, label: `${p.name} (${it.title})`, query: { map: p.map || `${p.name}, ${townOf(d.title)}` }, refs });
      }
    }
  });
  for (const s of g.stays) {
    if (hasPin(s) || !(s.address || s.map)) continue;
    const dayIdx = g.days.map((d, i) => (d.stay === s.key ? i : -1)).filter((i) => i >= 0);
    targets.push({ obj: s, label: s.name, query: s, refs: () => dayIdx.flatMap((i) => pinsOfDay(i)).filter((p) => p !== (s as LatLon)) });
  }

  const cache = new Map<string, LatLon | null>();
  for (const [i, t] of targets.entries()) {
    if (Date.now() - started > budgetMs) {
      report.remaining = targets.length - i;
      break;
    }
    const refs = t.refs();
    const near = (ll: LatLon) => refs.length === 0 || refs.some((r) => distanceKm(r, ll) <= MAX_KM_FROM_DAY);
    const key = `${t.query.address ?? ""}|${t.query.map ?? ""}|${refs.length ? `${refs[0].lat.toFixed(1)},${refs[0].lon.toFixed(1)}` : ""}`;
    if (!cache.has(key)) cache.set(key, await locate(t.query, f, near));
    const ll = cache.get(key);
    if (ll) {
      t.obj.lat = Math.round(ll.lat * 1e6) / 1e6;
      t.obj.lon = Math.round(ll.lon * 1e6) / 1e6;
      report.found++;
    } else report.missed.push(t.label);
  }
  return report;
}
