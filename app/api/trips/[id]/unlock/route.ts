import { errorJson, json, publicRoute, readJson, type IdCtx } from "@/lib/http";
import { allowRequest } from "@/lib/rateLimit";
import { getTripRow } from "@/lib/repo";
import { grantAccess, revokeAccess, verifyPasscode } from "@/lib/tripAccess";

/** Unlock a locked trip on this device with the group passcode (10 tries per 15 min per device). */
export const POST = publicRoute(async (req: Request, { params }: IdCtx) => {
  const { id } = await params;
  const trip = await getTripRow(id);
  if (!trip.locked) return json({ unlocked: true });
  if (!(await allowRequest(req, `unlock:${id}`, 10, 15 * 60_000))) return errorJson("Too many wrong passcodes — try again in 15 minutes", 429);
  const body = (await readJson(req)) as { passcode?: unknown };
  const ok = typeof body?.passcode === "string" && body.passcode.length <= 200 && (await verifyPasscode(body.passcode.trim(), trip.lock_hash));
  if (!ok) {
    await new Promise((r) => setTimeout(r, 400));
    return errorJson("Wrong passcode", 401);
  }
  const res = json({ unlocked: true });
  grantAccess(res, trip);
  return res;
});

/** "Lock this trip on this device": forget the access cookie. */
export const DELETE = publicRoute(async (_req: Request, { params }: IdCtx) => {
  const { id } = await params;
  const res = json({ ok: true });
  revokeAccess(res, id);
  return res;
});
