import type { GuideItem, GuideStay, TripGuide } from "./types";
import { todayIn } from "./dates";

/**
 * "Where are we now, and what's next?" for a trip guide, from the date and time in the trip's
 * time zone. Items carry times like "09:00–14:05", "~11:00", "from 15:00", "Evening" or none at
 * all; untimed items are placed evenly between their timed neighbours so the order is kept.
 */

export interface PlanEntry {
  dayNo: number;
  date: string;
  index: number;
  item: GuideItem;
  /** minutes since midnight on `date` (estimated when the item has no time) */
  start: number;
  /** end in minutes since midnight on `date`; may pass 1440 for overnight items */
  end: number | null;
  estimated: boolean;
}

export type NowPoint =
  | { type: "item"; entry: PlanEntry }
  | { type: "stay"; stay: GuideStay; date: string; dayNo: number; why: "lastNight" | "tonight" };

export interface NowNext {
  phase: "before" | "during" | "after";
  /** days until Day 1 (phase "before") */
  startsIn: number;
  now: NowPoint | null;
  next: PlanEntry | null;
  /** minutes from now until `next` starts */
  nextIn: number | null;
  /** current time in the trip's zone, "HH:MM" */
  clock: string;
  /** tonight's hotel, shown alongside Now in the evening or once the day's last step is under way */
  tonight?: { stay: GuideStay; dayNo: number } | null;
}

/** from this time (trip's zone) the card also shows tonight's hotel */
export const EVENING = 17 * 60;

const WORD_TIMES: [RegExp, number][] = [
  [/morning|早上|上午|朝/i, 9 * 60],
  [/noon|lunch|中午|昼/i, 12 * 60],
  [/afternoon|下午|午後/i, 14 * 60],
  [/evening|傍晚|夕方/i, 18 * 60],
  [/night|晚上|夜/i, 20 * 60],
];

/** Start and end (minutes since midnight) from an item's time text. */
export function parseTimeRange(text?: string): { start: number | null; end: number | null } {
  if (!text) return { start: null, end: null };
  const hits = [...text.matchAll(/(\d{1,2})[:：](\d{2})/g)]
    .map((m) => Number(m[1]) * 60 + Number(m[2]))
    .filter((v) => v < 24 * 60 + 60);
  if (hits.length) {
    const start = hits[0];
    let end = hits.length > 1 ? hits[1] : null;
    if (end !== null && end < start) end += 24 * 60; // "20:05–00:35 (+1)"
    // "by 12:00" is a deadline, not a start: treat it as an end with no fixed start.
    if (/^\s*(by|before|until|截至|之前)\b/i.test(text) && hits.length === 1) return { start: null, end: start };
    return { start, end };
  }
  for (const [re, v] of WORD_TIMES) if (re.test(text)) return { start: v, end: null };
  return { start: null, end: null };
}

/** Every day item in trip order, each with a start time (estimated where missing). */
export function planEntries(guide: TripGuide): PlanEntry[] {
  const out: PlanEntry[] = [];
  const days = [...guide.days].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.day - b.day));
  for (const d of days) {
    const parsed = d.items.map((it) => parseTimeRange(it.time));
    // "by 11:00" (a deadline) is placed an hour before it
    const starts: (number | null)[] = parsed.map((p) => p.start ?? (p.end !== null ? Math.max(0, p.end - 60) : null));
    // keep times in list order: a time earlier than the one before it is ignored
    let last = -1;
    for (let i = 0; i < starts.length; i++) {
      const s = starts[i];
      if (s === null) continue;
      if (s < last) starts[i] = null;
      else last = s;
    }
    const timed = starts.map((s, i) => (s === null ? -1 : i)).filter((i) => i >= 0);
    const est: number[] = new Array(starts.length);
    if (!timed.length) {
      starts.forEach((_, i) => (est[i] = 9 * 60 + 90 * i));
    } else {
      const first = timed[0];
      for (let i = 0; i < first; i++) est[i] = Math.max(0, starts[first]! - 30 * (first - i));
      for (let k = 0; k < timed.length; k++) {
        const a = timed[k];
        const b = timed[k + 1];
        est[a] = starts[a]!;
        if (b === undefined) {
          for (let i = a + 1; i < starts.length; i++) est[i] = Math.min(24 * 60 - 1, est[a] + 60 * (i - a));
        } else {
          const gap = (starts[b]! - starts[a]!) / (b - a);
          for (let i = a + 1; i < b; i++) est[i] = Math.round(starts[a]! + gap * (i - a));
        }
      }
    }
    d.items.forEach((item, index) => {
      const end = parsed[index].end;
      out.push({
        dayNo: d.day,
        date: d.date,
        index,
        item,
        start: est[index],
        end: end !== null && end >= est[index] ? end : null,
        estimated: parsed[index].start === null,
      });
    });
  }
  return out;
}

/** Current date and minutes since midnight in a time zone. */
export function clockIn(tz: string | undefined, now: Date = new Date()): { date: string; minutes: number } {
  const date = todayIn(tz, now);
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz || undefined, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
    const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
    const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
    return { date, minutes: h * 60 + m };
  } catch {
    return { date, minutes: now.getHours() * 60 + now.getMinutes() };
  }
}

const dayMin = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 60_000);
const abs = (e: PlanEntry) => dayMin(e.date) + e.start;
/** how long an item without an end time is treated as still going on */
const OPEN_ENDED = 120;

export const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** `keep` leaves out steps that aren't for the traveller whose plan is being viewed. */
export function nowAndNext(guide: TripGuide, at: Date = new Date(), keep?: (item: GuideItem) => boolean): NowNext {
  const { date, minutes } = clockIn(guide.timezone, at);
  const clock = hhmm(minutes);
  const t = dayMin(date) + minutes;
  const entries = planEntries(guide).filter((e) => !keep || keep(e.item));
  const stayOf = (key?: string) => (key ? guide.stays.find((s) => s.key === key) : undefined);
  const startsIn = Math.round((Date.parse(guide.startDate) - Date.parse(date)) / 86_400_000);
  if (!entries.length) return { phase: date < guide.startDate ? "before" : date > guide.endDate ? "after" : "during", startsIn, now: null, next: null, nextIn: null, clock };

  const nextIdx = entries.findIndex((e) => abs(e) > t);
  const next = nextIdx >= 0 ? entries[nextIdx] : null;
  const nextIn = next ? abs(next) - t : null;
  const prev = nextIdx === 0 ? null : entries[(nextIdx < 0 ? entries.length : nextIdx) - 1];

  if (!prev) return { phase: "before", startsIn: Math.max(0, startsIn), now: null, next, nextIn, clock };

  const prevDay = guide.days.find((d) => d.day === prev.dayNo);
  const isLastOfDay = !entries.some((e) => e.date === prev.date && e.index > prev.index);
  const prevEnd = dayMin(prev.date) + (prev.end ?? prev.start + OPEN_ENDED);

  let now: NowPoint = { type: "item", entry: prev };
  if (isLastOfDay && t > prevEnd) {
    const stay = stayOf(prevDay?.stay);
    if (stay) now = { type: "stay", stay, date: prev.date, dayNo: prev.dayNo, why: prev.date === date ? "tonight" : "lastNight" };
    else if (!next) return { phase: "after", startsIn, now: null, next: null, nextIn: null, clock };
  }
  let tonight: NowNext["tonight"] = null;
  if (now.type === "item" && prev.date === date && prev.item.kind !== "hotel") {
    const stay = stayOf(prevDay?.stay);
    if (stay && (isLastOfDay || minutes >= EVENING)) tonight = { stay, dayNo: prev.dayNo };
  }
  return { phase: next || t <= prevEnd ? "during" : "after", startsIn, now, next, nextIn, clock, tonight };
}

/** Google Maps directions to an item or hotel (from the phone's location), when it has a place. */
export function directionsTo(x: Pick<GuideItem, "lat" | "lon" | "address" | "map" | "places">, mode: "transit" | "walking" | "driving" = "transit"): string | null {
  const base = `https://www.google.com/maps/dir/?api=1&travelmode=${mode}&destination=`;
  if (typeof x.lat === "number" && typeof x.lon === "number") return `${base}${x.lat},${x.lon}`;
  const q = x.map && x.address ? `${x.map} ${x.address}` : (x.address ?? x.map);
  if (q) return base + encodeURIComponent(q);
  const p = x.places?.find((p) => typeof p.lat === "number" && typeof p.lon === "number");
  if (p) return `${base}${p.lat},${p.lon}`;
  const named = x.places?.[0];
  if (named) return base + encodeURIComponent(named.map ?? named.name);
  return null;
}
