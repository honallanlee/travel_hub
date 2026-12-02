import HomePage from "@/components/HomePage";
import { getStore } from "@/lib/db/store";
import { listTripRows } from "@/lib/repo";
import { tripsForViewer } from "@/lib/tripAccess";

export const dynamic = "force-dynamic";

/** Sends the trip list with the page, so phones don't wait for a second request. */
export default async function Page() {
  let initial: { trips: Awaited<ReturnType<typeof tripsForViewer>>; storage: string } | null = null;
  try {
    initial = { trips: await tripsForViewer(await listTripRows()), storage: getStore().kind };
  } catch (e) {
    console.error("[home] trip list not pre-loaded:", (e as Error).message);
  }
  return <HomePage initial={initial} />;
}
