"use client";
import { ArrowLeftRight, Download, FileSpreadsheet, Languages, Route, Sheet, Target, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { guideNamesPeople } from "@/lib/who";
import { backupFilename, bundleToBackup } from "@/lib/backup";
import { downloadFile } from "@/lib/client";
import { buildTransactionsCsv } from "@/lib/exportCsv";
import { useT } from "@/lib/i18n";
import type { TripBundle, TripGuide } from "@/lib/types";
import { useDisplay } from "./DisplayCurrency";
import ImportBackup from "./ImportBackup";
import LockSettings from "./LockSettings";
import { Button, cx, Modal, SectionTitle } from "./ui";

export default function TripMenu({
  bundle,
  guide,
  unlocked,
  treasurer = false,
  showPlanner = false,
  onTogglePlanner,
  planFor = null,
  onPlanFor,
  onClose,
  onManage,
  onToast,
}: {
  bundle: TripBundle;
  guide?: TripGuide | null;
  unlocked: boolean;
  treasurer?: boolean;
  showPlanner?: boolean;
  onTogglePlanner?: (on: boolean) => void;
  planFor?: string | null;
  onPlanFor?: (id: string | null) => void;
  onClose: () => void;
  onManage: () => void;
  onToast: (msg: string) => void;
}) {
  const { t, lang, setLang } = useT();
  const d = useDisplay();
  const people = bundle.participants;
  const canFollow = useMemo(() => !!guide && !!onPlanFor && guideNamesPeople(guide, people), [guide, onPlanFor, people]);

  const exportJson = () => {
    downloadFile(backupFilename(bundle.trip.name, "json"), JSON.stringify(bundleToBackup(bundle), null, 2), "application/json");
    onToast(t("Backup downloaded"));
  };
  const [xlsxBusy, setXlsxBusy] = useState(false);
  const exportXlsx = async () => {
    setXlsxBusy(true);
    try {
      const { downloadTripWorkbook } = await import("@/lib/exportXlsx");
      await downloadTripWorkbook({ bundle, guide, t }, backupFilename(bundle.trip.name, "xlsx"));
      onToast(t("Excel file downloaded"));
    } catch {
      onToast(t("Couldn't create the Excel file"));
    } finally {
      setXlsxBusy(false);
    }
  };
  const exportCsv = () => {
    downloadFile(backupFilename(bundle.trip.name, "csv"), buildTransactionsCsv(bundle, t), "text/csv;charset=utf-8");
    onToast(t("Spreadsheet downloaded"));
  };

  return (
    <Modal open onClose={onClose} title={t("Menu")}>
      <SectionTitle>{t("Language")}</SectionTitle>
      <div className="grid grid-cols-2 gap-1 rounded-xl bg-stone-200/70 p-1" role="radiogroup" aria-label={t("Language")}>
        {(
          [
            ["en", "English"],
            ["zh-Hant", "繁體中文"],
          ] as const
        ).map(([code, label]) => (
          <button
            key={code}
            role="radio"
            aria-checked={lang === code}
            onClick={() => setLang(code)}
            className={cx("flex items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-semibold", lang === code ? "bg-surface shadow-sm" : "text-ink-2")}
          >
            {lang === code && <Languages className="h-4 w-4" />}
            {label}
          </button>
        ))}
      </div>

      <SectionTitle>{t("Currency")}</SectionTitle>
      <Button
        variant="secondary"
        className="w-full justify-between"
        onClick={() => {
          onClose();
          d.openPicker();
        }}
      >
        <span className="flex items-center gap-2">
          <ArrowLeftRight className="h-4 w-4" /> {t("Show amounts in…")}
        </span>
        <span className="text-ink-3">{d.code}</span>
      </Button>

      {onTogglePlanner && (
        <>
          <SectionTitle>{t("Tabs")}</SectionTitle>
          <label className="flex items-center gap-3 rounded-xl bg-surface px-3 py-2.5 ring-1 ring-line">
            <Target className="h-4 w-4 shrink-0 text-ink-2" />
            <span className="flex-1">
              <span className="block text-sm font-semibold">{t("Show budget Planner")}</span>
              <span className="block text-xs text-ink-3">{t("Adds the Planner tab for setting and tracking budgets. Saved on this device.")}</span>
            </span>
            <input type="checkbox" role="switch" className="h-5 w-5 accent-teal-700" checked={showPlanner} onChange={(e) => onTogglePlanner(e.target.checked)} />
          </label>
        </>
      )}

      {canFollow && (
        <>
          <SectionTitle>{t("Itinerary")}</SectionTitle>
          <label className="flex items-center gap-3 rounded-xl bg-surface px-3 py-2.5 ring-1 ring-line">
            <Route className="h-4 w-4 shrink-0 text-ink-2" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">{t("Show the plan for")}</span>
              <span className="block text-xs text-ink-3">{t("Fades steps meant for other people, and Now / Up next follows that person. Saved on this device.")}</span>
            </span>
            <select
              className="max-w-[9rem] shrink-0 rounded-lg bg-stone-50 px-2 py-1.5 text-sm font-semibold ring-1 ring-line"
              value={planFor ?? ""}
              onChange={(e) => onPlanFor!(e.target.value || null)}
            >
              <option value="">{t("Everyone")}</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </>
      )}

      <SectionTitle>{t("Backup & export")}</SectionTitle>
      <p className="mb-2 px-1 text-xs text-ink-3">{t("Save a copy to this phone. The backup file can restore the whole trip if anything goes wrong.")}</p>
      <div className="space-y-2">
        <Button variant="secondary" className="w-full justify-start" onClick={exportJson}>
          <Download className="h-4 w-4" /> {t("Download backup (.json)")}
        </Button>
        <Button variant="secondary" className="w-full justify-start" onClick={exportXlsx} disabled={xlsxBusy}>
          <Sheet className="h-4 w-4" /> {xlsxBusy ? t("Preparing…") : t("Download Excel with formulas (.xlsx)")}
        </Button>
        <Button variant="secondary" className="w-full justify-start" onClick={exportCsv}>
          <FileSpreadsheet className="h-4 w-4" /> {t("Download spreadsheet (.csv)")}
        </Button>
        {unlocked && <ImportBackup className="w-full justify-start" onError={onToast} />}
      </div>
      <p className="mt-2 px-1 text-xs text-ink-3">
        {t("The Excel file keeps working offline: balances, family and per-person totals are live formulas, so you can add rows by hand.")}
      </p>
      {unlocked && <p className="mt-2 px-1 text-xs text-ink-3">{t("Restoring creates a new copy of the trip; nothing is overwritten.")}</p>}

      {unlocked && (
        <>
          <SectionTitle>{t("Treasurer")}</SectionTitle>
          <Button variant="secondary" className="w-full justify-start" onClick={onManage}>
            <Users className="h-4 w-4" /> {t("Trip & travellers")}
          </Button>
        </>
      )}

      <LockSettings trip={bundle.trip} treasurer={treasurer} onToast={onToast} />
    </Modal>
  );
}
