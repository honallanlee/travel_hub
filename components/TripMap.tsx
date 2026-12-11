"use client";
import "leaflet/dist/leaflet.css";
import "leaflet.markercluster/dist/MarkerCluster.css";
import type * as Leaflet from "leaflet";
import { LocateFixed, Maximize2, Minimize2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n";
import { arc, boundsStops, directionsUrl, mapsSearchUrl, type MapStop } from "@/lib/mapPoints";
import { cx } from "./ui";

export interface MapRoute {
  color: string;
  stops: MapStop[];
}

type LeafletWithCluster = typeof Leaflet & {
  markerClusterGroup: (opts?: Record<string, unknown>) => Leaflet.FeatureGroup;
};

/**
 * Interactive map (Leaflet + OpenStreetMap tiles, no API key).
 *  - Numbered stops in visiting order; pins that overlap are grouped and fan out when tapped.
 *  - Hotels (🛏) sit on their own layer above the stops, nudged up-right so nothing hides them.
 *  - Flights are curved lines between airport pins (✈). Ground legs get no line: a straight
 *    chord across sea or mountains would be misleading. The numbers give the order.
 *  - Far ends of long flights are drawn but don't zoom the map out to a whole continent.
 *  - "Me" shows your position. Tiles seen once are kept by the service worker for offline use.
 */
export default function TripMap({
  routes,
  height = 300,
  expandable = true,
  className,
  preview = false,
  onOpen,
  cooperative = false,
  focus = null,
  fill = false,
}: {
  routes: MapRoute[];
  height?: number;
  expandable?: boolean;
  className?: string;
  /** a still picture of the route: the page scrolls over it, and tapping it calls onOpen */
  preview?: boolean;
  onOpen?: () => void;
  /** on touch screens one finger scrolls the page and two fingers move the map */
  cooperative?: boolean;
  /** stop number to zoom to and open (changes to `at` re-trigger it) */
  focus?: { n: number; at: number } | null;
  /** fill the parent's height instead of a fixed height */
  fill?: boolean;
}) {
  const { t } = useT();
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const L = useRef<LeafletWithCluster | null>(null);
  const layers = useRef<{ lines: Leaflet.LayerGroup; stops: Leaflet.FeatureGroup; hotels: Leaflet.LayerGroup; me: Leaflet.LayerGroup } | null>(null);
  const [locating, setLocating] = useState(false);
  const [locErr, setLocErr] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  const [hint, setHint] = useState(false);
  const byNumber = useRef(new Map<number, Leaflet.Marker>());

  // Create the map once.
  useEffect(() => {
    let cancelled = false;
    let ro: ResizeObserver | null = null;
    (async () => {
      const mod = await import("leaflet");
      const lf = (mod.default ?? mod) as LeafletWithCluster;
      // The cluster plugin attaches itself to the global L.
      (window as unknown as { L: typeof Leaflet }).L = lf;
      await import("leaflet.markercluster");
      if (cancelled || !el.current || map.current) return;
      L.current = lf;
      const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
      const twoFinger = cooperative && coarse;
      const m = lf.map(el.current, {
        zoomControl: false,
        attributionControl: !preview,
        scrollWheelZoom: false,
        // still preview: no gestures at all, so the page scrolls straight over it
        ...(preview ? { dragging: false, touchZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false } : {}),
        // two-finger mode: one finger scrolls the page (touch-action pan-x pan-y); a pinch moves and zooms
        ...(twoFinger ? { dragging: false } : {}),
      });
      if (!preview) lf.control.zoom({ position: "bottomleft" }).addTo(m);
      if (twoFinger) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        el.current.addEventListener(
          "touchmove",
          (e) => {
            if (e.touches.length !== 1) return;
            setHint(true);
            clearTimeout(timer);
            timer = setTimeout(() => setHint(false), 1400);
          },
          { passive: true },
        );
      }
      lf.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        crossOrigin: true, // so the service worker can keep tiles for offline use
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
      }).addTo(m);
      layers.current = {
        lines: lf.layerGroup().addTo(m),
        stops: lf
          .markerClusterGroup({
            maxClusterRadius: 30, // only group pins that would actually cover each other
            spiderfyOnMaxZoom: true,
            showCoverageOnHover: false,
            zoomToBoundsOnClick: true,
            iconCreateFunction: (c: { getChildCount: () => number; getAllChildMarkers: () => { options: { color?: string } }[] }) => {
              const color = c.getAllChildMarkers()[0]?.options.color ?? "#334155";
              return lf.divIcon({
                className: "",
                html: `<span style="display:grid;place-items:center;width:32px;height:32px;border-radius:9999px;background:#fff;color:${color};border:3px solid ${color};font:700 12px system-ui;box-shadow:0 1px 4px rgba(0,0,0,.35)">+${c.getChildCount()}</span>`,
                iconSize: [32, 32],
                iconAnchor: [16, 16],
              });
            },
          })
          .addTo(m),
        hotels: lf.layerGroup().addTo(m),
        me: lf.layerGroup().addTo(m),
      };
      map.current = m;
      draw();
      // The map is often created while its card is still opening; re-measure so tiles fill it.
      ro = new ResizeObserver(() => m.invalidateSize());
      ro.observe(el.current);
      setTimeout(() => m.invalidateSize(), 250);
    })();
    return () => {
      cancelled = true;
      ro?.disconnect();
      map.current?.remove();
      map.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    draw();
  }, [routes]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    setTimeout(() => {
      m.invalidateSize();
      fit();
    }, 50);
  }, [big]); // eslint-disable-line react-hooks/exhaustive-deps

  function popup(s: MapStop, prev?: MapStop) {
    const box = document.createElement("div");
    box.style.minWidth = "170px";
    const line = (text: string, css: string) => {
      const p = document.createElement("p");
      p.style.cssText = css;
      p.textContent = text;
      box.appendChild(p);
    };
    const prefix = s.role === "hotel" ? "🛏 " : s.role === "start" ? `🛏 ${t("Start")}: ` : s.role.startsWith("flight") ? "✈ " : `${s.n}. `;
    line(prefix + s.title, "margin:0;font-weight:600;font-size:13px");
    if (s.note && s.note !== s.title) line(s.note, "margin:2px 0 0;font-size:11px;color:#6b7280");
    if (s.time) line(s.time, "margin:2px 0 0;font-size:11px;color:#6b7280");
    if (s.address) line(s.address, "margin:2px 0 0;font-size:11px;color:#374151");
    const links = document.createElement("p");
    links.style.cssText = "margin:6px 0 0;font-size:12px;display:flex;gap:10px;flex-wrap:wrap";
    const a = (href: string, text: string) => {
      const x = document.createElement("a");
      x.href = href;
      x.target = "_blank";
      x.rel = "noreferrer";
      x.textContent = text;
      links.appendChild(x);
    };
    a(mapsSearchUrl(s), t("Google Maps"));
    a(directionsUrl(s), t("Directions"));
    if (prev) a(directionsUrl(s, prev), t("From previous stop"));
    box.appendChild(links);
    return box;
  }

  const pinHtml = (bg: string, fg: string, border: string, label: string, size = 26) =>
    `<span style="display:grid;place-items:center;width:${size}px;height:${size}px;border-radius:9999px;background:${bg};color:${fg};border:2px solid ${border};font:600 12px system-ui;box-shadow:0 1px 3px rgba(0,0,0,.35)">${label}</span>`;

  function fit() {
    const lf = L.current;
    const m = map.current;
    if (!lf || !m) return;
    const pts = routes.flatMap((r) => boundsStops(r.stops)).map((s) => [s.lat, s.lon] as [number, number]);
    // Room for the zoom buttons (bottom-left) and "Me" / size buttons (top-right).
    const pad = preview
      ? { paddingTopLeft: [16, 16] as [number, number], paddingBottomRight: [16, 34] as [number, number] }
      : { paddingTopLeft: [36, 56] as [number, number], paddingBottomRight: [48, 44] as [number, number] };
    if (pts.length === 1) m.setView(pts[0], 14);
    else if (pts.length > 1) m.fitBounds(lf.latLngBounds(pts), { ...pad, maxZoom: 15 });
    else m.setView([20, 0], 2);
  }

  function draw() {
    const lf = L.current;
    const m = map.current;
    const g = layers.current;
    if (!lf || !m || !g) return;
    g.lines.clearLayers();
    g.stops.clearLayers();
    g.hotels.clearLayers();
    byNumber.current.clear();
    const multi = routes.length > 1;
    for (const r of routes) {
      let prevStop: MapStop | undefined;
      r.stops.forEach((s, i) => {
        const next = r.stops[i + 1];
        if (s.role === "flight-from" && next?.role === "flight-to") {
          lf.polyline(arc(s, next), { color: "#475569", weight: 2, opacity: 0.8, dashArray: "4 6" }).addTo(g.lines);
        }
        if (s.role === "hotel" || s.role === "start") {
          // Bed badge anchored at its bottom-left corner, so it sits up-right of the exact spot
          // (marked by a small dot) and never hides a stop there, nor is hidden by it.
          lf.circleMarker([s.lat, s.lon], { radius: 3, color: r.color, weight: 1, fillColor: r.color, fillOpacity: 1 }).addTo(g.hotels);
          const icon = lf.divIcon({
            className: "",
            html: pinHtml("#fff", r.color, r.color, s.role === "start" ? "🛏" : "🛏", 26).replace("border-radius:9999px", "border-radius:8px 8px 8px 2px"),
            iconSize: [26, 26],
            iconAnchor: [-6, 34], // well up-right of the spot, clear of a stop or "+N" bubble there
            popupAnchor: [19, -32],
          });
          lf.marker([s.lat, s.lon], { icon, title: s.title, zIndexOffset: 1000, opacity: s.role === "start" ? 0.75 : 1 })
            .bindPopup(() => popup(s))
            .addTo(g.hotels);
          if (preview) g.hotels.eachLayer((l) => l.unbindPopup?.());
          return;
        }
        const flight = s.role.startsWith("flight");
        const label = flight ? "✈" : multi ? `${s.day}` : `${s.n}`;
        const icon = lf.divIcon({
          className: "",
          html: flight ? pinHtml("#fff", "#475569", "#475569", label) : pinHtml(r.color, "#fff", "#fff", label),
          iconSize: [26, 26],
          iconAnchor: [13, 13],
          popupAnchor: [0, -12],
        });
        const prev = prevStop;
        const mk = lf.marker([s.lat, s.lon], { icon, title: s.title, color: r.color } as Leaflet.MarkerOptions & { color: string });
        if (!preview) mk.bindPopup(() => popup(s, prev));
        mk.addTo(g.stops);
        if (!flight && !multi && !byNumber.current.has(s.n)) byNumber.current.set(s.n, mk);
        if (!flight) prevStop = s;
      });
    }
    fit();
    showFocus();
  }

  /** zoom to the focused stop, opening its pin group if needed, and show its popup */
  function showFocus() {
    const mk = focus ? byNumber.current.get(focus.n) : undefined;
    const g = layers.current as unknown as { stops: { zoomToShowLayer?: (l: Leaflet.Layer, cb: () => void) => void } } | null;
    if (!mk || !g || !map.current) return;
    const open = () => {
      map.current?.setView(mk.getLatLng(), Math.max(map.current.getZoom(), 15));
      mk.openPopup();
    };
    if (g.stops.zoomToShowLayer) g.stops.zoomToShowLayer(mk, open);
    else open();
  }

  useEffect(() => {
    showFocus();
  }, [focus?.n, focus?.at]); // eslint-disable-line react-hooks/exhaustive-deps

  const locate = () => {
    if (!navigator.geolocation) return setLocErr(t("Location isn't available on this device"));
    setLocating(true);
    setLocErr(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const lf = L.current;
        const m = map.current;
        if (!lf || !m || !layers.current) return;
        const here: [number, number] = [pos.coords.latitude, pos.coords.longitude];
        layers.current.me.clearLayers();
        lf.circle(here, { radius: Math.min(pos.coords.accuracy, 500), color: "#2563eb", weight: 1, fillOpacity: 0.12 }).addTo(layers.current.me);
        lf.circleMarker(here, { radius: 7, color: "#fff", weight: 2, fillColor: "#2563eb", fillOpacity: 1 })
          .bindPopup(t("You are here"))
          .addTo(layers.current.me);
        m.setView(here, Math.max(m.getZoom(), 15));
      },
      () => {
        setLocating(false);
        setLocErr(t("Couldn't get your location — allow location access for this site"));
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  };

  return (
    <div className={cx("relative isolate overflow-hidden", !fill && "rounded-2xl ring-1 ring-line", className)}>
      <div
        ref={el}
        style={fill ? undefined : { height: big ? Math.max(520, height) : height }}
        className={cx("z-0 w-full bg-stone-100", fill && "h-full")}
        aria-label={t("Map")}
        role="region"
      />
      {preview && (
        <button onClick={onOpen} className="absolute inset-0 z-[400] flex items-end justify-center pb-2" aria-label={t("Open the map")}>
          <span className="flex items-center gap-1 rounded-full bg-white/95 px-3 py-1 text-xs font-semibold text-indigo-700 shadow ring-1 ring-black/10">
            <Maximize2 className="h-3.5 w-3.5" /> {t("Tap to open the map")}
          </span>
        </button>
      )}
      {hint && (
        <p className="pointer-events-none absolute inset-0 z-[450] grid place-items-center bg-black/35 px-6 text-center text-sm font-semibold text-white">
          {t("Use two fingers to move the map")}
        </p>
      )}
      <div className={cx("absolute right-2.5 top-2.5 z-[400] flex gap-1.5", preview && "hidden")}>
        <button
          onClick={locate}
          disabled={locating}
          className="flex items-center gap-1 rounded-lg bg-white px-2 py-1.5 text-xs font-semibold text-ink-2 shadow ring-1 ring-black/10 disabled:opacity-60"
          aria-label={t("Show where I am")}
        >
          <LocateFixed className={cx("h-4 w-4 text-blue-600", locating && "motion-safe:animate-pulse")} /> {t("Me")}
        </button>
        {expandable && (
          <button
            onClick={() => setBig((b) => !b)}
            className="rounded-lg bg-white px-2 py-1.5 text-ink-2 shadow ring-1 ring-black/10"
            aria-label={big ? t("Smaller map") : t("Larger map")}
            title={big ? t("Smaller map") : t("Larger map")}
          >
            {big ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
        )}
      </div>
      {locErr && <p className="absolute inset-x-2 bottom-2 z-[400] rounded-lg bg-white/95 p-1.5 text-center text-[11px] text-neg shadow">{locErr}</p>}
    </div>
  );
}

/** Colour key under a map. */
export function MapLegend({ color }: { color: string }) {
  const { t } = useT();
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[11px] text-ink-3">
      <span className="flex items-center gap-1">
        <i className="grid h-3.5 w-3.5 place-items-center rounded-full text-[8px] font-bold not-italic text-white" style={{ background: color }}>
          1
        </i>
        {t("stops in order")}
      </span>
      <span>🛏 {t("hotel")}</span>
      <span>✈ {t("flight")}</span>
      <span className="flex items-center gap-1">
        <i className="h-3.5 w-3.5 rounded-full border-2 not-italic" style={{ borderColor: color }} /> {t("+N = pins close together, tap to open")}
      </span>
    </p>
  );
}
