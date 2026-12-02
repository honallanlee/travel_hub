import { errorJson, json, publicRoute, readJson, treasurerRoute, type IdCtx } from "@/lib/http";
import { deleteMedia, getMedia, updateMedia } from "@/lib/repo";
import { requireTripAccess, tripOfMedia } from "@/lib/tripAccess";

export const runtime = "nodejs";

export const GET = publicRoute(async (req: Request, { params }: IdCtx) => {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return errorJson("Not found", 404);
  const size = new URL(req.url).searchParams.get("size") === "thumb" ? "thumb" : "full";
  const tripId = await tripOfMedia(id);
  if (!tripId) return errorJson("Not found", 404);
  const trip = await requireTripAccess(tripId);
  const m = await getMedia(id, size);
  if (!m) return errorJson("Not found", 404);
  return new Response(new Uint8Array(m.data), {
    headers: {
      "Content-Type": m.mime,
      // ids are never reused, so the bytes behind a URL never change. s-maxage lets Vercel's CDN
      // keep a copy, so each photo is read from Supabase about once (saves the 5 GB egress quota).
      // Locked trips: only this browser may keep a copy (never the shared CDN).
      "Cache-Control": trip.locked ? "private, max-age=31536000, immutable" : "public, max-age=31536000, s-maxage=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
});

export const PUT = treasurerRoute(async (req: Request, { params }: IdCtx) => {
  const { id } = await params;
  await updateMedia(id, await readJson(req));
  return json({ ok: true });
});

export const DELETE = treasurerRoute(async (_req: Request, { params }: IdCtx) => {
  const { id } = await params;
  await deleteMedia(id);
  return json({ ok: true });
});
