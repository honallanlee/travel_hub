"use client";
import { ChevronRight, Database, Lock, LockOpen, Map as MapIcon, Plane, Plus, ReceiptText, Scale, Sparkles, Wallet } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import ImportBackup from "@/components/ImportBackup";
import UnlockModal from "@/components/UnlockModal";
import { Button, Card, Field, inputCls, SectionTitle } from "@/components/ui";
import { useTreasurer } from "@/components/useTreasurer";
import { api } from "@/lib/client";
import { LanguageToggle, useT } from "@/lib/i18n";
import { CURRENCIES, SPLIT_HINT, type SplitBy, type Trip } from "@/lib/types";

const LIST_CACHE = "tms:trips";

/**
 * Home page. The server sends the trip list with the page (no extra round trip); if it
 * couldn't, the copy saved on this phone shows at once while a fresh list loads.
 */
export default function Home({ initial }: { initial?: { trips: Trip[]; storage: string } | null }) {
  const router = useRouter();
  const tr = useTreasurer();
  const { t } = useT();
  const [trips, setTrips] = useState<Trip[] | null>(initial?.trips ?? null);
  const [storage, setStorage] = useState<string>(initial?.storage ?? "");
  const [err, setErr] = useState<string | null>(null);
  const [showUnlock, setShowUnlock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [cur, setCur] = useState("JPY");
  const [splitBy, setSplitBy] = useState<SplitBy>("person");

  const load = useCallback((haveCopy = false) => {
    api<{ trips: Trip[]; storage: string }>("/api/trips")
      .then((r) => {
        setTrips(r.trips);
        setStorage(r.storage);
        try {
          localStorage.setItem(LIST_CACHE, JSON.stringify(r.trips));
        } catch {}
      })
      // With a saved copy on screen, a failed refresh isn't worth an error message.
      .catch((e) => !haveCopy && setErr(e.message));
  }, []);
  useEffect(() => {
    if (initial) {
      try {
        localStorage.setItem(LIST_CACHE, JSON.stringify(initial.trips));
      } catch {}
      return;
    }
    let haveCopy = false;
    try {
      const cached = JSON.parse(localStorage.getItem(LIST_CACHE) ?? "null");
      if (Array.isArray(cached)) {
        setTrips(cached);
        haveCopy = true;
      }
    } catch {}
    load(haveCopy);
  }, [initial, load]);

  const loadDemo = async () => {
    setBusy(true);
    try {
      const trip = await api<Trip>("/api/demo", "POST");
      router.push(`/trips/${trip.id}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const trip = await api<Trip>("/api/trips", "POST", { name, base_currency: cur, split_by: splitBy });
      router.push(`/trips/${trip.id}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto min-h-dvh max-w-md px-4 pb-16 pt-[max(1rem,env(safe-area-inset-top))] lg:max-w-5xl lg:px-8 lg:pt-6">
      <header className="flex items-center justify-between gap-2 py-3">
        <div className="flex items-center gap-2">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand text-white">
            <Plane className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold leading-tight">Travel Hub</h1>
            <p className="text-xs text-ink-3">{t("Your group trip, all in one place")}</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
        <LanguageToggle />
        <button
          onClick={() => (tr.unlocked ? tr.lock() : setShowUnlock(true))}
          className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-surface px-3 py-1.5 text-xs font-semibold ring-1 ring-line"
          aria-label={tr.unlocked ? t("Lock Treasurer Mode") : t("Unlock Treasurer Mode")}
        >
          {tr.unlocked ? <LockOpen className="h-4 w-4 text-brand" /> : <Lock className="h-4 w-4" />}
          {tr.unlocked ? t("Treasurer") : t("View only")}
        </button>
        </div>
      </header>

      {storage === "memory" && (
        <div className="mb-4 flex gap-2 rounded-2xl bg-amber-50 p-3 text-xs text-amber-900 ring-1 ring-amber-200">
          <Database className="h-4 w-4 shrink-0" />
          <p>{t("Running without Supabase — data is kept in memory and resets when the server restarts. Add your Supabase keys to .env.local to persist.")}</p>
        </div>
      )}
      {err && <p className="mb-4 rounded-xl bg-red-50 p-3 text-sm text-neg">{err}</p>}

      {/* Desktop: introduction on the left, trips on the right */}
      <div className="lg:mt-4 lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start lg:gap-8">
      <div className="lg:sticky lg:top-6">
      <Card className="mb-2 p-4 lg:p-6">
        <p className="text-sm leading-relaxed text-ink-2 lg:text-base">
          {t("Travel Hub keeps everything for your group trip in one place — share the trip link and everyone can follow along on their phone.")}
        </p>
        <ul className="mt-3 grid grid-cols-2 gap-2 text-xs">
          {(
            [
              [MapIcon, "Day-by-day itinerary, hotels & travel notes"],
              [Wallet, "Shared cash kitty run by the Treasurer"],
              [ReceiptText, "Split expenses & scan receipts"],
              [Scale, "Family balances & a simple settle-up plan"],
            ] as const
          ).map(([Icon, text]) => (
            <li key={text} className="flex items-start gap-2 rounded-xl bg-stone-50 p-2">
              <Icon className="mt-px h-4 w-4 shrink-0 text-brand" />
              <span className="text-ink-2">{t(text)}</span>
            </li>
          ))}
        </ul>
      </Card>
      </div>
      <div className="lg:[&>*:first-child]:mt-0">

      <SectionTitle>{t("Trips")}</SectionTitle>
      {trips === null ? (
        <Card className="divide-y divide-line overflow-hidden" aria-busy="true" aria-label={t("Loading…")}>
          {[0, 1, 2].map((i) => (
            <div key={i} className="px-4 py-3.5">
              <div className="h-4 w-2/3 animate-pulse rounded bg-stone-200" />
              <div className="mt-2 h-3 w-1/3 animate-pulse rounded bg-stone-100" />
            </div>
          ))}
        </Card>
      ) : trips.length === 0 ? (
        <Card className="p-6 text-center">
          <Sparkles className="mx-auto mb-2 h-8 w-8 text-brand" />
          <p className="font-semibold">{t("No trips yet")}</p>
          <p className="mb-4 mt-1 text-sm text-ink-2">{t("Load a sample Japan trip in yen — families, a cash kitty, card payments and a budget — to try everything out.")}</p>
          <Button onClick={loadDemo} disabled={busy} className="w-full">
            {busy ? t("Loading…") : t("Load Demo Trip Data")}
          </Button>
        </Card>
      ) : (
        <Card className="divide-y divide-line overflow-hidden">
          {trips.map((trip) => (
            <Link key={trip.id} href={`/trips/${trip.id}`} className="flex items-center justify-between px-4 py-3.5 hover:bg-stone-50">
              <div>
                <p className="flex items-center gap-1.5 font-semibold">
                  {trip.locked && <Lock className="h-3.5 w-3.5 shrink-0 text-ink-3" aria-label={t("Locked")} />}
                  {trip.hidden ? <span className="text-ink-2">{t("Private trip")}</span> : trip.name}
                </p>
                <p className="text-xs text-ink-3">{trip.hidden ? t("Tap to unlock with the passcode or a passkey") : t("Base currency {code}", { code: trip.base_currency })}</p>
              </div>
              <ChevronRight className="h-5 w-5 text-ink-3" />
            </Link>
          ))}
        </Card>
      )}

      {tr.unlocked && (
        <>
          <SectionTitle>{t("New trip")}</SectionTitle>
          <Card className="p-4">
            <form onSubmit={create} className="space-y-3">
              <Field label={t("Trip name")}>
                <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("Japan 2026")} required />
              </Field>
              <Field label={t("Base currency")} hint={t("All balances and settlements are calculated in this currency.")}>
                <select className={inputCls} value={cur} onChange={(e) => setCur(e.target.value)}>
                  {CURRENCIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </Field>
              <Field label={t("Split \u201cEqually\u201d by")} hint={t(splitBy === "family" ? SPLIT_HINT.family : SPLIT_HINT.person)}>
                <select className={inputCls} value={splitBy} onChange={(e) => setSplitBy(e.target.value as SplitBy)}>
                  <option value="person">{t("Each traveller")}</option>
                  <option value="family">{t("Each family")}</option>
                </select>
              </Field>
              <Button type="submit" className="w-full" disabled={busy || !name.trim()}>
                <Plus className="h-4 w-4" /> {t("Create trip")}
              </Button>
            </form>
          </Card>
          {trips && trips.length > 0 && (
            <Button variant="ghost" className="mt-3 w-full" onClick={loadDemo} disabled={busy}>
              {t("Load another demo trip")}
            </Button>
          )}
          <SectionTitle>{t("Restore")}</SectionTitle>
          <ImportBackup className="w-full" onError={(m) => setErr(t(m))} />
          <p className="mt-2 px-1 text-xs text-ink-3">{t("Restoring creates a new copy of the trip; nothing is overwritten.")}</p>
        </>
      )}

      </div>
      </div>

      <footer className="mt-10 space-y-1 border-t border-line pt-4 text-center text-xs text-ink-3">
        <p>{t("Travel Hub · made for family trips")}</p>
        <p>{t("Tip: add it to your Home Screen so the trip opens like an app, even without signal.")}</p>
      </footer>

      <UnlockModal open={showUnlock} onClose={() => setShowUnlock(false)} onUnlock={tr.unlock} />
    </main>
  );
}
