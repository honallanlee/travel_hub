import TripApp from "@/components/TripApp";
import { isTreasurer } from "@/lib/auth";
import { getStore } from "@/lib/db/store";
import { getTripBundle, getTripGuide } from "@/lib/repo";

export const dynamic = "force-dynamic";

/**
 * Sends the trip and its guide with the page, so phones show it at once instead of
 * loading the page first and then waiting for the data. If that fails, the app loads it
 * itself (or shows the copy saved on the phone).
 */
export default async function TripPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return <TripApp tripId={id} />;
  try {
    const [bundle, guide] = await Promise.all([getTripBundle(id), isTreasurer().then((t) => getTripGuide(id, t))]);
    return <TripApp tripId={id} initialBundle={{ ...bundle, storage: getStore().kind }} initialGuide={guide} />;
  } catch (e) {
    if ((e as { status?: number }).status !== 404) console.error("[trip] not pre-loaded:", (e as Error).message);
    return <TripApp tripId={id} />;
  }
}
