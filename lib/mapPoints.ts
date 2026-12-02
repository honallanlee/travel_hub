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
  let s = text.trim();
  try {
    s = decodeURIComponent(s);
  } catch {}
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

/** Great-circle distance in km. */
export function distanceKm(a: LatLon, b: LatLon): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// ---------------------------------------------------------------------------
// Airports: flights are pinned from this table, never from a search (a flight number or
// "Terminal 2" sends search engines to the wrong country).
// ---------------------------------------------------------------------------

export interface Airport extends LatLon {
  code: string;
  name: string;
}

const A = (code: string, name: string, lat: number, lon: number, ...aliases: string[]) => ({ code, name, lat, lon, aliases });
const AIRPORTS = [
  A("HKG", "Hong Kong International Airport", 22.30889, 113.91444, "hong kong", "香港", "chek lap kok"),
  A("NRT", "Narita International Airport", 35.772, 140.3929, "narita", "成田"),
  A("HND", "Haneda Airport", 35.5494, 139.7798, "haneda", "羽田"),
  A("SDJ", "Sendai Airport", 38.1397, 140.917, "sendai", "仙台"),
  A("KIX", "Kansai International Airport", 34.4347, 135.244, "kansai", "関西", "關西"),
  A("ITM", "Osaka Itami Airport", 34.7855, 135.4382, "itami", "伊丹"),
  A("NGO", "Chubu Centrair Airport", 34.8584, 136.8054, "centrair", "nagoya", "中部", "名古屋"),
  A("CTS", "New Chitose Airport", 42.7752, 141.6923, "chitose", "sapporo", "新千歳", "札幌"),
  A("FUK", "Fukuoka Airport", 33.5859, 130.451, "fukuoka", "福岡"),
  A("OKA", "Naha Airport", 26.1958, 127.6459, "naha", "okinawa", "那覇", "沖縄"),
  A("TPE", "Taoyuan International Airport", 25.0777, 121.2328, "taoyuan", "taipei", "桃園", "台北"),
  A("ICN", "Incheon International Airport", 37.4602, 126.4407, "incheon", "seoul", "仁川", "首爾"),
  A("SIN", "Singapore Changi Airport", 1.3644, 103.9915, "changi", "singapore", "新加坡"),
  A("LHR", "London Heathrow Airport", 51.47, -0.4543, "heathrow", "london", "倫敦"),
  A("LGW", "London Gatwick Airport", 51.1537, -0.1821, "gatwick"),
  A("SFO", "San Francisco International Airport", 37.6213, -122.379, "san francisco", "三藩市"),
  A("OAK", "Oakland International Airport", 37.7126, -122.2197, "oakland"),
  A("LAS", "Harry Reid International Airport", 36.084, -115.1537, "las vegas", "harry reid", "拉斯維加斯"),
  A("LAX", "Los Angeles International Airport", 33.9416, -118.4085, "los angeles", "洛杉磯"),
  A("JFK", "John F. Kennedy International Airport", 40.6413, -73.7781, "new york", "jfk", "紐約"),
  A("SEA", "Seattle–Tacoma International Airport", 47.4502, -122.3088, "seattle"),
  A("YVR", "Vancouver International Airport", 49.1967, -123.1815, "vancouver", "richmond", "溫哥華"),
];

/** Airport named in a piece of text ("HKG", "成田", "Las Vegas", "Hong Kong International Airport"). */
export function findAirport(text: string): Airport | null {
  const s = text.toLowerCase();
  const code = /\b([A-Z]{3})\b/.exec(text)?.[1];
  const byCode = code && AIRPORTS.find((a) => a.code === code);
  if (byCode) return byCode;
  // earliest mention wins ("Oakland / San Francisco" → Oakland)
  let best: { a: (typeof AIRPORTS)[number]; at: number } | null = null;
  for (const a of AIRPORTS)
    for (const alias of [a.name.toLowerCase(), ...a.aliases]) {
      const at = s.indexOf(alias.toLowerCase());
      if (at >= 0 && (!best || at < best.at)) best = { a, at };
    }
  return best?.a ?? null;
}

/** Departure and arrival airports of a flight item, from "A → B" in its title (or detail/map). */
export function flightEnds(it: Pick<GuideItem, "title" | "detail" | "map">): { from: Airport | null; to: Airport | null } {
  const text = [it.title, it.map ?? ""].join(" ");
  const parts = it.title.split(/\s*(?:→|->|⇒|—>)\s*|\s+to\s+/i);
  if (parts.length >= 2) {
    const from = findAirport(parts[0].replace(/^[A-Z0-9]{2}\d{2,4}\s*/, "")) ?? (it.map ? findAirport(it.map) : null);
    const to = findAirport(parts.slice(1).join(" "));
    return { from, to };
  }
  return { from: findAirport(text), to: null };
}

// ---------------------------------------------------------------------------
// Stops
// ---------------------------------------------------------------------------

export const DAY_COLORS = ["#4338ca", "#0f766e", "#b45309", "#be123c", "#7c3aed", "#0369a1", "#15803d", "#c2410c", "#a21caf", "#1d4ed8", "#4d7c0f", "#9f1239"];
export const dayColor = (day: number) => DAY_COLORS[(day - 1 + DAY_COLORS.length) % DAY_COLORS.length];

export type StopRole = "stop" | "hotel" | "start" | "flight-from" | "flight-to";

export interface MapStop {
  lat: number;
  lon: number;
  /** pin number within the day (1, 2, 3…); 0 for hotels and airports */
  n: number;
  day: number;
  title: string;
  /** item this pin belongs to (index in day.items), for numbering the itinerary rows */
  itemIndex?: number;
  time?: string;
  kind: GuideItemKind;
  role: StopRole;
  /** search text for Google Maps */
  query: string;
  address?: string;
  /** e.g. the item an extra place belongs to */
  note?: string;
}

const queryFor = (x: { map?: string; address?: string; title?: string; name?: string }) =>
  [x.map, x.address].filter(Boolean).join(" ") || x.title || x.name || "";

const stayStop = (s: GuideStay, day: number, role: "hotel" | "start"): MapStop | null =>
  hasPin(s) ? { lat: s.lat, lon: s.lon, n: 0, day, title: s.name, kind: "hotel", role, query: queryFor(s), address: s.address } : null;

/**
 * The day's map: last night's hotel (if the day starts somewhere else), the stops in order
 * (each named place of an item gets its own pin), flights as airport pins, then tonight's hotel.
 */
export function dayStops(day: GuideDay, stay?: GuideStay, lastNight?: GuideStay): MapStop[] {
  const out: MapStop[] = [];
  let n = 0;
  if (lastNight && lastNight.key !== stay?.key) {
    const s = stayStop(lastNight, day.day, "start");
    if (s) out.push(s);
  }
  day.items.forEach((it, i) => {
    if (it.kind === "flight") {
      const { from, to } = flightEnds(it);
      const dep = from ?? (hasPin(it) ? { ...it, code: "", name: it.title } : null);
      if (dep) out.push({ lat: dep.lat, lon: dep.lon, n: 0, day: day.day, title: from ? `${from.name} (${from.code})` : it.title, itemIndex: i, time: it.time, kind: "flight", role: "flight-from", query: from?.name ?? queryFor(it), note: it.title });
      if (to) out.push({ lat: to.lat, lon: to.lon, n: 0, day: day.day, title: `${to.name} (${to.code})`, itemIndex: i, kind: "flight", role: "flight-to", query: to.name, note: it.title });
      return;
    }
    if (hasPin(it)) out.push({ lat: it.lat, lon: it.lon, n: ++n, day: day.day, title: it.title, itemIndex: i, time: it.time, kind: it.kind, role: "stop", query: queryFor(it), address: it.address });
    for (const p of it.places ?? []) {
      if (!hasPin(p)) continue;
      out.push({ lat: p.lat, lon: p.lon, n: ++n, day: day.day, title: p.name, itemIndex: i, time: it.time, kind: it.kind, role: "stop", query: p.map || p.name, note: it.title });
    }
  });
  if (stay) {
    const s = stayStop(stay, day.day, "hotel");
    if (s) out.push(s);
  }
  return out;
}

/** Every day's stops (for the whole-trip map). */
export function tripStops(g: TripGuide): { day: number; color: string; stops: MapStop[] }[] {
  const stayOf = (key?: string) => g.stays.find((s) => s.key === key);
  // On the whole-trip map each hotel is shown once, and "start" pins are left out (they are the
  // previous day's hotel, already on the map).
  const seen = new Set<string>();
  return g.days.map((d) => ({
    day: d.day,
    color: dayColor(d.day),
    stops: dayStops(d, stayOf(d.stay)).filter((s) => {
      if (s.role !== "hotel") return true;
      const k = `${s.lat},${s.lon}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }),
  }));
}

/**
 * Which stops the map should zoom to. Far-away flight ends (the other end of a long-haul
 * flight) are still drawn, but don't zoom the day out to a whole continent.
 */
export function boundsStops(stops: MapStop[], maxKm = 400, startKm = 25): MapStop[] {
  const ground = stops.filter((s) => s.role === "stop" || s.role === "hotel");
  if (ground.length === 0) return stops;
  return stops.filter((s) => {
    if (s.role === "stop" || s.role === "hotel") return true;
    // Last night's hotel only sets the zoom when it's nearby (not on a day that moves town).
    if (s.role === "start") return ground.some((g) => distanceKm(g, s) <= startKm);
    return ground.some((g) => distanceKm(g, s) <= maxKm);
  });
}

/** A day worth a map: at least one stop or flight (a hotel alone isn't). */
export const hasDayMap = (stops: MapStop[]) => stops.some((s) => s.role === "stop" || s.role.startsWith("flight"));

/** Points of a curved flight path (for drawing; ground legs get no line). */
export function arc(a: LatLon, b: LatLon, steps = 32): [number, number][] {
  const mid = { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 };
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  const bend = 0.18;
  const ctrl = { lat: mid.lat + dx * bend, lon: mid.lon - dy * bend };
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    pts.push([u * u * a.lat + 2 * u * t * ctrl.lat + t * t * b.lat, u * u * a.lon + 2 * u * t * ctrl.lon + t * t * b.lon]);
  }
  return pts;
}

/** Places that could get a pin (address or map search, or a named extra place) but don't yet. */
export function missingPins(g: TripGuide): number {
  const items = g.days.flatMap((d) => d.items).filter((x) => x.kind !== "flight");
  const places = items.flatMap((it) => it.places ?? []).filter((p) => !hasPin(p));
  const rest: (GuideItem | GuideStay)[] = [...items, ...g.stays];
  return rest.filter((x) => !hasPin(x) && (x.address || x.map)).length + places.length;
}

export const mapsSearchUrl = (s: { lat: number; lon: number; query?: string }) =>
  s.query
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(s.query)}`
    : `https://www.google.com/maps/search/?api=1&query=${s.lat},${s.lon}`;

/** Google Maps directions (public transport) between two stops, or from "my location" without an origin. */
export const directionsUrl = (to: LatLon, from?: LatLon, mode: "transit" | "walking" = "transit") =>
  `https://www.google.com/maps/dir/?api=1${from ? `&origin=${from.lat},${from.lon}` : ""}&destination=${to.lat},${to.lon}&travelmode=${mode}`;
