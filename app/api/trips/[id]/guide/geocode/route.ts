import { geocodeGuide } from "@/lib/geocode";
import { errorJson, json, treasurerRoute, type IdCtx } from "@/lib/http";
import { getTripGuide, saveTripGuide } from "@/lib/repo";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Treasurer only: look up map pins for every place in the guide that has an address or map
 * search but no pin yet, then save the guide (the previous version is kept as usual).
 */
export const POST = treasurerRoute(async (_req: Request, { params }: IdCtx) => {
  const { id } = await params;
  const guide = await getTripGuide(id, true);
  if (!guide) return errorJson("This trip has no guide", 404);
  const report = await geocodeGuide(guide);
  if (report.found > 0) await saveTripGuide(id, guide);
  return json(report);
});
