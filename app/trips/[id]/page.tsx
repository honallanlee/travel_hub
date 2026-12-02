import TripApp from "@/components/TripApp";
import TripLock from "@/components/TripLock";
import { isTreasurer } from "@/lib/auth";
import { getStore } from "@/lib/db/store";
import { listPasskeys } from "@/lib/passkeys";
import { getTripBundle, getTripGuide, getTripRow } from "@/lib/repo";
import { hasTripAccess } from "@/lib/tripAccess";

export const dynamic = "force-dynamic";

/**
 * Sends the trip and its guide with the page, so phones show it at once instead of
 * loading the page first and then waiting for the data. Locked trips show the lock screen
 * (passcode or passkey) until this device has unlocked them.
 */
export default async function TripPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return <TripApp tripId={id} />;
  try {
    const row = await getTripRow(id);
    if (!(await hasTripAccess(row))) {
      const passkeys = (await listPasskeys(id)).length;
      return <TripLock tripId={id} hasPasskeys={passkeys > 0} />;
    }
    const [bundle, guide] = await Promise.all([getTripBundle(id), isTreasurer().then((t) => getTripGuide(id, t))]);
    return <TripApp tripId={id} initialBundle={{ ...bundle, storage: getStore().kind }} initialGuide={guide} />;
  } catch (e) {
    if ((e as { status?: number }).status !== 404) console.error("[trip] not pre-loaded:", (e as Error).message);
    return <TripApp tripId={id} />;
  }
}
