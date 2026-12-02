import type { MetadataRoute } from "next";

/** Private family trips: ask search engines not to crawl or list anything. */
export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: "*", disallow: "/" }] };
}
