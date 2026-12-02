import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

/** The site's own address, used for CORS instead of Vercel's default "*". */
const siteOrigin =
  process.env.SITE_URL?.replace(/\/$/, "") ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "");

/**
 * Content Security Policy. Apart from OpenStreetMap map images, the browser only talks to this
 * site: exchange rates, weather, map-pin lookups and receipt reading all run on the server. Next.js needs inline scripts/styles for its page
 * data; 'unsafe-eval' is only for the dev server's hot reload.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval' https://va.vercel-scripts.com" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  // OpenStreetMap tiles for the itinerary maps
  "img-src 'self' data: blob: https://tile.openstreetmap.org",
  "font-src 'self' data:",
  `connect-src 'self' https://tile.openstreetmap.org${isDev ? " ws: https://va.vercel-scripts.com" : ""}`,
  "worker-src 'self'",
  "manifest-src 'self'",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Camera (receipt photos on the spot) and location ("Me" on the maps) for this site only; never for embedded third parties.
  {
    key: "Permissions-Policy",
    value: "camera=(self), microphone=(), geolocation=(self), payment=(), usb=(), bluetooth=(), serial=(), hid=(), browsing-topics=()",
  },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // Private family trip data: keep it out of search engines.
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
  ...(siteOrigin ? [{ key: "Access-Control-Allow-Origin", value: siteOrigin }, { key: "Vary", value: "Origin" }] : []),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The service worker must always be re-checked, or phones keep an old version for days.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }, { key: "Service-Worker-Allowed", value: "/" }] },
    ];
  },
};

export default nextConfig;
