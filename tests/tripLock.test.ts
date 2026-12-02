import { beforeEach, describe, expect, it, vi } from "vitest";

delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
process.env.SESSION_SECRET = "test-secret-for-trip-locks";

const jar = new Map<string, string>();
let treasurer = false;
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (jar.has(n) ? { value: jar.get(n) } : undefined) }) }));
vi.mock("@/lib/auth", () => ({ isTreasurer: async () => treasurer }));

import { getStore } from "@/lib/db/store";
import { openChallenge, sealChallenge } from "@/lib/passkeys";
import { createTrip, deleteTrip, getTrip, getTripRow, listTripRows } from "@/lib/repo";
import {
  accessCookieName,
  accessToken,
  hashPasscode,
  hasTripAccess,
  requireTripAccess,
  tripsForViewer,
  validAccessToken,
  verifyPasscode,
} from "@/lib/tripAccess";

beforeEach(() => {
  jar.clear();
  treasurer = false;
});

describe("trip passcodes", () => {
  it("stores only a salted hash and checks it", async () => {
    const h = await hashPasscode("sakura 2026");
    expect(h).not.toContain("sakura");
    expect(h).not.toBe(await hashPasscode("sakura 2026")); // salted
    expect(await verifyPasscode("sakura 2026", h)).toBe(true);
    expect(await verifyPasscode("sakura 2025", h)).toBe(false);
    expect(await verifyPasscode("anything", null)).toBe(false);
  });
});

describe("access tokens", () => {
  const trip = { id: "11111111-2222-3333-4444-555555555555", lock_version: 1 };
  it("are valid for this trip and version only", () => {
    const tok = accessToken(trip);
    expect(validAccessToken(trip, tok)).toBe(true);
    expect(validAccessToken({ ...trip, lock_version: 2 }, tok)).toBe(false); // passcode changed
    expect(validAccessToken({ ...trip, id: "11111111-2222-3333-4444-000000000000" }, tok)).toBe(false);
    expect(validAccessToken(trip, tok.replace(/.$/, (c) => (c === "A" ? "B" : "A")))).toBe(false);
    expect(validAccessToken(trip, undefined)).toBe(false);
  });
  it("expire", () => {
    const tok = accessToken(trip, Date.now() - 61 * 86_400_000);
    expect(validAccessToken(trip, tok)).toBe(false);
  });
});

describe("locked trips", () => {
  it("hide name and data until unlocked; never expose the hash", async () => {
    const t = await createTrip({ name: "Secret test trip" });
    await getStore().update("trips", t.id, { locked: true, lock_hash: await hashPasscode("1234"), lock_version: 1 });
    try {
      const row = await getTripRow(t.id);
      expect(await hasTripAccess(row)).toBe(false);
      await expect(requireTripAccess(t.id)).rejects.toMatchObject({ status: 403 });
      const pub = await getTrip(t.id);
      expect(pub).not.toHaveProperty("lock_hash");
      expect(pub).not.toHaveProperty("lock_version");

      const listed = (await tripsForViewer(await listTripRows())).find((x) => x.id === t.id)!;
      expect(listed.hidden).toBe(true);
      expect(listed.name).toBe("");

      jar.set(accessCookieName(t.id), accessToken(row));
      expect(await hasTripAccess(row)).toBe(true);
      expect((await requireTripAccess(t.id)).name).toBe("Secret test trip");
      expect((await tripsForViewer(await listTripRows())).find((x) => x.id === t.id)!.name).toBe("Secret test trip");

      jar.clear();
      treasurer = true;
      expect(await hasTripAccess(row)).toBe(true);
    } finally {
      await deleteTrip(t.id);
    }
  });
});

describe("passkey challenges", () => {
  it("are bound to trip, purpose and time", () => {
    const s = sealChallenge("abc", "trip-1", "auth");
    expect(openChallenge(s, "trip-1", "auth")).toBe("abc");
    expect(openChallenge(s, "trip-2", "auth")).toBeNull();
    expect(openChallenge(s, "trip-1", "register")).toBeNull();
    expect(openChallenge(s, "trip-1", "auth", Date.now() + 6 * 60_000)).toBeNull();
    expect(openChallenge(s.replace("abc", "abd"), "trip-1", "auth")).toBeNull();
  });
});
