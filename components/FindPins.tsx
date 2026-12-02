"use client";
import { LoaderCircle, MapPinned } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/client";
import { useT } from "@/lib/i18n";
import { Button } from "./ui";

type Report = { found: number; missed: string[]; remaining: number; suspicious?: string[] };

/** Treasurer tool: the server looks up map pins for places that have an address or map search. */
export default function FindPins({ tripId, missing, onDone }: { tripId: string; missing: number; onDone?: () => void }) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [r, setR] = useState<Report | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      const rep = await api<Report>(`/api/trips/${tripId}/guide/geocode`, "POST");
      setR(rep);
      if (rep.found) onDone?.();
    } catch (e) {
      setErr(t((e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <Button variant="secondary" className="w-full py-1.5 text-xs" onClick={run} disabled={busy}>
        {busy ? <LoaderCircle className="h-3.5 w-3.5 motion-safe:animate-spin" /> : <MapPinned className="h-3.5 w-3.5" />}
        {busy
          ? t("Finding map pins… (about 1 second per place)")
          : missing === 0
            ? t("Check map pins")
            : t("Find map pins ({n} places)", { n: missing })}
      </Button>
      {err && <p className="mt-1 text-neg">{err}</p>}
      {r && (
        <div className="mt-2 rounded-lg bg-white/70 p-2 ring-1 ring-amber-200">
          <p>{t("Added {n} map pins.", { n: r.found })}</p>
          {r.remaining > 0 && <p>{t("{n} places left — press again to continue.", { n: r.remaining })}</p>}
          {r.suspicious && r.suspicious.length > 0 && (
            <>
              <p className="mt-1 font-semibold text-neg">{t("These pins look far from the rest of their day — check them:")}</p>
              <ul className="list-disc pl-4">
                {r.suspicious.map((m, i) => (
                  <li key={i}>{m}</li>
                ))}
              </ul>
            </>
          )}
          {r.missed.length > 0 && (
            <>
              <p className="mt-1 font-semibold">{t("Not found (add the pin by hand: edit the item and paste a Google Maps link):")}</p>
              <ul className="list-disc pl-4">
                {r.missed.map((m, i) => (
                  <li key={i}>{m}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
