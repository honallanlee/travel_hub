/**
 * Map helpers for the trip guide (pure, so they work offline and in tests).
 */
import type { GuideDay, GuideItem, GuideItemKind, GuideStay, TripGuide } from "./types";

export type LatLon = { lat: number; lon: number };

export const hasPin = (x: { lat?: number; lon?: number } | undefined | null): x is { lat: number; lon: number } =>
  !!x && Number.isFinite(x.lat) && Number.isFinite(x.lon) && Math.abs(x.lat!) <= 90 && Math.abs(x.lon!) <= 180 && !(x.lat === 0 && x.lon === 0);

/**
 * Coordinates from "38.26, 140.88" or a Google Maps link
 * (…/@38.26,140.88,17z, …?q=38.26,140.88, …!3d38.26!4d140.88, …?ll=38.26,140.88).
 */
export function parseLatLon(text: string): LatLon | null {
  const s = decodeURIComponent(text.trim());
  const pats = [
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/, // place pin (most precise)
    /[?&](?:q|query|ll|center|destination)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/,
    /^(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)$/,
  ];
  for (const p of pats) {
    const m = p.exec(s);
    if (m) {
      const ll = { lat: Number(m[1]), lon: Number(m[2]) };
      if (hasPin(ll)) return ll;
    }
  }
  return null;
}

export const DAY_COLORS = ["#4338ca", "#0f766e", "#b45309", "#be123c", "#7c3aed", "#0369a1", "#15803d", "#c2410c", "#a21caf", "#1d4ed8", "#4d7c0f", "#9f1239"];
export const dayColor = (day: number) => DAY_COLORS[(day - 1 + DAY_COLORS.length) % DAY_COLORS.length];

export interface MapStop {
  lat: number;
  lon: number;
  /** order within the day (1, 2, 3…), or 0 for the hotel */
  n: number;
  day: number;
  title: string;
  time?: string;
  kind: GuideItemKind;
  hotel?: boolean;
  /** search text for Google Maps */
  query: string;
}

const queryFor = (x: { map?: string; address?: string; title?: string; name?: string }) =>
  [x.map, x.address].filter(Boolean).join(" ") || x.title || x.name || "";

/** The day's stops in order (items with a pin), then that night's hotel. */
export function dayStops(day: GuideDay, stay?: GuideStay): MapStop[] {
  const out: MapStop[] = [];
  let n = 0;
  for (const it of day.items) {
    if (!hasPin(it)) continue;
    const prev = out[out.length - 1];
    // Several rows at the same place (e.g. check in, then dinner at the hotel) share one pin.
    if (prev && Math.abs(prev.lat - it.lat) < 1e-5 && Math.abs(prev.lon - it.lon) < 1e-5) continue;
    out.push({ lat: it.lat, lon: it.lon, n: ++n, day: day.day, title: it.title, time: it.time, kind: it.kind, query: queryFor(it) });
  }
  if (stay && hasPin(stay)) {
    out.push({ lat: stay.lat, lon: stay.lon, n: 0, day: day.day, title: stay.name, kind: "hotel", hotel: true, query: queryFor(stay) });
  }
  return out;
}

/** Every day's stops (for the whole-trip map). */
export function tripStops(g: TripGuide): { day: number; color: string; stops: MapStop[] }[] {
  return g.days.map((d) => ({ day: d.day, color: dayColor(d.day), stops: dayStops(d, g.stays.find((s) => s.key === d.stay)) }));
}

/** Items and hotels that could get a pin (have an address or map search) but don't yet. */
export function missingPins(g: TripGuide): number {
  const items: (GuideItem | GuideStay)[] = [...(g.flights ?? []), ...g.days.flatMap((d) => d.items), ...g.stays];
  return items.filter((x) => !hasPin(x) && (x.address || x.map)).length;
}

export const mapsSearchUrl = (s: { lat: number; lon: number; query?: string }) =>
  s.query
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.query)}`
    : `https://www.google.com/maps/search/?api=1&query=${s.lat},${s.lon}`;

/** Google Maps directions (public transport) between two stops, or from "my location" without an origin. */
export const directionsUrl = (to: LatLon, from?: LatLon, mode: "transit" | "walking" = "transit") =>
  `https://www.google.com/maps/dir/?api=1${from ? `&origin=${from.lat},${from.lon}` : ""}&destination=${to.lat},${to.lon}&travelmode=${mode}`;
