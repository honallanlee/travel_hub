"use client";
import {
  ArrowLeft,
  BarChart3,
  Camera,
  CloudOff,
  Coins,
  HandCoins,
  ArrowRightLeft,
  Undo2,
  Database,
  Images,
  Map as MapIcon,
  ListOrdered,
  Lock,
  LockOpen,
  LoaderCircle,
  Menu,
  Plane,
  Plus,
  Receipt,
  Scale,
  Target,
  X,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "@/lib/client";
import { useT } from "@/lib/i18n";
import { computeLedger } from "@/lib/settlement";
import type { Transaction, TripBundle, TripGuide, TxType } from "@/lib/types";
import { cacheThisPage } from "./ServiceWorker";
import InstallHint from "./InstallHint";
import BalancesTab from "./BalancesTab";
import { DisplayCurrencyChip, DisplayCurrencyProvider, useDisplay } from "./DisplayCurrency";
import FeedTab from "./FeedTab";
import GuideTab from "./GuideTab";
import type { TxModalState, TxPrefill } from "./TransactionModal";
import TripLock, { forgetTripOnDevice } from "./TripLock";
import { cx, Toast } from "./ui";
import UnlockModal from "./UnlockModal";
import { useTreasurer } from "./useTreasurer";

/*
 * Tabs and dialogs that aren't on the first screen load on demand, so the trip opens faster
 * on a weak signal. Once the page has loaded they're fetched in the background (see
 * preloadRest), so the service worker has them for offline use too.
 */
const TabLoading = () => (
  <div className="grid place-items-center py-16 text-ink-3" role="status" aria-live="polite">
    <span className="h-6 w-6 animate-spin rounded-full border-2 border-current border-t-transparent" />
  </div>
);
const loadAnalytics = () => import("./AnalyticsTab");
const loadPlanner = () => import("./PlannerTab");
const loadPhotos = () => import("./PhotosTab");
const loadTxModal = () => import("./TransactionModal");
const loadPeople = () => import("./PeopleModal");
const loadMenu = () => import("./TripMenu");
const AnalyticsTab = dynamic(loadAnalytics, { loading: TabLoading });
const PlannerTab = dynamic(loadPlanner, { loading: TabLoading });
const PhotosTab = dynamic(loadPhotos, { loading: TabLoading });
const TransactionModal = dynamic(loadTxModal);
const PeopleModal = dynamic(loadPeople);
const TripMenu = dynamic(loadMenu);
function preloadRest() {
  const go = () =>
    Promise.allSettled([loadAnalytics, loadPlanner, loadPhotos, loadTxModal, loadPeople, loadMenu].map((f) => f()))
      // Hand the new files to the service worker too (it may not have been in control yet).
      .then(() => cacheThisPage());
  if ("requestIdleCallback" in window) window.requestIdleCallback(go, { timeout: 4000 });
  else setTimeout(go, 2000);
}

type Tab = "feed" | "balances" | "photos" | "analytics" | "planner" | "guide";
const TABS: { id: Tab; label: string; icon: typeof Receipt }[] = [
  { id: "feed", label: "Feed", icon: ListOrdered },
  { id: "balances", label: "Settle", icon: Scale },
  { id: "photos", label: "Photos", icon: Images },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
  { id: "planner", label: "Planner", icon: Target },
  { id: "guide", label: "Guide", icon: MapIcon },
];

export type RunMutation = (fn: () => Promise<unknown>, success?: string) => Promise<boolean>;
export type LoadedBundle = TripBundle & { storage?: string };
type Offline = { savedAt: string } | null;

const cacheKey = (id: string) => `tms:cache:${id}`;
const guideCacheKey = (id: string) => `tms:guide:${id}`;
const PLANNER_KEY = "tms:showPlanner";

export default function TripApp({
  tripId,
  initialBundle,
  initialGuide,
}: {
  tripId: string;
  /** sent with the page by the server, so the trip shows without waiting for a second request */
  initialBundle?: LoadedBundle | null;
  initialGuide?: TripGuide | null;
}) {
  const tr = useTreasurer();
  const { t } = useT();
  const [bundle, setBundle] = useState<LoadedBundle | null>(initialBundle ?? null);
  const [offline, setOffline] = useState<Offline>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  /** showing the saved copy while the latest version loads (editing waits until it arrives) */
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<Tab>("feed");
  const [toast, setToast] = useState<string | null>(null);
  const [showUnlock, setShowUnlock] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [fabOpen, setFabOpen] = useState(false);
  const [txModal, setTxModal] = useState<TxModalState | null>(null);
  const [guide, setGuide] = useState<TripGuide | null>(initialGuide ?? null);
  const skipFirstGuideLoad = useRef(initialGuide !== undefined);

  // Trip guide (itinerary). Re-fetched when Treasurer Mode changes, since booking references
  // are only included for the Treasurer. Kept on the device for offline use.
  const loadGuide = useCallback(async () => {
    try {
      const r = await api<{ guide: TripGuide | null }>(`/api/trips/${tripId}/guide`);
      setGuide(r.guide);
      try {
        if (r.guide) localStorage.setItem(guideCacheKey(tripId), JSON.stringify(r.guide));
        else localStorage.removeItem(guideCacheKey(tripId));
      } catch {}
    } catch {
      try {
        const cached = localStorage.getItem(guideCacheKey(tripId));
        if (cached) setGuide(JSON.parse(cached));
      } catch {}
    }
  }, [tripId]);
  useEffect(() => {
    if (skipFirstGuideLoad.current) {
      // Already sent with the page; keep the offline copy up to date. Reload when Treasurer Mode changes.
      skipFirstGuideLoad.current = false;
      try {
        if (initialGuide) localStorage.setItem(guideCacheKey(tripId), JSON.stringify(initialGuide));
      } catch {}
      return;
    }
    loadGuide();
  }, [loadGuide, tr.unlocked]); // eslint-disable-line react-hooks/exhaustive-deps

  // The budget Planner is hidden unless turned on in the menu (saved on this device).
  const [showPlanner, setShowPlanner] = useState(false);
  useEffect(() => {
    try {
      setShowPlanner(localStorage.getItem(PLANNER_KEY) === "1");
    } catch {}
  }, []);
  // Whose itinerary the Guide follows (Settings → Itinerary); everyone's unless chosen. Saved on this device.
  const planKey = `tms:guide-me:${tripId}`;
  const [planFor, setPlanFor] = useState<string | null>(null);
  useEffect(() => {
    try {
      setPlanFor(localStorage.getItem(planKey));
    } catch {}
  }, [planKey]);
  const pickPlanFor = (id: string | null) => {
    setPlanFor(id);
    try {
      if (id) localStorage.setItem(planKey, id);
      else localStorage.removeItem(planKey);
    } catch {}
  };
  const togglePlanner = (on: boolean) => {
    setShowPlanner(on);
    try {
      localStorage.setItem(PLANNER_KEY, on ? "1" : "0");
    } catch {}
    if (!on && tab === "planner") setTab("feed");
  };
  useEffect(() => {
    if (tab === "planner" && !showPlanner) {
      try {
        if (localStorage.getItem(PLANNER_KEY) !== "1") setTab("feed");
      } catch {
        setTab("feed");
      }
    }
  }, [tab, showPlanner]);

  const visibleTabs = TABS.filter((x) => (x.id !== "guide" || guide) && (x.id !== "planner" || showPlanner));

  /**
   * Loads the trip and keeps a copy on this device. If the server or database is
   * unreachable ("fallout mode"), the last saved copy is shown read-only instead.
   */
  const reload = useCallback(async () => {
    try {
      const fresh = await api<LoadedBundle>(`/api/trips/${tripId}`);
      setBundle(fresh);
      setOffline(null);
      setLoadErr(null);
      cacheThisPage();
      try {
        localStorage.setItem(cacheKey(tripId), JSON.stringify({ savedAt: new Date().toISOString(), bundle: fresh }));
      } catch {}
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) {
        // Locked trip and this device has no access (or it was revoked): forget the saved copy.
        forgetTripOnDevice(tripId);
        setBundle(null);
        setLocked(true);
        return;
      }
      const notFound = e instanceof ApiError && e.status === 404;
      let cached: { savedAt: string; bundle: LoadedBundle } | null = null;
      try {
        cached = notFound ? null : JSON.parse(localStorage.getItem(cacheKey(tripId)) ?? "null");
      } catch {}
      if (cached?.bundle) {
        setBundle({ ...cached.bundle, photos: cached.bundle.photos ?? [] });
        setOffline({ savedAt: cached.savedAt });
      } else setLoadErr((e as Error).message);
    }
  }, [tripId]);

  useEffect(() => {
    if (initialBundle) {
      // Already sent with the page: just keep the offline copy up to date.
      try {
        localStorage.setItem(cacheKey(tripId), JSON.stringify({ savedAt: new Date().toISOString(), bundle: initialBundle }));
      } catch {}
      cacheThisPage();
    } else {
      // Show the copy saved on this phone straight away (read-only) while the latest loads.
      try {
        const cached = JSON.parse(localStorage.getItem(cacheKey(tripId)) ?? "null") as { savedAt: string; bundle: LoadedBundle } | null;
        if (cached?.bundle) {
          setBundle({ ...cached.bundle, photos: cached.bundle.photos ?? [] });
          setRefreshing(true);
        }
      } catch {}
      reload().finally(() => setRefreshing(false));
    }
    try {
      const saved = localStorage.getItem("tms:tab") as Tab | null;
      if (saved && TABS.some((x) => x.id === saved)) setTab(saved);
    } catch {}
  }, [reload]);

  useEffect(() => {
    preloadRest();
  }, []);

  const selectTab = (id: Tab) => {
    setTab(id);
    window.scrollTo({ top: 0 });
    try {
      localStorage.setItem("tms:tab", id);
    } catch {}
  };

  const run: RunMutation = useCallback(
    async (fn, success) => {
      try {
        await fn();
        await reload();
        if (success) setToast(t(success));
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          tr.expire();
          setToast(t("Session expired — unlock again"));
        } else setToast(t((e as Error).message));
        return false;
      }
    },
    [reload, tr, t],
  );

  const ledger = useMemo(() => (bundle ? computeLedger(bundle) : null), [bundle]);
  const canEdit = tr.unlocked && !offline && !refreshing;

  const openNew = (type: TxType, scanFile?: File, prefill?: TxPrefill) => {
    setFabOpen(false);
    setTxModal({ mode: "new", type, scanFile, prefill });
  };
  const openEdit = (tx: Transaction) => canEdit && setTxModal({ mode: "edit", tx });

  if (locked) return <TripLock tripId={tripId} />;
  if (loadErr && !bundle) {
    return (
      <main className="mx-auto max-w-md p-6 text-center">
        <p className="mb-4 text-neg">{loadErr}</p>
        <Link href="/" className="text-brand underline">
          {t("Back to trips")}
        </Link>
      </main>
    );
  }
  if (!bundle || !ledger) {
    return (
      <main className="mx-auto flex max-w-md flex-col items-center gap-2 p-10 text-center text-ink-3">
        <LoaderCircle className="h-6 w-6 text-brand motion-safe:animate-spin" aria-hidden />
        {t("Loading trip…")}
      </main>
    );
  }

  const cur = bundle.trip.base_currency;

  return (
    <DisplayCurrencyProvider base={cur} tripId={bundle.trip.id}>
      {/* Phones: one column with a bottom tab bar. Desktop (lg+): a left sidebar and wide content. */}
      <div className="mx-auto min-h-dvh max-w-md pb-28 lg:max-w-none lg:pb-12 lg:pl-60">
        <header className="sticky top-0 z-30 border-b border-line bg-bg/90 px-3 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] backdrop-blur lg:px-0 lg:py-3">
          <div className="flex items-center gap-1.5 lg:mx-auto lg:max-w-6xl lg:gap-3 lg:px-8">
            <Link href="/" className="rounded-full p-2 text-ink-2 hover:bg-stone-200 lg:hidden" aria-label={t("All trips")}>
              <ArrowLeft className="h-5 w-5" />
            </Link>
            <div className="min-w-0 flex-1">
              <h1 className="line-clamp-2 break-words text-[15px] font-bold leading-snug lg:text-xl" title={bundle.trip.name}>
                {bundle.trip.name}
              </h1>
              <div className="flex items-center gap-1.5 text-xs text-ink-3">
                <DisplayCurrencyChip />
                <span>{t("{n} travellers", { n: bundle.participants.length })}</span>
              </div>
            </div>
            <button
              onClick={() => (tr.unlocked ? tr.lock().then(() => setToast(t("Treasurer Mode locked"))) : setShowUnlock(true))}
              className={cx(
                "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-semibold ring-1",
                tr.unlocked ? "bg-teal-50 text-brand ring-teal-200" : "bg-surface text-ink-2 ring-line",
              )}
              aria-label={tr.unlocked ? t("Lock Treasurer Mode") : t("Unlock Treasurer Mode")}
            >
              {tr.unlocked ? <LockOpen className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
              {tr.unlocked ? t("Treasurer") : t("View only")}
            </button>
            <button onClick={() => setShowMenu(true)} className="rounded-full p-2 text-ink-2 hover:bg-stone-200" aria-label={t("Menu")}>
              <Menu className="h-5 w-5" />
            </button>
          </div>
        </header>

        <div className="lg:mx-auto lg:max-w-6xl lg:px-5">
        {offline && (
          <div className="mx-3 mt-3 flex gap-2 rounded-xl bg-red-50 p-2.5 text-xs text-red-900 ring-1 ring-red-200">
            <CloudOff className="h-4 w-4 shrink-0" />
            <span>
              {t("Can't reach the server — showing the copy saved on this device ({time}). Editing is paused.", {
                time: new Date(offline.savedAt).toLocaleString(),
              })}{" "}
              <button className="font-semibold underline" onClick={reload}>
                {t("Retry")}
              </button>
            </span>
          </div>
        )}
        {bundle.storage === "memory" && !offline && (
          <div className="mx-3 mt-3 flex gap-2 rounded-xl bg-amber-50 p-2.5 text-xs text-amber-900 ring-1 ring-amber-200">
            <Database className="h-4 w-4 shrink-0" /> {t("In-memory demo storage — data resets when the server restarts.")}
          </div>
        )}
        <ConversionNote />
        <InstallHint />

        <main className="px-3 pt-4 lg:pt-6">
          {tab === "feed" && (
            <FeedTab
              bundle={bundle}
              ledger={ledger}
              unlocked={canEdit}
              onEdit={openEdit}
              onDelete={(tx) => {
                if (confirm(t('Delete "{name}"? This cannot be undone.', { name: tx.title })))
                  run(() => api(`/api/transactions/${tx.id}`, "DELETE"), "Deleted");
              }}
              onAddFirst={() => setShowPeople(true)}
            />
          )}
          {tab === "balances" && (
            <BalancesTab
              bundle={bundle}
              ledger={ledger}
              unlocked={canEdit}
              onRecord={(type, prefill) => openNew(type, undefined, prefill)}
              onCopied={() => setToast(t("Copied — paste into WhatsApp"))}
            />
          )}
          {tab === "photos" && <PhotosTab bundle={bundle} unlocked={canEdit} offline={!!offline} run={run} />}
          {tab === "analytics" && (
            <AnalyticsTab bundle={bundle} unlocked={canEdit} run={run} onRecordPayment={(prefill) => openNew("CASH_EXPENSE", undefined, prefill)} />
          )}
          {tab === "planner" && showPlanner && <PlannerTab bundle={bundle} unlocked={canEdit} run={run} />}
          {tab === "guide" && guide && (
            <GuideTab
              tripId={tripId}
              people={bundle.participants}
              planFor={planFor}
              onPlanFor={pickPlanFor}
              onRefresh={loadGuide}
              guide={guide}
              unlocked={tr.unlocked}
              canEdit={canEdit}
              onSave={async (next) => {
                const ok = await run(() => api(`/api/trips/${tripId}/guide`, "PUT", next), "Guide saved");
                await loadGuide();
                return ok;
              }}
            />
          )}
          {tab === "guide" && !guide && <PlannerTab bundle={bundle} unlocked={canEdit} run={run} />}
        </main>
        </div>

        {/* Floating add button (Treasurer Mode) — hidden on the Guide tab, where it would cover the edit controls */}
        {canEdit && tab !== "guide" && (
          <div className="fixed bottom-20 right-[max(1rem,calc(50vw-14rem+1rem))] z-40 flex flex-col items-end gap-2 lg:bottom-8 lg:right-8">
            {fabOpen && (
              <div className="mb-1 flex flex-col items-end gap-2">
                <FabItem icon={Receipt} label={t("Log Expense")} onClick={() => openNew("CASH_EXPENSE")} />
                <label className="flex cursor-pointer items-center gap-2 rounded-full bg-surface py-2 pl-4 pr-3 text-sm font-semibold shadow-lg ring-1 ring-line">
                  {t("Scan Receipt")} <Camera className="h-5 w-5 text-brand" />
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/*"
                    capture="environment"
                    className="sr-only"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) openNew("CASH_EXPENSE", f);
                    }}
                  />
                </label>
                <FabItem icon={Coins} label={t("Log Cash Deposit")} onClick={() => openNew("CASH_DEPOSIT")} />
                <FabItem icon={HandCoins} label={t("Pay out from kitty")} onClick={() => openNew("CASH_PAYOUT")} />
                <FabItem icon={ArrowRightLeft} label={t("Record settle-up payment")} onClick={() => openNew("TRANSFER")} />
                <FabItem icon={Undo2} label={t("Log refund")} onClick={() => openNew("REFUND")} />
              </div>
            )}
            <button
              onClick={() => setFabOpen((o) => !o)}
              className="flex h-14 items-center gap-2 rounded-full bg-brand px-5 font-semibold text-white shadow-xl shadow-teal-900/20"
              aria-expanded={fabOpen}
              aria-label={t("Add")}
            >
              {fabOpen ? <X className="h-5 w-5" /> : <Plus className="h-5 w-5" />}
              {fabOpen ? t("Close") : t("Add")}
            </button>
          </div>
        )}

        <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:inset-y-0 lg:right-auto lg:flex lg:w-60 lg:flex-col lg:border-r lg:border-t-0 lg:pb-0">
          {/* Desktop sidebar header */}
          <Link href="/" className="hidden items-center gap-2.5 px-5 pb-4 pt-5 lg:flex" aria-label={t("All trips")}>
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand text-white">
              <Plane className="h-5 w-5" />
            </span>
            <span>
              <span className="block font-bold leading-tight">Travel Hub</span>
              <span className="flex items-center gap-1 text-xs text-ink-3">
                <ArrowLeft className="h-3 w-3" /> {t("All trips")}
              </span>
            </span>
          </Link>
          <div className={cx("mx-auto grid max-w-md lg:mx-0 lg:flex lg:max-w-none lg:flex-col lg:gap-1 lg:px-3", visibleTabs.length === 6 ? "grid-cols-6" : "grid-cols-5")}>
            {visibleTabs.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => selectTab(id)}
                className={cx(
                  "flex min-w-0 flex-col items-center gap-0.5 py-2.5 font-medium lg:flex-row lg:gap-3 lg:rounded-xl lg:px-3 lg:text-sm",
                  visibleTabs.length === 6 ? "text-[10px]" : "text-[11px]",
                  tab === id ? "text-brand lg:bg-teal-50" : "text-ink-3 lg:hover:bg-stone-100 lg:hover:text-ink",
                )}
                aria-current={tab === id ? "page" : undefined}
              >
                <Icon className="h-5 w-5" />
                {t(label)}
              </button>
            ))}
          </div>
        </nav>

        <UnlockModal open={showUnlock} onClose={() => setShowUnlock(false)} onUnlock={tr.unlock} />
        {showMenu && (
          <TripMenu
            bundle={bundle}
            guide={guide}
            unlocked={canEdit}
            treasurer={tr.unlocked}
            showPlanner={showPlanner}
            onTogglePlanner={togglePlanner}
            planFor={planFor}
            onPlanFor={pickPlanFor}
            onClose={() => setShowMenu(false)}
            onManage={() => {
              setShowMenu(false);
              setShowPeople(true);
            }}
            onToast={setToast}
          />
        )}
        {showPeople && canEdit && <PeopleModal bundle={bundle} run={run} onClose={() => setShowPeople(false)} />}
        {txModal && canEdit && (
          <TransactionModal
            key={txModal.mode === "edit" ? txModal.tx.id : "new"}
            state={txModal}
            bundle={bundle}
            run={run}
            onClose={() => setTxModal(null)}
            timezone={guide?.timezone}
          />
        )}
        <Toast message={toast} onDone={() => setToast(null)} />
      </div>
    </DisplayCurrencyProvider>
  );
}

function FabItem({ icon: Icon, label, onClick }: { icon: typeof Receipt; label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex items-center gap-2 rounded-full bg-surface py-2 pl-4 pr-3 text-sm font-semibold shadow-lg ring-1 ring-line">
      {label} <Icon className="h-5 w-5 text-brand" />
    </button>
  );
}

function ConversionNote() {
  const d = useDisplay();
  const { t } = useT();
  if (!d.converted) return null;
  return (
    <button onClick={d.openPicker} className="mx-3 mt-3 block w-[calc(100%-1.5rem)] rounded-xl bg-sky-50 px-3 py-2 text-left text-xs text-sky-900 ring-1 ring-sky-200">
      {t("Showing amounts in {code} at 1 {base} = {rate} {code}.", { code: d.code, base: d.base, rate: d.rate.toPrecision(4) })}{" "}
      {d.rateInfo?.manual ? t("(your rate)") : d.rateInfo?.date ? `(${d.rateInfo.date})` : ""} {t("Recorded & settled in {base}.", { base: d.base })}
    </button>
  );
}
