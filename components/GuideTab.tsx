"use client";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  BedDouble,
  Bus,
  Car,
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Sun,
  Download,
  ExternalLink,
  Footprints,
  Info,
  Lock,
  MapPin,
  Navigation,
  Radio,
  ListOrdered,
  Pencil,
  Phone,
  Plane,
  Plus,
  StickyNote,
  Ticket,
  TrainFront,
  Trash2,
  Users,
  UtensilsCrossed,
  X,
  type LucideIcon,
} from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/client";
import { downloadFile } from "@/lib/client";
import { useT } from "@/lib/i18n";
import type { GuideDay, GuideItem, GuideItemKind, GuideLink, GuideStay, GuideWeather, Participant, TripGuide } from "@/lib/types";
import { isFor, parseWho } from "@/lib/who";
import { weatherCategory, weatherForDay, type DayWeather, type LiveDay, type LiveWeather } from "@/lib/weather";
import { todayIn } from "@/lib/dates";
import { directionsTo, hhmm, nowAndNext, type NowNext, type PlanEntry } from "@/lib/nowNext";
import { countryCodeForTimezone, telE164 } from "@/lib/phone";
import LinkCheck from "./LinkCheck";
import FindPins from "./FindPins";
import TripMap, { MapLegend } from "./TripMap";
import { useDesktop } from "@/lib/useDesktop";
import { dayColor, dayStops, hasDayMap, mapsSearchUrl, missingPins, tripStops, type MapStop } from "@/lib/mapPoints";
import GuideEditor, { editGuide, isRedacted, itemList, type GuideTarget } from "./GuideEditor";
import { Avatar, Button, Card, cx, SectionTitle } from "./ui";

type Person = Pick<Participant, "id" | "name" | "avatar_media_id">;
/** The trip's travellers, and whose plan is being viewed (null = everyone). */
const PeopleCtx = createContext<{ people: Person[]; me: Person | null }>({ people: [], me: null });

const KIND: Record<GuideItemKind, { icon: LucideIcon; cls: string }> = {
  flight: { icon: Plane, cls: "bg-sky-50 text-sky-700" },
  train: { icon: TrainFront, cls: "bg-teal-50 text-teal-700" },
  bus: { icon: Bus, cls: "bg-emerald-50 text-emerald-700" },
  walk: { icon: Footprints, cls: "bg-stone-100 text-stone-600" },
  car: { icon: Car, cls: "bg-stone-100 text-stone-700" },
  meal: { icon: UtensilsCrossed, cls: "bg-amber-50 text-amber-700" },
  activity: { icon: Ticket, cls: "bg-violet-50 text-violet-700" },
  hotel: { icon: BedDouble, cls: "bg-rose-50 text-rose-700" },
  note: { icon: StickyNote, cls: "bg-stone-100 text-stone-600" },
};

const yen = (n: number) => `¥${n.toLocaleString("en-US")}`;
const mapsUrl = (q: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
/** Trip's country calling code, from the guide's time zone (set once when the guide loads). */
let tripCountryCode = "81";
const telUrl = (p: string) => `tel:${telE164(p, tripCountryCode)}`;
const deg = (n: number | null) => (n === null ? "–" : `${n}°`);

/** Today's date (YYYY-MM-DD) in the trip's time zone. */

type Section = "days" | "map" | "stays" | "prep";

const WX_ICON: Record<ReturnType<typeof weatherCategory>, LucideIcon> = {
  sun: Sun,
  partly: CloudSun,
  cloud: Cloud,
  fog: CloudFog,
  rain: CloudRain,
  snow: CloudSnow,
  storm: CloudLightning,
};

/**
 * Live forecasts / recorded weather for the guide's places (those with coordinates), fetched
 * once per visit via /api/weather and kept on the device for offline use.
 */
function useLiveWeather(guide: TripGuide): LiveWeather | null {
  const places = (guide.weather?.places ?? []).filter((p) => typeof p.lat === "number" && typeof p.lon === "number");
  const key = `tms:wx:${guide.startDate}:${places.map((p) => p.name).join(",")}`;
  const [live, setLive] = useState<LiveWeather | null>(null);
  useEffect(() => {
    if (!places.length) return;
    try {
      const cached = localStorage.getItem(key);
      if (cached) setLive(JSON.parse(cached));
    } catch {}
    const qs = new URLSearchParams({
      lat: places.map((p) => p.lat).join(","),
      lon: places.map((p) => p.lon).join(","),
      start: guide.startDate,
      end: guide.endDate,
      tz: guide.timezone || "Asia/Tokyo",
    });
    api<{ today: string; available: boolean; places: { days: LiveDay[] }[] }>(`/api/weather?${qs}`)
      .then((r) => {
        const byPlace: LiveWeather["byPlace"] = {};
        r.places.forEach((p, i) => (byPlace[places[i].name] = Object.fromEntries(p.days.map((d) => [d.date, d]))));
        const next = { today: r.today, available: r.available, byPlace };
        setLive(next);
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {}
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, guide.endDate]);
  return live;
}
type Fmt = (d: string, o: Intl.DateTimeFormatOptions) => string;

/** Edit actions handed down to rows while the Treasurer is editing. */
interface EditCtx {
  open: (t: GuideTarget) => void;
  /** apply a change and save immediately (delete / reorder) */
  apply: (fn: (g: TripGuide) => void, confirmText?: string) => void;
}

export default function GuideTab({
  tripId,
  guide,
  unlocked,
  canEdit,
  onSave,
  onRefresh,
  people = [],
  planFor = null,
  onPlanFor,
}: {
  people?: Person[];
  /** traveller whose plan to follow (set in the trip menu); null shows everyone's */
  planFor?: string | null;
  onPlanFor?: (id: string | null) => void;
  tripId: string;
  /** reload the guide (after map pins were added on the server) */
  onRefresh?: () => void;
  guide: TripGuide;
  unlocked: boolean;
  canEdit: boolean;
  onSave: (next: TripGuide) => Promise<boolean>;
}) {
  const { t, locale } = useT();
  tripCountryCode = countryCodeForTimezone(guide.timezone);
  const today = todayIn(guide.timezone);
  const todayDay = guide.days.find((d) => d.date === today)?.day;
  const [section, setSection] = useState<Section>("days");
  const [day, setDay] = useState<number>(todayDay ?? guide.days[0]?.day ?? 1);
  const [editing, setEditing] = useState(false);
  const [target, setTarget] = useState<GuideTarget | null>(null);
  const live = useLiveWeather(guide);
  const me = people.find((p) => p.id === planFor) ?? null;
  const peopleCtx = useMemo(() => ({ people, me }), [people, me]);
  const nn = useNowNext(guide, peopleCtx.me ? (it) => isFor(it.who, people, peopleCtx.me!.id) : undefined, peopleCtx.me?.id);
  /** item to scroll to and flash after "Show in itinerary" */
  const [focus, setFocus] = useState<{ day: number; index: number; at: number } | null>(null);
  const goTo = (dayNo: number, index?: number) => {
    setSection("days");
    setDay(dayNo);
    if (index !== undefined) setFocus({ day: dayNo, index, at: Date.now() });
  };

  useEffect(() => {
    try {
      const s = sessionStorage.getItem("tms:guide-section") as Section | null;
      if (s) setSection(s);
    } catch {}
  }, []);
  useEffect(() => {
    if (!canEdit) setEditing(false);
  }, [canEdit]);
  const pickSection = (s: Section) => {
    setSection(s);
    try {
      sessionStorage.setItem("tms:guide-section", s);
    } catch {}
  };

  const redacted = isRedacted(guide);
  const ctx: EditCtx | null =
    editing && !redacted
      ? {
          open: setTarget,
          apply: (fn, confirmText) => {
            if (confirmText && !confirm(confirmText)) return;
            onSave(editGuide(guide, fn));
          },
        }
      : null;

  const fmt: Fmt = (date, opts) => new Date(`${date}T00:00:00Z`).toLocaleDateString(locale, { ...opts, timeZone: "UTC" });
  const daysUntil = Math.round((Date.parse(guide.startDate) - Date.parse(today)) / 86_400_000);
  const status =
    todayDay !== undefined
      ? t("Today is Day {n} of {total}", { n: todayDay, total: guide.days.length })
      : daysUntil > 0
        ? t("Starts in {n} days", { n: daysUntil })
        : today > guide.endDate
          ? t("Trip finished")
          : "";

  const dayIndex = Math.max(0, guide.days.findIndex((d) => d.day === day));
  const current = guide.days[dayIndex];
  const stayFor = (key?: string) => guide.stays.find((s) => s.key === key);

  return (
    <PeopleCtx.Provider value={peopleCtx}>
    <div>
      <Card className="overflow-hidden">
        <div className="bg-gradient-to-br from-indigo-700 to-sky-800 p-4 text-white">
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-medium uppercase tracking-wider text-sky-100">{t("Trip guide")}</p>
            {canEdit && (
              <button
                onClick={() => setEditing((e) => !e)}
                className="-mr-1 -mt-1 inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-1 text-xs font-semibold"
                aria-pressed={editing}
              >
                {editing ? <X className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
                {editing ? t("Done") : t("Edit guide")}
              </button>
            )}
          </div>
          <h2 className="mt-0.5 text-xl font-bold leading-snug">{guide.title}</h2>
          {guide.subtitle && <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-sky-100 lg:line-clamp-none" title={guide.subtitle}>{guide.subtitle}</p>}
          <p className="mt-2 text-sm font-semibold">
            {fmt(guide.startDate, { day: "numeric", month: "short" })} – {fmt(guide.endDate, { day: "numeric", month: "short", year: "numeric" })}
            {status && <span className="ml-2 inline-block whitespace-nowrap rounded-full bg-white/15 px-2 py-0.5 text-xs font-medium">{status}</span>}
          </p>
        </div>
        {editing && (
          <div className="space-y-2 border-b border-line bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {redacted ? (
              <p>{t("Reloading the full guide for editing…")}</p>
            ) : (
              <p>{t("Editing: changes save immediately and everyone sees them. Use ✏️ to edit, 🗑 to delete, ↑↓ to reorder.")}</p>
            )}
            <Button
              variant="secondary"
              className="w-full py-1.5 text-xs"
              onClick={() =>
                downloadFile(`trip-guide-${guide.startDate}.json`, JSON.stringify(guide, null, 2), "application/json")
              }
            >
              <Download className="h-3.5 w-3.5" /> {t("Download guide backup (.json)")}
            </Button>
            <LinkCheck tripId={tripId} />
            <FindPins tripId={tripId} missing={missingPins(guide)} onDone={onRefresh} />
          </div>
        )}
        <div className="grid grid-cols-4 gap-1 p-1.5" role="tablist" aria-label={t("Trip guide")}>
          {(
            [
              ["days", "Itinerary"],
              ["map", "Map"],
              ["stays", "Hotels"],
              ["prep", "Before you go"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={section === id}
              onClick={() => pickSection(id)}
              className={cx("rounded-lg py-2 text-xs font-semibold", section === id ? "bg-indigo-50 text-indigo-800" : "text-ink-3")}
            >
              {t(label)}
            </button>
          ))}
        </div>
      </Card>

      {section === "days" && current && (
        <>
          {me && (
            <div className="mt-3 flex items-center gap-2 rounded-full bg-indigo-50 py-1 pl-1 pr-1 text-xs text-indigo-900 ring-1 ring-indigo-200">
              <Avatar person={me} size={24} className="ring-0" />
              <span className="min-w-0 flex-1 truncate font-semibold">{t("Showing {name}'s plan", { name: me.name })}</span>
              {onPlanFor && (
                <button onClick={() => onPlanFor(null)} className="shrink-0 rounded-full bg-surface px-2.5 py-1 font-semibold text-indigo-700 ring-1 ring-indigo-200">
                  {t("Show all")}
                </button>
              )}
            </div>
          )}
          <NowNextCard nn={nn} guide={guide} fmt={fmt} onGo={goTo} onStays={() => pickSection("stays")} />
          <div className="-mx-3 mt-3 overflow-x-auto px-3 pb-1">
            <div className="flex gap-1.5">
              {guide.days.map((d) => (
                <button
                  key={d.day}
                  onClick={() => setDay(d.day)}
                  className={cx(
                    "flex w-14 shrink-0 flex-col items-center rounded-xl py-1.5 ring-1 transition",
                    d.day === day ? "bg-indigo-700 text-white ring-indigo-700" : "bg-surface text-ink-2 ring-line",
                  )}
                  aria-pressed={d.day === day}
                  aria-label={t("Day {n}", { n: d.day })}
                >
                  <span className="text-[10px] font-semibold uppercase opacity-80">{t("Day {n}", { n: d.day })}</span>
                  <span className="text-sm font-bold">{fmt(d.date, { day: "numeric" })}</span>
                  <span className="text-[10px] opacity-80">{fmt(d.date, { weekday: "short" })}</span>
                  <MiniWeather w={weatherForDay(guide.weather, live, d.date, d.weatherPlaces ?? [])[0]} />
                  {d.date === today && <span className="mt-0.5 h-1 w-1 rounded-full bg-current" />}
                </button>
              ))}
            </div>
          </div>
          <DayView
            day={current}
            dayIndex={dayIndex}
            stay={stayFor(current.stay)}
            lastNight={dayIndex > 0 ? stayFor(guide.days[dayIndex - 1].stay) : undefined}
            weather={guide.weather}
            live={live}
            unlocked={unlocked}
            fmt={fmt}
            ctx={ctx}
            onStay={() => pickSection("stays")}
            nowIndex={nn.now?.type === "item" && nn.now.entry.dayNo === current.day ? nn.now.entry.index : undefined}
            nextIndex={nn.next?.dayNo === current.day ? nn.next.index : undefined}
            focus={focus?.day === current.day ? focus : null}
          />
        </>
      )}

      {section === "map" && <WholeTripMap guide={guide} fmt={fmt} today={today} />}

      {section === "stays" && (
        <>
          <SectionTitle
            action={
              ctx && (
                <AddButton onClick={() => ctx.open({ kind: "newStay" })} label={t("Add hotel")} />
              )
            }
          >
            {t("Hotels")}
          </SectionTitle>
          <div className="space-y-2 lg:grid lg:grid-cols-2 lg:items-start lg:gap-3 lg:space-y-0">
            {guide.stays.map((s, i) => (
              <StayCard
                key={s.key}
                stay={s}
                unlocked={unlocked}
                fmt={fmt}
                controls={
                  ctx && (
                    <RowControls
                      onEdit={() => ctx.open({ kind: "stay", index: i })}
                      onDelete={() =>
                        ctx.apply((g) => {
                          g.stays.splice(i, 1);
                          for (const d of g.days) if (d.stay === s.key) d.stay = undefined;
                        }, t('Delete "{name}"?', { name: s.name }))
                      }
                    />
                  )
                }
              />
            ))}
          </div>
        </>
      )}

      {section === "prep" && (
        <>
          {(guide.flights?.length || ctx) && (
            <>
              <SectionTitle action={ctx && <AddButton onClick={() => ctx.open({ kind: "newItem", list: "flights" })} label={t("Add item")} />}>
                {t("Flight details")}
              </SectionTitle>
              {guide.flights && guide.flights.length > 0 && (
                <Card className="divide-y divide-line">
                  {guide.flights.map((f, i) => (
                    <ItemRow key={i} item={f} unlocked={unlocked} ctx={ctx} list="flights" index={i} count={guide.flights!.length} />
                  ))}
                </Card>
              )}
            </>
          )}

          {(guide.weather || ctx) && (
            <>
              <SectionTitle action={ctx && <SmallEdit onClick={() => ctx.open({ kind: "weather" })} />}>
                {guide.weather?.title ?? t("Weather")}
              </SectionTitle>
              {guide.weather && <WeatherTable weather={guide.weather} fmt={fmt} today={today} />}
            </>
          )}

          {guide.notes.map((n, i) => (
            <div key={i}>
              <SectionTitle
                action={
                  ctx && (
                    <RowControls
                      compact
                      onEdit={() => ctx.open({ kind: "note", index: i })}
                      onDelete={() => ctx.apply((g) => void g.notes.splice(i, 1), t('Delete "{name}"?', { name: n.title }))}
                      onUp={i > 0 ? () => ctx.apply((g) => void g.notes.splice(i - 1, 0, ...g.notes.splice(i, 1))) : undefined}
                      onDown={i < guide.notes.length - 1 ? () => ctx.apply((g) => void g.notes.splice(i + 1, 0, ...g.notes.splice(i, 1))) : undefined}
                    />
                  )
                }
              >
                {n.title}
              </SectionTitle>
              <Card className="space-y-2 p-3 text-sm leading-relaxed">
                {n.lines.map((l, j) => (
                  <p key={j} className="flex gap-2">
                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400" />
                    <span>{l}</span>
                  </p>
                ))}
                {n.table && (
                  <table className="w-full text-xs">
                    <tbody>
                      {n.table.map(([k, v]) => (
                        <tr key={k} className="border-t border-line">
                          <td className="py-1.5 pr-2 text-ink-3">{k}</td>
                          <td className="py-1.5 font-medium">{v}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {n.links && <Links links={n.links} />}
              </Card>
            </div>
          ))}
          {ctx && (
            <Button variant="secondary" className="mt-4 w-full" onClick={() => ctx.open({ kind: "newNote" })}>
              <Plus className="h-4 w-4" /> {t("Add section")}
            </Button>
          )}
        </>
      )}

      {target && <GuideEditor guide={guide} target={target} onCancel={() => setTarget(null)} onSave={onSave} />}
    </div>
    </PeopleCtx.Provider>
  );
}

// ---------------------------------------------------------------------------

function DayView({
  day,
  dayIndex,
  stay,
  lastNight,
  weather,
  live,
  unlocked,
  fmt,
  ctx,
  onStay,
  nowIndex,
  nextIndex,
  focus,
}: {
  nowIndex?: number;
  nextIndex?: number;
  focus: { index: number; at: number } | null;
  day: GuideDay;
  dayIndex: number;
  stay?: GuideStay;
  lastNight?: GuideStay;
  weather?: GuideWeather;
  live: LiveWeather | null;
  unlocked: boolean;
  fmt: Fmt;
  ctx: EditCtx | null;
  onStay: () => void;
}) {
  const { t } = useT();
  const dayCost = useMemo(() => day.items.reduce((a, i) => a + (i.cost && !i.who ? i.cost : 0), 0), [day.items]);
  // Pin numbers per itinerary row, matching the numbers on the day map.
  const pinNos = useMemo(() => {
    const m = new Map<number, number[]>();
    for (const s of dayStops(day, stay, lastNight)) if (s.role === "stop" && s.itemIndex !== undefined) m.set(s.itemIndex, [...(m.get(s.itemIndex) ?? []), s.n]);
    return m;
  }, [day, stay, lastNight]);
  const forecast = weatherForDay(weather, live, day.date, day.weatherPlaces ?? []);
  const desktop = useDesktop();
  // map focus from a tapped pin number; on phones it also opens the full-screen map
  const [mapFocus, setMapFocus] = useState<{ n: number; at: number } | null>(null);
  const [fullMap, setFullMap] = useState(false);
  const showPin = (n: number) => {
    setMapFocus({ n, at: Date.now() });
    if (!desktop) setFullMap(true);
  };
  const listRef = useRef<HTMLDivElement>(null);
  const [flash, setFlash] = useState<number | null>(null);
  useEffect(() => {
    if (!focus) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-item="${focus.index}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setFlash(focus.index);
    const id = setTimeout(() => setFlash(null), 1800);
    return () => clearTimeout(id);
  }, [focus]);
  const side = (
    <>
      {forecast.length > 0 && (
        <div className={cx("mb-2 grid gap-1.5", forecast.length > 1 && "grid-cols-2 lg:grid-cols-1")}>
          {forecast.map((w) => (
            <WeatherCard key={w.place} w={w} compact={forecast.length > 1 && !desktop} />
          ))}
        </div>
      )}
      <DayMap
        day={day}
        stay={stay}
        lastNight={lastNight}
        desktop={desktop}
        focus={mapFocus}
        full={fullMap}
        onFull={(open) => {
          setFullMap(open);
          if (!open) setMapFocus(null);
        }}
      />
    </>
  );

  return (
    // Desktop: the day's plan on the left; weather and the map stay in view on the right.
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:gap-6 xl:grid-cols-[minmax(0,1fr)_30rem]">
    <div>
      <div className="mb-2 mt-4 flex items-start justify-between gap-2 px-1">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-ink-3">
            {t("Day {n}", { n: day.day })} · {fmt(day.date, { weekday: "long", day: "numeric", month: "long" })}
          </p>
          <h3 className="text-lg font-bold leading-snug">{day.title}</h3>
          {dayCost > 0 && <p className="text-xs text-ink-3">{t("Planned fares & tickets ≈ {amount} per person", { amount: yen(dayCost) })}</p>}
        </div>
        {ctx && <SmallEdit onClick={() => ctx.open({ kind: "day", index: dayIndex })} />}
      </div>

      {!desktop && side}

      <div ref={listRef}>
      <Card className="divide-y divide-line">
        {day.items.map((it, i) => (
          <div
            key={i}
            data-item={i}
            className={cx(
              "scroll-mt-24 transition-colors duration-700",
              i === nowIndex && "bg-emerald-50/60 shadow-[inset_3px_0_0_var(--color-emerald-500)]",
              i === nextIndex && i !== nowIndex && "shadow-[inset_3px_0_0_var(--color-indigo-400)]",
              flash === i && "bg-amber-100",
            )}
          >
            {(i === nowIndex || i === nextIndex) && (
              <p className={cx("px-3 pt-2 text-[10px] font-bold uppercase tracking-wider", i === nowIndex ? "text-emerald-700" : "text-indigo-700")}>
                {i === nowIndex ? t("Now") : t("Up next")}
              </p>
            )}
            <ItemRow item={it} unlocked={unlocked} ctx={ctx} list={day.day} index={i} count={day.items.length} pins={pinNos.get(i)} color={dayColor(day.day)} onPin={showPin} />
          </div>
        ))}
        {day.items.length === 0 && <p className="p-4 text-center text-sm text-ink-3">{t("Nothing planned yet.")}</p>}
      </Card>
      </div>
      {ctx && (
        <Button variant="secondary" className="mt-2 w-full" onClick={() => ctx.open({ kind: "newItem", list: day.day })}>
          <Plus className="h-4 w-4" /> {t("Add item")}
        </Button>
      )}
      {stay ? (
        <button onClick={onStay} className="mt-3 flex w-full items-center gap-3 rounded-2xl bg-rose-50 p-3 text-left ring-1 ring-rose-200">
          <BedDouble className="h-5 w-5 shrink-0 text-rose-700" />
          <span className="min-w-0 flex-1">
            <span className="block text-xs text-rose-900/70">
              {t("Tonight")}
              {stay.who ? ` · ${stay.who}` : ""}
            </span>
            <span className="block truncate text-sm font-semibold text-rose-950">{stay.name}</span>
          </span>
        </button>
      ) : (
        <p className="mt-3 px-1 text-xs text-ink-3">{t("No hotel tonight")}</p>
      )}
    </div>
    {desktop && <aside className="lg:sticky lg:top-24 lg:mt-4">{side}</aside>}
    </div>
  );
}

function ItemRow({
  item,
  unlocked,
  nested,
  ctx,
  list,
  index,
  count,
  option,
  pins,
  color,
  onPin,
}: {
  item: GuideItem;
  /** numbers of this item's pins on the day map */
  pins?: number[];
  /** show this pin on the map */
  onPin?: (n: number) => void;
  color?: string;
  unlocked: boolean;
  nested?: boolean;
  ctx?: EditCtx | null;
  list?: "flights" | number;
  index?: number;
  count?: number;
  option?: number;
}) {
  const { t } = useT();
  const { people, me } = useContext(PeopleCtx);
  const notMine = !!me && !isFor(item.who, people, me.id);
  const k = KIND[item.kind] ?? KIND.note;
  const Icon = k.icon;
  const canEdit = ctx && list !== undefined && index !== undefined;
  const move = (dir: -1 | 1) =>
    ctx!.apply((g) => {
      const arr = itemList(g, list!);
      arr.splice(index! + dir, 0, ...arr.splice(index!, 1));
    });

  return (
    <div className={cx("flex gap-3", nested ? "py-2" : "px-3 py-3", notMine && "opacity-45")}>
      <div className={cx("grid shrink-0 place-items-center rounded-xl", nested ? "h-7 w-7" : "h-9 w-9", k.cls)}>
        <Icon className={nested ? "h-3.5 w-3.5" : "h-4 w-4"} aria-hidden />
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            {notMine && <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-3">{t("Not in {name}'s plan", { name: me!.name })}</p>}
            {item.time && <p className="tabular text-xs font-semibold text-indigo-700">{item.time}</p>}
            <p className={cx("font-semibold leading-snug", nested ? "text-xs" : "text-sm")}>
              {pins?.map((n) =>
                onPin ? (
                  <button
                    key={n}
                    type="button"
                    onClick={() => onPin(n)}
                    className="relative mr-1 inline-grid h-5 min-w-5 place-items-center rounded-full px-1 align-[1px] text-[11px] font-bold text-white shadow-sm after:absolute after:-inset-2 after:content-['']"
                    style={{ background: color }}
                    title={t("Show pin {n} on the map", { n })}
                    aria-label={t("Show pin {n} on the map", { n })}
                  >
                    {n}
                  </button>
                ) : (
                  <span
                    key={n}
                    className="mr-1 inline-grid h-4 min-w-4 place-items-center rounded-full px-1 align-[1px] text-[10px] font-bold text-white"
                    style={{ background: color }}
                    title={t("Pin {n} on the map", { n })}
                  >
                    {n}
                  </span>
                ),
              )}
              {item.title}
            </p>
            {item.places && item.places.length > 0 && (
              <p className="text-[11px] text-ink-3">📍 {item.places.map((p) => p.name).join(" · ")}</p>
            )}
          </div>
          {canEdit && (
            <RowControls
              compact
              onEdit={() => ctx!.open({ kind: "item", list: list!, index: index!, option })}
              onDelete={() =>
                ctx!.apply((g) => {
                  const arr = itemList(g, list!);
                  if (option === undefined) arr.splice(index!, 1);
                  else arr[index!].options!.splice(option, 1);
                }, t('Delete "{name}"?', { name: item.title }))
              }
              onUp={option === undefined && index! > 0 ? () => move(-1) : undefined}
              onDown={option === undefined && count !== undefined && index! < count - 1 ? () => move(1) : undefined}
            />
          )}
        </div>
        {item.who && <WhoChips who={item.who} />}
        {item.detail && <p className="text-xs leading-relaxed text-ink-2">{item.detail}</p>}
        {(item.duration || item.cost) && (
          <p className="tabular text-xs text-ink-3">{[item.duration, item.cost ? yen(item.cost) : null].filter(Boolean).join(" · ")}</p>
        )}
        {item.alert && (
          <p className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-2 py-1.5 text-xs font-medium text-amber-900">
            <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" /> {item.alert}
          </p>
        )}
        {item.notes?.map((n, i) => (
          <p key={i} className="flex gap-1.5 text-xs text-ink-2">
            <Info className="mt-px h-3.5 w-3.5 shrink-0 text-ink-3" /> {n}
          </p>
        ))}
        <Contact address={item.address} map={item.map} />
        <Links
          links={item.links ?? []}
          directions={item.kind !== "flight" && item.kind !== "note" ? directionsTo(item) : null}
          map={!item.address ? item.map : undefined}
          phone={item.phone}
        />
        <Private lines={item.private} has={item.hasPrivate} unlocked={unlocked} />
        {item.options && item.options.length > 0 && (
          <Options
            count={item.options.length}
            startOpen={!!ctx || (notMine && item.options.some((o) => isFor(o.who, people, me!.id)))}
          >
            {item.options.map((o, i) => (
              <ItemRow key={i} item={o} unlocked={unlocked} nested ctx={ctx} list={list} index={index} option={i} />
            ))}
          </Options>
        )}
      </div>
    </div>
  );
}

function StayCard({ stay, unlocked, fmt, controls }: { stay: GuideStay; unlocked: boolean; fmt: Fmt; controls?: ReactNode }) {
  const { t } = useT();
  return (
    <Card className="space-y-1.5 p-3">
      <div className="flex items-start gap-3">
        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-rose-50 text-rose-700">
          <BedDouble className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold leading-snug">{stay.name}</p>
          <p className="text-xs text-ink-3">
            {t(stay.nights.length === 1 ? "{n} night" : "{n} nights", { n: stay.nights.length })}:{" "}
            {stay.nights.map((n) => fmt(n, { day: "numeric", month: "short", weekday: "short" })).join(" · ")}
          </p>
          {stay.who && <WhoChips who={stay.who} className="mt-1" />}
        </div>
        {controls}
      </div>
      {(stay.checkIn || stay.checkOut) && (
        <p className="text-xs text-ink-2">
          {[stay.checkIn && t("Check-in {time}", { time: stay.checkIn }), stay.checkOut && t("Check-out {time}", { time: stay.checkOut })]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {stay.rooms && stay.rooms.length > 0 && (
        <div className="rounded-lg bg-stone-50 px-2 py-1.5">
          <p className="mb-0.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-ink-3">
            <Users className="h-3 w-3" /> {t("Rooms")}
          </p>
          {stay.rooms.map((r, i) => (
            <p key={i} className="text-xs text-ink-2">
              {r}
            </p>
          ))}
        </div>
      )}
      {stay.notes?.map((n, i) => (
        <p key={i} className="flex gap-1.5 text-xs text-ink-2">
          <Info className="mt-px h-3.5 w-3.5 shrink-0 text-ink-3" /> {n}
        </p>
      ))}
      <Contact address={stay.address} map={stay.map} />
      <Links links={stay.links ?? []} directions={directionsTo(stay)} map={!stay.address ? stay.map : undefined} phone={stay.phone} />
      <Private lines={stay.private} has={stay.hasPrivate} unlocked={unlocked} />
    </Card>
  );
}

function WeatherTable({ weather, fmt, today }: { weather: GuideWeather; fmt: Fmt; today: string }) {
  const { t } = useT();
  return (
    <Card className="overflow-hidden">
      {weather.note && <p className="border-b border-line px-3 py-2 text-xs text-ink-2">{weather.note}</p>}
      <div className="overflow-x-auto">
        <table className="w-max min-w-full text-xs">
          <thead>
            <tr className="bg-stone-50 text-ink-3">
              <th className="sticky left-0 z-10 bg-stone-50 px-2 py-1.5 text-left font-medium">{t("°C high / low")}</th>
              {weather.dates.map((d) => (
                <th key={d} className={cx("px-2 py-1.5 text-center font-medium", d === today && "text-indigo-700")}>
                  {fmt(d, { day: "numeric", month: "numeric" })}
                  <br />
                  {fmt(d, { weekday: "short" })}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weather.places.map((p) => (
              <tr key={p.name} className="border-t border-line">
                <td className="sticky left-0 z-10 bg-surface px-2 py-1.5 font-semibold">{p.name}</td>
                {p.days.map((w, i) => (
                  <td key={i} className="px-2 py-1.5 text-center">
                    <span className="tabular block font-medium">
                      {deg(w.hi)}/{deg(w.lo)}
                    </span>
                    <span className="block text-[10px] text-ink-3">{w.text}</span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/** The address, for showing a taxi driver; tapping it opens Google Maps. */
function Contact({ address, map }: { address?: string; map?: string }) {
  if (!address) return null;
  return (
    <a
      href={mapsUrl(map ? `${map} ${address}` : address)}
      target="_blank"
      rel="noreferrer"
      className="flex items-start gap-1.5 text-xs text-ink-2 underline-offset-2 hover:underline"
    >
      <MapPin className="mt-px h-3.5 w-3.5 shrink-0 text-ink-3" /> {address}
    </a>
  );
}

const CHIP = "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold";

/** One row of tap targets: directions, map, call, then the item's own links. */
function Links({ links, directions, map, phone }: { links: GuideLink[]; directions?: string | null; map?: string; phone?: string }) {
  const { t } = useT();
  if (!links.length && !directions && !map && !phone) return null;
  return (
    <div className="flex flex-wrap gap-1.5 pt-0.5">
      {directions && (
        <a
          href={directions}
          target="_blank"
          rel="noreferrer"
          className={cx(CHIP, "bg-indigo-700 text-white")}
        >
          <Navigation className="h-3 w-3" /> {t("Directions")}
        </a>
      )}
      {map && (
        <a href={mapsUrl(map)} target="_blank" rel="noreferrer" className={cx(CHIP, "bg-surface text-indigo-700 ring-1 ring-indigo-200")} title={map}>
          <MapPin className="h-3 w-3" /> {t("Map")}
        </a>
      )}
      {phone && (
        <a href={telUrl(phone)} className={cx(CHIP, "bg-surface text-indigo-700 ring-1 ring-indigo-200")} title={phone}>
          <Phone className="h-3 w-3" /> {t("Call")}
        </a>
      )}
      {links.map((l) => (
        <a
          key={l.url}
          href={l.url}
          target="_blank"
          rel="noreferrer"
          className={cx(CHIP, "bg-surface font-medium text-indigo-700 ring-1 ring-indigo-200")}
        >
          {l.label} <ExternalLink className="h-3 w-3" />
        </a>
      ))}
    </div>
  );
}

/** Booking references: shown in Treasurer Mode, otherwise just a lock hint. */
function Private({ lines, has, unlocked }: { lines?: string[]; has?: boolean; unlocked: boolean }) {
  const { t } = useT();
  if (lines?.length && unlocked)
    return (
      <div className="rounded-lg bg-stone-100 px-2 py-1.5">
        <p className="mb-0.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-ink-3">
          <Lock className="h-3 w-3" /> {t("Booking details")}
        </p>
        {lines.map((l, i) => (
          <p key={i} className="tabular select-all text-xs text-ink-2">
            {l}
          </p>
        ))}
      </div>
    );
  if (has || lines?.length)
    return (
      <p className="flex items-center gap-1 text-[11px] text-ink-3">
        <Lock className="h-3 w-3" /> {t("Booking references visible in Treasurer Mode")}
      </p>
    );
  return null;
}

// --- edit controls ---------------------------------------------------------

function RowControls({
  onEdit,
  onDelete,
  onUp,
  onDown,
  compact,
}: {
  onEdit: () => void;
  onDelete: () => void;
  onUp?: () => void;
  onDown?: () => void;
  compact?: boolean;
}) {
  const { t } = useT();
  const btn = cx("grid place-items-center rounded-lg ring-1 ring-line bg-surface", compact ? "h-7 w-7" : "h-8 w-8");
  return (
    <div className="flex shrink-0 gap-1">
      {onUp && (
        <button className={btn} onClick={onUp} aria-label={t("Move up")}>
          <ArrowUp className="h-3.5 w-3.5 text-ink-2" />
        </button>
      )}
      {onDown && (
        <button className={btn} onClick={onDown} aria-label={t("Move down")}>
          <ArrowDown className="h-3.5 w-3.5 text-ink-2" />
        </button>
      )}
      <button className={btn} onClick={onEdit} aria-label={t("Edit")}>
        <Pencil className="h-3.5 w-3.5 text-indigo-700" />
      </button>
      <button className={cx(btn, "ring-red-200")} onClick={onDelete} aria-label={t("Delete")}>
        <Trash2 className="h-3.5 w-3.5 text-neg" />
      </button>
    </div>
  );
}

function SmallEdit({ onClick }: { onClick: () => void }) {
  const { t } = useT();
  return (
    <button onClick={onClick} className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-800">
      <Pencil className="h-3 w-3" /> {t("Edit")}
    </button>
  );
}

function AddButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button onClick={onClick} className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-800">
      <Plus className="h-3 w-3" /> {label}
    </button>
  );
}

// --- weather ---------------------------------------------------------------

const KIND_STYLE: Record<DayWeather["kind"], { label: string; cls: string }> = {
  actual: { label: "Actual", cls: "bg-emerald-100 text-emerald-900" },
  forecast: { label: "Live forecast", cls: "bg-sky-100 text-sky-900" },
  estimate: { label: "Estimate", cls: "bg-stone-200 text-stone-700" },
};

function WeatherCard({ w, compact }: { w: DayWeather; compact?: boolean }) {
  const { t } = useT();
  const Icon = WX_ICON[weatherCategory(w.code, w.text)];
  const k = KIND_STYLE[w.kind];
  if (compact) {
    return (
      <div className="flex items-center gap-2 rounded-2xl bg-sky-50 px-2.5 py-2 ring-1 ring-sky-200" title={t(k.label)}>
        <Icon className="h-5 w-5 shrink-0 text-sky-700" aria-hidden />
        <div className="min-w-0 text-sky-950">
          <p className="truncate text-xs font-bold">{w.place}</p>
          <p className="tabular text-xs">
            <b>{deg(w.hi)}</b> / {deg(w.lo)}
            {w.pop !== null && w.pop > 0 && <span className="ml-1 text-[10px] text-sky-900/70">💧{w.pop}%</span>}
          </p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-sky-50 px-3 py-2 ring-1 ring-sky-200">
      <Icon className="h-6 w-6 shrink-0 text-sky-700" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-1.5 text-sm">
          <b className="text-sky-950">{w.place}</b>
          <span className="tabular font-semibold text-sky-950">
            {deg(w.hi)} / {deg(w.lo)}
          </span>
          <span className="text-xs text-sky-900/80">{t(w.text)}</span>
        </p>
        {w.pop !== null && w.pop > 0 && <p className="text-[11px] text-sky-900/70">{t("{n}% chance of rain or snow", { n: w.pop })}</p>}
      </div>
      <span className={cx("shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold", k.cls)}>{t(k.label)}</span>
    </div>
  );
}

function MiniWeather({ w }: { w?: DayWeather }) {
  if (!w) return null;
  const Icon = WX_ICON[weatherCategory(w.code, w.text)];
  return (
    <span className="tabular mt-0.5 inline-flex items-center gap-0.5 text-[10px] font-medium opacity-90">
      <Icon className="h-3 w-3" aria-hidden />
      {w.hi ?? "–"}°
    </span>
  );
}

const DAYMAP_KEY = "tms:guide-daymap";

/** The day's stops on a map (collapsible; the choice is remembered on this phone). */
function DayMap({
  day,
  stay,
  lastNight,
  desktop = false,
  focus = null,
  full = false,
  onFull,
}: {
  day: GuideDay;
  stay?: GuideStay;
  lastNight?: GuideStay;
  desktop?: boolean;
  focus?: { n: number; at: number } | null;
  full?: boolean;
  onFull?: (open: boolean) => void;
}) {
  const { t } = useT();
  const stops = useMemo(() => dayStops(day, stay, lastNight), [day, stay, lastNight]);
  const routes = useMemo(() => [{ color: dayColor(day.day), stops }], [day.day, stops]);
  const [openPref, setOpen] = useState(true);
  // On desktop the map has its own column, so it is always shown.
  const open = desktop || openPref;
  useEffect(() => {
    try {
      if (localStorage.getItem(DAYMAP_KEY) === "closed") setOpen(false);
    } catch {}
  }, []);
  const places = stops.filter((s) => s.role === "stop").length;
  const fullView =
    full && !desktop ? (
      <FullMap title={`${t("Day {n}", { n: day.day })} · ${day.title}`} onClose={() => onFull?.(false)}>
        <TripMap routes={routes} fill expandable={false} focus={focus} className="min-h-0 flex-1" />
        <div className="border-t border-line bg-surface px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1">
          <MapLegend color={dayColor(day.day)} />
        </div>
      </FullMap>
    ) : null;
  if (!hasDayMap(stops)) {
    const travel = day.items.some((i) => ["flight", "train", "bus", "car"].includes(i.kind));
    return (
      <p className="mb-2 flex items-center gap-1.5 px-1 text-xs text-ink-3">
        <MapPin className="h-3.5 w-3.5" />
        {travel ? t("Travel day — no places with a map pin.") : t("No places with a map pin on this day yet.")}
      </p>
    );
  }
  const toggle = () => {
    setOpen((o) => {
      try {
        localStorage.setItem(DAYMAP_KEY, o ? "closed" : "open");
      } catch {}
      return !o;
    });
  };
  return (
    <div className="mb-2">
      {desktop ? (
        <p className="mb-1.5 flex items-center gap-1.5 px-1 text-xs font-semibold text-ink-2">
          <MapPin className="h-3.5 w-3.5" /> {t("Map of the day ({n} stops)", { n: places })}
        </p>
      ) : (
        <button onClick={toggle} className="mb-1.5 flex w-full items-center justify-between px-1 text-xs font-semibold text-ink-2" aria-expanded={open}>
          <span className="flex items-center gap-1.5">
            <MapPin className="h-3.5 w-3.5" /> {t("Map of the day ({n} stops)", { n: places })}
          </span>
          <ChevronDown className={cx("h-4 w-4 transition", open && "rotate-180")} />
        </button>
      )}
      {open && (
        <>
          {desktop ? (
            <TripMap routes={routes} height={520} focus={focus} />
          ) : (
            <TripMap routes={routes} height={140} preview onOpen={() => onFull?.(true)} />
          )}
          {desktop && <MapLegend color={dayColor(day.day)} />}
        </>
      )}
      {fullView}
    </div>
  );
}

/** All days on one map, colour-coded, with a day filter. */
function WholeTripMap({ guide, fmt, today }: { guide: TripGuide; fmt: Fmt; today: string }) {
  const { t } = useT();
  const all = useMemo(() => tripStops(guide), [guide]);
  const [only, setOnly] = useState<number | null>(null);
  const routes = useMemo(() => all.filter((r) => r.stops.length && (only === null || r.day === only)), [all, only]);
  const total = all.reduce((a, r) => a + r.stops.length, 0);
  const desktop = useDesktop();
  return (
    <div className="mt-3">
      {total === 0 ? (
        <Card className="p-5 text-center text-sm text-ink-2">
          <MapPin className="mx-auto mb-2 h-6 w-6 text-ink-3" />
          {t("No map pins yet.")} {t("Treasurer: Edit guide → Find map pins.")}
        </Card>
      ) : (
        <>
          <div className="-mx-3 mb-2 overflow-x-auto px-3 pb-1">
            <div className="flex gap-1.5">
              <button
                onClick={() => setOnly(null)}
                className={cx("shrink-0 rounded-full px-3 py-1 text-xs font-semibold ring-1", only === null ? "bg-ink text-white ring-ink" : "bg-surface text-ink-2 ring-line")}
              >
                {t("All days")}
              </button>
              {all.map((r) => {
                const d = guide.days.find((x) => x.day === r.day)!;
                return (
                  <button
                    key={r.day}
                    disabled={!hasDayMap(r.stops)}
                    title={r.stops.length ? undefined : t("No map pins on this day")}
                    onClick={() => setOnly(r.day)}
                    className={cx(
                      "flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 disabled:opacity-40",
                      only === r.day ? "text-white" : "bg-surface text-ink-2 ring-line",
                    )}
                    style={only === r.day ? { background: r.color, borderColor: r.color } : undefined}
                  >
                    <i className="h-2 w-2 rounded-full" style={{ background: r.color }} />
                    {t("Day {n}", { n: r.day })}
                    {d.date === today && " •"}
                  </button>
                );
              })}
            </div>
          </div>
          <TripMap key={desktop ? "wide" : "narrow"} routes={routes} height={desktop ? 640 : 420} cooperative={!desktop} />
          <MapLegend color={only ? dayColor(only) : "#334155"} />
          {all.some((r) => !hasDayMap(r.stops)) && (
            <p className="mt-1 px-1 text-[11px] text-ink-3">
              {t("Greyed-out days have no places with a map pin (usually travel days).")}
            </p>
          )}
          {only !== null && (
            <p className="mt-2 px-1 text-xs text-ink-3">
              {fmt(guide.days.find((d) => d.day === only)!.date, { weekday: "long", day: "numeric", month: "long" })} ·{" "}
              {guide.days.find((d) => d.day === only)!.title}
            </p>
          )}
          <PinList routes={routes} />
          <p className="mt-2 px-1 text-[11px] text-ink-3">{t("Tap a pin for Google Maps and directions. Map data © OpenStreetMap contributors.")}</p>
        </>
      )}
    </div>
  );
}

/** Every pin by name, so nothing hidden on the map is lost. */
function PinList({ routes }: { routes: { day: number; color: string; stops: MapStop[] }[] }) {
  const { t } = useT();
  return (
    <details className="mt-3 rounded-2xl bg-surface p-3 text-xs ring-1 ring-line">
      <summary className="cursor-pointer font-semibold text-ink-2">{t("All places on the map ({n})", { n: routes.reduce((a, r) => a + r.stops.length, 0) })}</summary>
      <div className="mt-2 space-y-2">
        {routes.map((r) => (
          <div key={r.day}>
            <p className="font-semibold" style={{ color: r.color }}>
              {t("Day {n}", { n: r.day })}
            </p>
            <ul className="mt-0.5 space-y-0.5">
              {r.stops.map((s, i) => (
                <li key={i} className="flex gap-1.5">
                  <span className="w-5 shrink-0 text-center">{s.role === "stop" ? s.n : s.role.startsWith("flight") ? "✈" : "🛏"}</span>
                  <a href={mapsSearchUrl(s)} target="_blank" rel="noreferrer" className="min-w-0 truncate text-indigo-700">
                    {s.title}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </details>
  );
}

// --- now & next --------------------------------------------------------------

/** Where the trip is right now and what comes next, refreshed every 30 seconds. */
function useNowNext(guide: TripGuide, keep?: (item: GuideItem) => boolean, keepKey?: string): NowNext {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    const id = setInterval(bump, 30_000);
    document.addEventListener("visibilitychange", bump);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", bump);
    };
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => nowAndNext(guide, new Date(), keep), [guide, tick, keepKey]);
}

function NowNextCard({
  nn,
  guide,
  fmt,
  onGo,
  onStays,
}: {
  nn: NowNext;
  guide: TripGuide;
  fmt: Fmt;
  onGo: (day: number, index?: number) => void;
  onStays: () => void;
}) {
  const { t } = useT();
  if (nn.phase === "after" || (!nn.now && !nn.next)) return null;
  const today = todayIn(guide.timezone);

  const when = (e: PlanEntry) => {
    const mins = nn.nextIn ?? 0;
    if (e.date === today) {
      if (mins < 60) return t("in {n} min", { n: Math.max(1, mins) });
      return t("in {h} h {m} min", { h: Math.floor(mins / 60), m: mins % 60 });
    }
    return `${t("Day {n}", { n: e.dayNo })} · ${fmt(e.date, { weekday: "short", day: "numeric", month: "short" })} · ${e.item.time ?? hhmm(e.start)}`;
  };

  return (
    <Card className="mt-3 overflow-hidden ring-emerald-200">
      <div className="flex items-center justify-between gap-2 bg-emerald-50 px-3 py-2">
        <p className="flex items-center gap-1.5 text-xs font-semibold text-emerald-900">
          {nn.phase === "during" ? (
            <>
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
              {t("Live · {time} trip time", { time: nn.clock })}
            </>
          ) : (
            <>
              <Radio className="h-3.5 w-3.5" />
              {nn.startsIn > 0 ? t("Starts in {n} days", { n: nn.startsIn }) : t("Starting today")}
            </>
          )}
        </p>
      </div>
      <div className="divide-y divide-line">
        {nn.now?.type === "item" && (
          <NowRow
            label={t("Now")}
            tone="now"
            entry={nn.now.entry}
            sub={`${t("Day {n}", { n: nn.now.entry.dayNo })} · ${nn.now.entry.item.time ?? t("No set time")}`}
            onShow={() => nn.now?.type === "item" && onGo(nn.now.entry.dayNo, nn.now.entry.index)}
          />
        )}
        {nn.now?.type === "stay" && (
          <NowStay stay={nn.now.stay} label={t("Now")} sub={nn.now.why === "tonight" ? t("Tonight") : t("Last night's hotel")} onShow={onStays} />
        )}
        {/* tonight's hotel goes before Up next when that is tomorrow, after it when it is still today */}
        {nn.tonight && nn.next?.date !== today && <NowStay stay={nn.tonight.stay} label={t("Tonight")} sub={t("Hotel")} onShow={onStays} />}
        {nn.next && (
          <NowRow
            label={nn.phase === "before" ? t("First up") : t("Up next")}
            tone="next"
            entry={nn.next}
            sub={when(nn.next)}
            onShow={() => nn.next && onGo(nn.next.dayNo, nn.next.index)}
          />
        )}
        {nn.tonight && nn.next?.date === today && <NowStay stay={nn.tonight.stay} label={t("Tonight")} sub={t("Hotel")} onShow={onStays} />}
      </div>
    </Card>
  );
}

function NowActions({ directions, onShow }: { directions: string | null; onShow: () => void }) {
  const { t } = useT();
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {directions && (
        <a
          href={directions}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 rounded-full bg-indigo-700 px-2.5 py-1 text-xs font-semibold text-white"
        >
          <Navigation className="h-3.5 w-3.5" /> {t("Directions")}
        </a>
      )}
      <button onClick={onShow} className="inline-flex items-center gap-1 rounded-full bg-surface px-2.5 py-1 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-200">
        <ListOrdered className="h-3.5 w-3.5" /> {t("Show in itinerary")}
      </button>
    </div>
  );
}

function NowRow({ label, tone, entry, sub, onShow }: { label: string; tone: "now" | "next"; entry: PlanEntry; sub: string; onShow: () => void }) {
  const k = KIND[entry.item.kind] ?? KIND.note;
  const Icon = k.icon;
  return (
    <div className="flex gap-3 px-3 py-2.5">
      <div className={cx("grid h-9 w-9 shrink-0 place-items-center rounded-xl", k.cls)}>
        <Icon className="h-4 w-4" aria-hidden />
      </div>
      <div className="min-w-0 flex-1">
        <p className={cx("text-[10px] font-bold uppercase tracking-wider", tone === "now" ? "text-emerald-700" : "text-indigo-700")}>
          {label} <span className="font-medium normal-case tracking-normal text-ink-3">· {sub}</span>
        </p>
        <p className="text-sm font-semibold leading-snug">{entry.item.title}</p>
        {entry.item.alert && (
          <p className="mt-1 flex items-start gap-1.5 text-xs font-medium text-amber-900">
            <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" /> {entry.item.alert}
          </p>
        )}
        <NowActions directions={entry.item.kind === "flight" ? null : directionsTo(entry.item)} onShow={onShow} />
      </div>
    </div>
  );
}

function NowStay({ stay, label, sub, onShow }: { stay: GuideStay; label: string; sub: string; onShow: () => void }) {
  const { t } = useT();
  const directions = directionsTo(stay);
  return (
    <div className="flex gap-3 bg-rose-50/40 px-3 py-2.5">
      <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-rose-50 text-rose-700">
        <BedDouble className="h-4 w-4" aria-hidden />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[10px] font-bold uppercase tracking-wider text-rose-700">
          {label} <span className="font-medium normal-case tracking-normal text-ink-3">· {sub}</span>
        </p>
        <p className="text-sm font-semibold leading-snug">{stay.name}</p>
        {stay.checkIn && <p className="text-xs text-ink-3">{t("Check-in {time}", { time: stay.checkIn })}</p>}
        {stay.address && <p className="text-xs text-ink-2">{stay.address}</p>}
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {directions && (
            <a href={directions} target="_blank" rel="noreferrer" className={cx(CHIP, "bg-indigo-700 text-white")}>
              <Navigation className="h-3 w-3" /> {t("Directions")}
            </a>
          )}
          {stay.phone && (
            <a href={telUrl(stay.phone)} className={cx(CHIP, "bg-surface text-indigo-700 ring-1 ring-indigo-200")} title={stay.phone}>
              <Phone className="h-3 w-3" /> {t("Call")}
            </a>
          )}
          <button onClick={onShow} className={cx(CHIP, "bg-surface text-indigo-700 ring-1 ring-indigo-200")}>
            <BedDouble className="h-3 w-3" /> {t("Hotel details")}
          </button>
          {stay.links?.map((l) => (
            <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className={cx(CHIP, "bg-surface font-medium text-indigo-700 ring-1 ring-indigo-200")}>
              {l.label} <ExternalLink className="h-3 w-3" />
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}

// --- who -----------------------------------------------------------------------

/** "Alex + Sam · Jo + Kim" as faces and names, one pill per party. */
function WhoChips({ who, className }: { who: string; className?: string }) {
  const { people, me } = useContext(PeopleCtx);
  const { groups, ids } = parseWho(who, people);
  if (!ids.size) {
    return <p className={cx("inline-block rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-800", className)}>{who}</p>;
  }
  return (
    <div className={cx("flex flex-wrap gap-1", className)} title={who}>
      {groups.map((g, i) => (
        <span key={i} className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-full bg-indigo-50 py-0.5 pl-0.5 pr-2 text-[11px] font-medium text-indigo-800">
          {g.people.map((p) => (
            <span key={p.id} className={cx("inline-flex items-center gap-1 rounded-full", me?.id === p.id && "bg-indigo-700 pr-1.5 text-white")}>
              <Avatar person={p} size={18} className="ring-1" />
              {p.name}
            </span>
          ))}
          {g.other.map((o) => (
            <span key={o} className={g.people.length ? "" : "pl-1.5"}>
              {o}
            </span>
          ))}
        </span>
      ))}
    </div>
  );
}

/** Alternatives to a step ("or"), folded away until asked for. */
function Options({ count, startOpen, children }: { count: number; startOpen: boolean; children: ReactNode }) {
  const { t } = useT();
  const [open, setOpen] = useState(startOpen);
  useEffect(() => {
    if (startOpen) setOpen(true);
  }, [startOpen]);
  return (
    <div className="mt-1 rounded-xl bg-stone-50 ring-1 ring-line">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-[11px] font-semibold text-ink-2"
      >
        <span>{t(count === 1 ? "Or · 1 other option" : "Or · {n} other options", { n: count })}</span>
        <ChevronDown className={cx("h-4 w-4 shrink-0 text-ink-3 transition", open && "rotate-180")} />
      </button>
      {open && <div className="divide-y divide-line border-t border-line px-2.5">{children}</div>}
    </div>
  );
}

/**
 * Full-screen map sheet for phones. Opening it adds a history entry, so the back gesture
 * closes it and leaves you where you were in the itinerary.
 */
function FullMap({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const { t } = useT();
  const pushed = useRef(false);
  useEffect(() => {
    history.pushState({ tmsMap: true }, "");
    pushed.current = true;
    const onPop = () => {
      pushed.current = false;
      onClose();
    };
    window.addEventListener("popstate", onPop);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("popstate", onPop);
      document.body.style.overflow = prevOverflow;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => {
    if (pushed.current) history.back();
    else onClose();
  };
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-surface" role="dialog" aria-modal="true" aria-label={title}>
      <div className="flex items-center gap-2 border-b border-line px-3 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <p className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</p>
        <button onClick={close} className="grid h-9 w-9 place-items-center rounded-full bg-stone-100" aria-label={t("Close")}>
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
