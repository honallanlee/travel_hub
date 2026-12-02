import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { getStore } from "./db/store";
import type { TripRow } from "./repo";
import { ValidationError } from "./validation";

/**
 * Passkeys (Face ID / Touch ID / fingerprint / phone screen lock) per trip, via WebAuthn.
 * A passkey only proves "this device was unlocked before"; it never holds the passcode.
 * Passkeys are tied to the site's domain, so one saved on trip.allanlee.uk works there only.
 */

export interface PasskeyRow {
  id: string;
  trip_id: string;
  credential_id: string;
  public_key: string; // base64url
  counter: number;
  transports: AuthenticatorTransportFuture[] | null;
  label: string | null;
  created_at: string;
}

export const CHALLENGE_COOKIE = "wa_challenge";
const CHALLENGE_MS = 5 * 60_000;

function key() {
  const s = process.env.SESSION_SECRET || process.env.ADMIN_PASSWORD;
  if (!s) throw new Error("ADMIN_PASSWORD is not configured");
  return `webauthn:v1:${s}`;
}

/** Signed, short-lived "challenge.tripId.purpose.exp.sig" kept in an httpOnly cookie between the two steps. */
export function sealChallenge(challenge: string, tripId: string, purpose: "register" | "auth", now = Date.now()) {
  const body = `${challenge}.${tripId}.${purpose}.${now + CHALLENGE_MS}`;
  return `${body}.${createHmac("sha256", key()).update(body).digest("base64url")}`;
}

export function openChallenge(sealed: string | undefined, tripId: string, purpose: "register" | "auth", now = Date.now()): string | null {
  const parts = (sealed ?? "").split(".");
  if (parts.length !== 5) return null;
  const [challenge, tid, p, exp, sig] = parts;
  const want = Buffer.from(createHmac("sha256", key()).update(`${challenge}.${tid}.${p}.${exp}`).digest("base64url"));
  const got = Buffer.from(sig);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  if (tid !== tripId || p !== purpose || Number(exp) < now) return null;
  return challenge;
}

/** rpID / origin from the request, so passkeys work on whichever domain the site is opened on. */
export function relyingParty(req: Request) {
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "localhost").split(",")[0].trim();
  const hostname = host.replace(/:\d+$/, "");
  const proto = (req.headers.get("x-forwarded-proto") ?? (hostname === "localhost" ? "http" : "https")).split(",")[0].trim();
  return { rpID: hostname, origin: `${proto}://${host}`, rpName: "Travel Hub" };
}

export async function listPasskeys(tripId: string): Promise<PasskeyRow[]> {
  try {
    return await getStore().select<PasskeyRow>("trip_passkeys", { trip_id: tripId });
  } catch {
    return []; // table not created yet
  }
}

export async function registrationOptions(req: Request, trip: TripRow) {
  const rp = relyingParty(req);
  const existing = await listPasskeys(trip.id);
  return generateRegistrationOptions({
    rpName: rp.rpName,
    rpID: rp.rpID,
    userName: `${trip.name} (Travel Hub)`,
    userDisplayName: trip.name,
    attestationType: "none",
    excludeCredentials: existing.map((p) => ({ id: p.credential_id, transports: p.transports ?? undefined })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
  });
}

export async function finishRegistration(req: Request, trip: TripRow, response: RegistrationResponseJSON, expectedChallenge: string, label: string) {
  const rp = relyingParty(req);
  const v = await verifyRegistrationResponse({ response, expectedChallenge, expectedOrigin: rp.origin, expectedRPID: rp.rpID, requireUserVerification: false });
  if (!v.verified || !v.registrationInfo) throw new ValidationError("Couldn't save the passkey — try again");
  const c = v.registrationInfo.credential;
  await getStore().insert("trip_passkeys", [
    {
      trip_id: trip.id,
      credential_id: c.id,
      public_key: Buffer.from(c.publicKey).toString("base64url"),
      counter: c.counter,
      transports: c.transports ?? null,
      label: label.slice(0, 60) || null,
      created_at: new Date().toISOString(),
    },
  ]);
}

export async function authenticationOptions(req: Request, trip: TripRow) {
  const rp = relyingParty(req);
  const keys = await listPasskeys(trip.id);
  if (keys.length === 0) throw new ValidationError("No passkeys saved for this trip yet — use the passcode");
  return generateAuthenticationOptions({
    rpID: rp.rpID,
    allowCredentials: keys.map((p) => ({ id: p.credential_id, transports: p.transports ?? undefined })),
    userVerification: "preferred",
  });
}

export async function finishAuthentication(req: Request, trip: TripRow, response: AuthenticationResponseJSON, expectedChallenge: string): Promise<boolean> {
  const rp = relyingParty(req);
  const keys = await listPasskeys(trip.id);
  const pk = keys.find((k) => k.credential_id === response.id);
  if (!pk) return false;
  const v = await verifyAuthenticationResponse({
    response,
    expectedChallenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.rpID,
    requireUserVerification: false,
    credential: { id: pk.credential_id, publicKey: new Uint8Array(Buffer.from(pk.public_key, "base64url")), counter: Number(pk.counter) || 0, transports: pk.transports ?? undefined },
  });
  if (!v.verified) return false;
  await getStore().update("trip_passkeys", pk.id, { counter: v.authenticationInfo.newCounter });
  return true;
}
