"use client";
import "leaflet/dist/leaflet.css";
import type * as Leaflet from "leaflet";
import { LocateFixed } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useT } from "@/lib/i18n";
import { directionsUrl, mapsSearchUrl, type MapStop } from "@/lib/mapPoints";
import { cx } from "./ui";

export interface MapRoute {
  color: string;
  stops: MapStop[];
}

/**
 * Interactive map (Leaflet + OpenStreetMap tiles, no API key). Numbered pins in visiting
 * order joined by a line per route, hotels as a bed pin, and an optional "where am I" dot.
 * Tiles seen once are kept by the service worker, so maps keep working with weak signal.
 */
export default function TripMap({ routes, height = 260, className }: { routes: MapRoute[]; height?: number; className?: string }) {
  const { t } = useT();
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const L = useRef<typeof Leaflet | null>(null);
  const layer = useRef<Leaflet.LayerGroup | null>(null);
  const me = useRef<Leaflet.LayerGroup | null>(null);
  const [locating, setLocating] = useState(false);
  const [locErr, setLocErr] = useState<string | null>(null);

  // Create the map once.
  useEffect(() => {
    let cancelled = false;
    import("leaflet").then((mod) => {
      if (cancelled || !el.current || map.current) return;
      const lf = (mod.default ?? mod) as typeof Leaflet;
      L.current = lf;
      const m = lf.map(el.current, { zoomControl: true, attributionControl: true, scrollWheelZoom: false, tap: true } as Leaflet.MapOptions);
      lf.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        crossOrigin: true, // so the service worker can keep tiles for offline use
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
      }).addTo(m);
      layer.current = lf.layerGroup().addTo(m);
      me.current = lf.layerGroup().addTo(m);
      map.current = m;
      draw();
    });
    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Redraw when the stops change (another day, edits).
  useEffect(() => {
    draw();
  }, [routes]); // eslint-disable-line react-hooks/exhaustive-deps

  function popup(s: MapStop, prev?: MapStop) {
    const box = document.createElement("div");
    box.style.minWidth = "160px";
    const title = document.createElement("p");
    title.style.cssText = "margin:0;font-weight:600;font-size:13px";
    title.textContent = s.title;
    box.appendChild(title);
    if (s.time) {
      const time = document.createElement("p");
      time.style.cssText = "margin:2px 0 0;font-size:11px;color:#6b7280";
      time.textContent = s.time;
      box.appendChild(time);
    }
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

  function draw() {
    const lf = L.current;
    const m = map.current;
    const g = layer.current;
    if (!lf || !m || !g) return;
    g.clearLayers();
    const all: Leaflet.LatLngExpression[] = [];
    for (const r of routes) {
      const pts = r.stops.map((s) => [s.lat, s.lon] as [number, number]);
      if (pts.length > 1) lf.polyline(pts, { color: r.color, weight: 3, opacity: 0.7, dashArray: "6 6" }).addTo(g);
      r.stops.forEach((s, i) => {
        const label = s.hotel ? "🛏" : routes.length > 1 ? `${s.day}` : `${s.n}`;
        const icon = lf.divIcon({
          className: "",
          html: `<span style="display:grid;place-items:center;width:26px;height:26px;border-radius:9999px;background:${s.hotel ? "#fff" : r.color};color:${s.hotel ? r.color : "#fff"};border:2px solid ${r.color};font:600 12px system-ui;box-shadow:0 1px 3px rgba(0,0,0,.35)">${label}</span>`,
          iconSize: [26, 26],
          iconAnchor: [13, 13],
          popupAnchor: [0, -12],
        });
        lf.marker([s.lat, s.lon], { icon, title: s.title, zIndexOffset: s.hotel ? 0 : 100 })
          .bindPopup(() => popup(s, i > 0 ? r.stops[i - 1] : undefined))
          .addTo(g);
        all.push([s.lat, s.lon]);
      });
    }
    if (all.length === 1) m.setView(all[0], 14);
    else if (all.length > 1) m.fitBounds(lf.latLngBounds(all), { padding: [28, 28], maxZoom: 15 });
    else m.setView([36.2, 138.25], 5); // Japan
  }

  const locate = () => {
    if (!navigator.geolocation) return setLocErr(t("Location isn't available on this device"));
    setLocating(true);
    setLocErr(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const lf = L.current;
        const m = map.current;
        if (!lf || !m || !me.current) return;
        const here: [number, number] = [pos.coords.latitude, pos.coords.longitude];
        me.current.clearLayers();
        lf.circle(here, { radius: Math.min(pos.coords.accuracy, 500), color: "#2563eb", weight: 1, fillOpacity: 0.12 }).addTo(me.current);
        lf.circleMarker(here, { radius: 7, color: "#fff", weight: 2, fillColor: "#2563eb", fillOpacity: 1 })
          .bindPopup(t("You are here"))
          .addTo(me.current);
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
    <div className={cx("relative overflow-hidden rounded-2xl ring-1 ring-line", className)}>
      <div ref={el} style={{ height }} className="z-0 w-full bg-stone-100" aria-label={t("Map")} role="region" />
      <button
        onClick={locate}
        disabled={locating}
        className="absolute right-2.5 top-2.5 z-[400] flex items-center gap-1 rounded-lg bg-white px-2 py-1.5 text-xs font-semibold text-ink-2 shadow ring-1 ring-black/10 disabled:opacity-60"
        aria-label={t("Show where I am")}
      >
        <LocateFixed className={cx("h-4 w-4 text-blue-600", locating && "motion-safe:animate-pulse")} /> {t("Me")}
      </button>
      {locErr && <p className="absolute inset-x-2 bottom-2 z-[400] rounded-lg bg-white/95 p-1.5 text-center text-[11px] text-neg shadow">{locErr}</p>}
    </div>
  );
}
