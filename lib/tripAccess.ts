import "server-only";
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import { isTreasurer } from "./auth";
import { getStore } from "./db/store";
import { getTripRow, NotFoundError, publicTrip, type TripRow } from "./repo";
import type { Trip } from "./types";

/**
 * Trip locks. A locked trip is only shown to:
 *  - the Treasurer (Treasurer Mode), or
 *  - a device holding this trip's access cookie, given after the group passcode or a passkey.
 *
 * The passcode is stored only as a scrypt hash. The cookie is signed and includes the
 * trip's lock version, so changing the passcode (or re-locking) signs everyone out.
 */

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number }) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1 };
export const ACCESS_DAYS = 60;
export const MIN_PASSCODE = 4;

export async function hashPasscode(pass: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(pass.normalize("NFKC"), salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPasscode(pass: string, stored: string | null | undefined): Promise<boolean> {
  const [alg, n, salt, hash] = (stored ?? "").split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64url");
  const got = await scrypt(pass.normalize("NFKC"), Buffer.from(salt, "base64url"), want.length, { ...SCRYPT, N: Number(n) || SCRYPT.N });
  return got.length === want.length && timingSafeEqual(got, want);
}

function secret(): string {
  const s = process.env.SESSION_SECRET || process.env.ADMIN_PASSWORD;
  if (!s) throw new Error("ADMIN_PASSWORD is not configured");
  return `trip-access:v1:${s}`;
}

export const accessCookieName = (tripId: string) => `ta_${tripId.replace(/-/g, "").slice(0, 16)}`;

const sign = (tripId: string, version: number, exp: number) =>
  createHmac("sha256", secret()).update(`${tripId}.${version}.${exp}`).digest("base64url");

export function accessToken(trip: Pick<TripRow, "id" | "lock_version">, now = Date.now()): string {
  const exp = now + ACCESS_DAYS * 86_400_000;
  return `${exp}.${sign(trip.id, trip.lock_version ?? 0, exp)}`;
}

export function validAccessToken(trip: Pick<TripRow, "id" | "lock_version">, token: string | undefined, now = Date.now()): boolean {
  if (!token) return false;
  const [exp, sig] = token.split(".");
  if (!exp || !sig || !/^\d+$/.test(exp) || Number(exp) < now) return false;
  const want = Buffer.from(sign(trip.id, trip.lock_version ?? 0, Number(exp)));
  const got = Buffer.from(sig);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Can the current request see this trip? */
export async function hasTripAccess(trip: TripRow): Promise<boolean> {
  if (!trip.locked) return true;
  if (await isTreasurer()) return true;
  const jar = await cookies();
  return validAccessToken(trip, jar.get(accessCookieName(trip.id))?.value);
}

export class TripLockedError extends Error {
  status = 403;
  constructor() {
    super("This trip is locked");
  }
}

/** The trip, or a 403 "This trip is locked" (a 404 if it doesn't exist). */
export async function requireTripAccess(tripId: string): Promise<Trip> {
  const row = await getTripRow(tripId);
  if (!(await hasTripAccess(row))) throw new TripLockedError();
  return publicTrip(row);
}

/** Trip id that a photo/receipt/avatar belongs to (for checking access). */
export async function tripOfMedia(mediaId: string): Promise<string | null> {
  const [m] = await getStore().select<{ trip_id: string }>("media", { id: mediaId }, "trip_id");
  return m?.trip_id ?? null;
}

export function grantAccess(res: NextResponse, trip: Pick<TripRow, "id" | "lock_version">) {
  res.cookies.set(accessCookieName(trip.id), accessToken(trip), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: ACCESS_DAYS * 86_400,
  });
}

export function revokeAccess(res: NextResponse, tripId: string) {
  res.cookies.set(accessCookieName(tripId), "", { httpOnly: true, path: "/", maxAge: 0 });
}

/** Trip list for the current visitor: locked trips they can't open show as "Private trip". */
export async function tripsForViewer(rows: TripRow[]): Promise<Trip[]> {
  const treasurer = await isTreasurer();
  const jar = await cookies();
  return rows.map((r) => {
    const t = publicTrip(r);
    if (!r.locked || treasurer || validAccessToken(r, jar.get(accessCookieName(r.id))?.value)) return t;
    return { id: t.id, name: "", base_currency: t.base_currency, created_at: t.created_at, locked: true, hidden: true };
  });
}

export { NotFoundError };
