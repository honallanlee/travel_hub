import { errorJson, json, readJson, treasurerRoute, type IdCtx } from "@/lib/http";
import { listPasskeys } from "@/lib/passkeys";
import { getTripRow } from "@/lib/repo";
import { getStore } from "@/lib/db/store";
import { hashPasscode, MIN_PASSCODE } from "@/lib/tripAccess";

/** Lock settings (Treasurer only). Never returns the passcode or its hash. */
export const GET = treasurerRoute(async (_req: Request, { params }: IdCtx) => {
  const { id } = await params;
  const trip = await getTripRow(id);
  const keys = await listPasskeys(id);
  return json({
    locked: !!trip.locked,
    hasPasscode: !!trip.lock_hash,
    passkeys: keys.map((k) => ({ id: k.id, label: k.label, created_at: k.created_at })),
  });
});

/**
 * Turn the lock on/off and/or set a new passcode. Changing either signs every device out
 * (they unlock again with the new passcode or their passkey).
 */
export const PUT = treasurerRoute(async (req: Request, { params }: IdCtx) => {
  const { id } = await params;
  const trip = await getTripRow(id);
  const body = (await readJson(req)) as { locked?: unknown; passcode?: unknown };
  const patch: Record<string, unknown> = {};
  if (typeof body.passcode === "string" && body.passcode.trim()) {
    const p = body.passcode.trim();
    if (p.length < MIN_PASSCODE) return errorJson("The passcode needs at least 4 characters", 400);
    if (p.length > 64) return errorJson("The passcode is too long", 400);
    patch.lock_hash = await hashPasscode(p);
  }
  if (typeof body.locked === "boolean") {
    if (body.locked && !trip.lock_hash && !patch.lock_hash) return errorJson("Set a passcode first", 400);
    patch.locked = body.locked;
  }
  if (Object.keys(patch).length === 0) return errorJson("Nothing to change", 400);
  patch.lock_version = (trip.lock_version ?? 0) + 1;
  await getStore().update("trips", id, patch);
  return json({ ok: true, locked: patch.locked ?? trip.locked });
});
