import { cookies } from "next/headers";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { isTreasurer } from "@/lib/auth";
import { getStore } from "@/lib/db/store";
import { errorJson, json, publicRoute, readJson, type IdCtx } from "@/lib/http";
import {
  authenticationOptions,
  CHALLENGE_COOKIE,
  finishAuthentication,
  finishRegistration,
  listPasskeys,
  openChallenge,
  registrationOptions,
  sealChallenge,
} from "@/lib/passkeys";
import { allowRequest } from "@/lib/rateLimit";
import { getTripRow } from "@/lib/repo";
import { grantAccess, hasTripAccess } from "@/lib/tripAccess";

const challengeCookie = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict" as const, path: "/", maxAge: 300 };

/**
 * Passkeys for a locked trip:
 *  - register-options / register: save a passkey on this device (needs access already)
 *  - auth-options / auth: unlock this device with a saved passkey
 */
export const POST = publicRoute(async (req: Request, { params }: IdCtx) => {
  const { id } = await params;
  const trip = await getTripRow(id);
  const body = (await readJson(req)) as { action?: string; response?: unknown; label?: unknown };
  const jar = await cookies();

  if (body.action === "register-options" || body.action === "register") {
    if (!trip.locked) return errorJson("Lock the trip before adding passkeys", 400);
    if (!(await hasTripAccess(trip))) return errorJson("Unlock the trip first", 403);
    if (body.action === "register-options") {
      const opts = await registrationOptions(req, trip);
      const res = json(opts);
      res.cookies.set(CHALLENGE_COOKIE, sealChallenge(opts.challenge, id, "register"), challengeCookie);
      return res;
    }
    const challenge = openChallenge(jar.get(CHALLENGE_COOKIE)?.value, id, "register");
    if (!challenge) return errorJson("That took too long — try again", 400);
    await finishRegistration(req, trip, body.response as RegistrationResponseJSON, challenge, String(body.label ?? "").trim());
    const res = json({ ok: true });
    res.cookies.set(CHALLENGE_COOKIE, "", { ...challengeCookie, maxAge: 0 });
    return res;
  }

  if (body.action === "auth-options" || body.action === "auth") {
    if (!trip.locked) return json({ unlocked: true });
    if (!(await allowRequest(req, `passkey:${id}`, 20, 15 * 60_000))) return errorJson("Too many tries — wait 15 minutes", 429);
    if (body.action === "auth-options") {
      const opts = await authenticationOptions(req, trip);
      const res = json(opts);
      res.cookies.set(CHALLENGE_COOKIE, sealChallenge(opts.challenge, id, "auth"), challengeCookie);
      return res;
    }
    const challenge = openChallenge(jar.get(CHALLENGE_COOKIE)?.value, id, "auth");
    if (!challenge) return errorJson("That took too long — try again", 400);
    const ok = await finishAuthentication(req, trip, body.response as AuthenticationResponseJSON, challenge).catch(() => false);
    if (!ok) return errorJson("That passkey didn't work for this trip", 401);
    const res = json({ unlocked: true });
    res.cookies.set(CHALLENGE_COOKIE, "", { ...challengeCookie, maxAge: 0 });
    grantAccess(res, trip);
    return res;
  }
  return errorJson("Unknown action", 400);
});

/** Does this trip have passkeys? (lets the lock screen offer the passkey button) */
export const GET = publicRoute(async (_req: Request, { params }: IdCtx) => {
  const { id } = await params;
  return json({ count: (await listPasskeys(id)).length });
});

/** Remove a passkey (Treasurer only), e.g. a lost phone: DELETE ?passkey=<id> */
export const DELETE = publicRoute(async (req: Request, { params }: IdCtx) => {
  if (!(await isTreasurer())) return errorJson("Treasurer Mode required", 401);
  const { id } = await params;
  const pk = new URL(req.url).searchParams.get("passkey") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(pk)) return errorJson("Missing passkey id", 400);
  await getStore().remove("trip_passkeys", { id: pk, trip_id: id });
  return json({ ok: true });
});
