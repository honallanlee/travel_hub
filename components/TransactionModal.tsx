"use client";
import { AlertTriangle, Camera, ImageUp, Loader2, Plus, Receipt, RefreshCw, Sparkles, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, MAX_RECEIPT_PARTS, prepareImage, prepareReceiptImage, receiptPartsForOcr, stitchReceipt } from "@/lib/client";
import { computeLedger, currencyDecimals, formatMoney, round2, roundTo, shareWeights, splitByLineItems, splitByWeights, splitEquallyBy, toCents } from "@/lib/settlement";
import { CATEGORIES, CURRENCIES, type OcrResult, type Split, type Transaction, type TripBundle, type TxType } from "@/lib/types";
import { todayIn } from "@/lib/dates";
import { itemText, needsTranslation } from "@/lib/itemText";
import { useT } from "@/lib/i18n";
import type { RunMutation } from "./TripApp";
import { Button, cx, Field, inputBase, inputCls, Modal } from "./ui";

/** Pre-filled values, e.g. from a "Record payment" button on the settlement plan. */
export type TxPrefill = {
  amount?: number;
  personId?: string;
  receiverId?: string;
  title?: string;
  singleDeposit?: boolean;
  category?: string;
  date?: string;
  /** custom split: participant id → amount in the trip currency */
  custom?: Record<string, number>;
  /** a planned/prepaid cost this payment settles; it is marked "recorded" once the expense is saved */
  prepaidId?: string;
};
export type TxModalState = { mode: "new"; type: TxType; scanFile?: File; prefill?: TxPrefill } | { mode: "edit"; tx: Transaction };
type SplitMode = "equal" | "custom" | "items";
type ItemDraft = { key: number; description: string; en?: string; zh?: string; amount: string; assignees: string[] };

const TYPE_OPTIONS: { type: TxType; label: string; hint: string }[] = [
  { type: "CASH_EXPENSE", label: "Kitty cash", hint: "Treasurer paid from the cash pool (default)" },
  { type: "CARD_EXPENSE", label: "Card", hint: "Someone paid by card / transfer — they get credited" },
  { type: "CASH_DEPOSIT", label: "Deposit", hint: "Cash handed to the Treasurer" },
  { type: "CASH_PAYOUT", label: "Payout", hint: "Kitty cash handed to someone — paying them back, or settling up" },
  { type: "TRANSFER", label: "Settle-up", hint: "One person paid another directly (cash, bank transfer, PayPay…) — the kitty isn't involved" },
  { type: "REFUND", label: "Refund", hint: "Money back from a shop — shares are given back to the people who paid" },
];

let itemKey = 0;

function initialState(state: TxModalState, bundle: TripBundle, timezone?: string) {
  const base = bundle.trip.base_currency;
  const everyone = bundle.participants.map((p) => p.id);
  const treasurer = bundle.participants.find((p) => p.is_treasurer)?.id ?? bundle.participants[0]?.id ?? "";
  if (state.mode === "new") {
    const pre = state.prefill ?? {};
    return {
      type: state.type,
      title: pre.title ?? "",
      category: pre.category ?? ("Food & Drink" as string),
      amount: pre.amount ? String(pre.amount) : "",
      currency: base,
      rate: "1",
      paidBy: pre.personId ?? treasurer,
      date: pre.date ?? todayIn(timezone),
      mode: (pre.custom ? "custom" : "equal") as SplitMode,
      selected: pre.custom ? Object.keys(pre.custom) : everyone,
      custom: Object.fromEntries(Object.entries(pre.custom ?? {}).map(([id, v]) => [id, String(v)])) as Record<string, string>,
      items: [] as ItemDraft[],
    };
  }
  const tx = state.tx;
  const ids = tx.splits.map((s) => s.participant_id);
  const shares = tx.splits.map((s) => s.share_amount_base);
  const hasAssigned = tx.line_items?.some((li) => li.assignees?.length);
  // "Equally" also covers a per-family equal split, when that is the trip's rule
  const familyEqual =
    bundle.trip.split_by === "family" &&
    shares.length > 0 &&
    splitEquallyBy(round2(shares.reduce((a, b) => a + b, 0)), ids, bundle.participants, "family", 2).every(
      (s, i) => Math.abs(s.share_amount_base - shares[i]) <= 0.011 * Math.max(1, ids.length),
    );
  const isEqual = (shares.length > 0 && Math.max(...shares) - Math.min(...shares) <= 0.011) || familyEqual;
  const mode: SplitMode = hasAssigned ? "items" : isEqual || shares.length === 0 ? "equal" : "custom";
  return {
    type: tx.type,
    title: tx.title,
    category: tx.category,
    amount: String(tx.amount_local),
    currency: tx.currency,
    rate: String(tx.exchange_rate_to_base),
    paidBy: tx.paid_by_participant_id ?? treasurer,
    date: tx.occurred_at.slice(0, 10),
    mode,
    selected: ids.length ? ids : everyone,
    custom: Object.fromEntries(tx.splits.map((s) => [s.participant_id, String(round2(s.share_amount_base / (tx.exchange_rate_to_base || 1)))])),
    items: (tx.line_items ?? []).map((li) => ({
      key: ++itemKey,
      description: li.description,
      en: li.en,
      zh: li.zh,
      amount: String(li.amount),
      assignees: li.assignees ?? [],
    })),
  };
}

export default function TransactionModal({
  state,
  bundle,
  run,
  onClose,
  timezone,
}: {
  state: TxModalState;
  bundle: TripBundle;
  run: RunMutation;
  onClose: () => void;
  /** trip time zone (from the guide), so new entries default to the local date there */
  timezone?: string;
}) {
  const { t } = useT();
  const base = bundle.trip.base_currency;
  const people = bundle.participants;
  const splitBy = bundle.trip.split_by === "family" ? "family" : "person";
  const nameOf = useMemo(() => Object.fromEntries(people.map((p) => [p.id, p.name])), [people]);
  const init = useMemo(() => initialState(state, bundle, timezone), []); // eslint-disable-line react-hooks/exhaustive-deps

  const [type, setType] = useState<TxType>(init.type);
  const [title, setTitle] = useState(init.title);
  const [category, setCategory] = useState(init.category);
  const [amount, setAmount] = useState(init.amount);
  const [currency, setCurrency] = useState(init.currency);
  const [rate, setRate] = useState(init.rate);
  const [rateMsg, setRateMsg] = useState<string | null>(null);
  const [paidBy, setPaidBy] = useState(init.paidBy);
  const [date, setDate] = useState(init.date);
  const [mode, setMode] = useState<SplitMode>(init.mode);
  const [selected, setSelected] = useState<string[]>(init.selected);
  const [custom, setCustom] = useState<Record<string, string>>(init.custom);
  const [items, setItems] = useState<ItemDraft[]>(init.items);
  const [scanning, setScanning] = useState(false);
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  // Receipt photos waiting to be uploaded on save: one, or several parts of a long receipt
  // (top to bottom), which are read together and saved as one tall picture. Or the one already linked.
  const [parts, setParts] = useState<File[]>([]);
  const receiptFile = parts[0] ?? null;
  const [receiptUrl, setReceiptUrl] = useState<string | null>(state.mode === "edit" ? state.tx.receipt_url : null);
  const [scannedParts, setScannedParts] = useState<File[] | null>(null);
  const scannedAll = !!scannedParts && scannedParts.length === parts.length && scannedParts.every((f, i) => f === parts[i]);
  const partUrls = useMemo(() => parts.map((f) => URL.createObjectURL(f)), [parts]);
  useEffect(() => () => partUrls.forEach((u) => URL.revokeObjectURL(u)), [partUrls]);
  const preview = partUrls[0] ?? null;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scannedOnce = useRef(false);

  const isDeposit = type === "CASH_DEPOSIT";
  const isPayout = type === "CASH_PAYOUT";
  const isSettle = type === "TRANSFER";
  const isRefund = type === "REFUND";
  /** Deposits, payouts and settle-ups only move money between people: no category, receipt or split. */
  const isTransfer = isDeposit || isPayout || isSettle;
  const isSpend = type === "CASH_EXPENSE" || type === "CARD_EXPENSE";
  // Settle-up receiver; refund recipient ("" = cash back into the kitty).
  const [receiver, setReceiver] = useState<string>(() =>
    state.mode === "edit"
      ? (state.tx.type === "TRANSFER" ? state.tx.splits[0]?.participant_id : "") ?? ""
      : state.prefill?.receiverId ?? people.find((p) => p.id !== init.paidBy)?.id ?? "",
  );
  const [refundTo, setRefundTo] = useState<string>(() =>
    state.mode === "edit" && state.tx.type === "REFUND" ? state.tx.paid_by_participant_id ?? "" : "",
  );
  // Split payment: part kitty cash, part someone's card (new expenses only).
  const [splitPay, setSplitPay] = useState(false);
  const [cardPart, setCardPart] = useState("");
  const [cardPayer, setCardPayer] = useState<string>(() => people.find((p) => !p.is_treasurer)?.id ?? people[0]?.id ?? "");
  // New deposits default to "everyone puts in the same amount"; editing an existing deposit is always one person.
  const [depositMode, setDepositMode] = useState<"everyone" | "single">(
    state.mode === "new" && !state.prefill?.singleDeposit ? "everyone" : "single",
  );
  // Current balances, to show how much a payout recipient is owed.
  const ledger = useMemo(() => computeLedger(bundle), [bundle]);
  const [depositors, setDepositors] = useState<string[]>(() => people.map((p) => p.id));
  const groupDeposit = isDeposit && depositMode === "everyone";
  const foreign = currency !== base;
  const amountLocal = Number(amount) || 0;
  const rateNum = foreign ? Number(rate) || 0 : 1;
  const baseDec = currencyDecimals(base);
  const amountBase = roundTo(amountLocal * rateNum, baseDec);

  // ---- receipt OCR ---------------------------------------------------------
  const scan = useCallback(
    async (files: File[]) => {
      setScanning(true);
      setScanMsg(null);
      setScannedParts(files);
      setParts(files);
      try {
        const blobs = await receiptPartsForOcr(files);
        const fd = new FormData();
        blobs.forEach((b, i) => fd.append("file", b, `receipt-${i + 1}.jpg`));
        const res = await fetch("/api/ocr", { method: "POST", body: fd, credentials: "same-origin" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new ApiError(data.error ?? "Scan failed", res.status);
        const r = data as OcrResult;
        if (r.merchant) setTitle(r.merchant);
        if (r.date) setDate(r.date);
        if (r.total) setAmount(String(r.total));
        if (r.category) setCategory(r.category);
        if (r.currency) {
          setCurrency(r.currency);
          if (r.currency === base) setRate("1");
        }
        if (r.line_items.length) {
          setItems(r.line_items.map((li) => ({ key: ++itemKey, description: li.description, en: li.en, zh: li.zh, amount: String(li.amount), assignees: [] })));
          setMode("items");
        }
        setScanMsg(
          (files.length > 1
            ? t("Read {n} items from {parts} photos of the receipt — check the details.", { n: r.line_items.length, parts: files.length })
            : t("Read {n} items from the receipt — check the details.", { n: r.line_items.length })) +
            (r.currency && r.currency !== base ? " " + t("Set the {from}→{to} rate.", { from: r.currency, to: base }) : ""),
        );
      } catch (e) {
        setScanMsg(t((e as Error).message));
      } finally {
        setScanning(false);
      }
    },
    [base, t],
  );

  useEffect(() => {
    if (state.mode === "new" && state.scanFile && !scannedOnce.current) {
      scannedOnce.current = true;
      scan([state.scanFile]);
    }
  }, [state, scan]);
  /** Attach receipt photo(s) without reading them (uploaded when the entry is saved); replaces any before. */
  const attachReceipt = (files: File[]) => {
    setParts(files.slice(0, MAX_RECEIPT_PARTS));
    setScanMsg(files.length > MAX_RECEIPT_PARTS ? t("Up to {n} photos per receipt.", { n: MAX_RECEIPT_PARTS }) : null);
  };
  /** Add the next part of a long receipt (below the ones already taken). */
  const addPart = (files: File[]) => {
    setParts((p) => [...p, ...files].slice(0, MAX_RECEIPT_PARTS));
    setScanMsg(parts.length + files.length > MAX_RECEIPT_PARTS ? t("Up to {n} photos per receipt.", { n: MAX_RECEIPT_PARTS }) : null);
  };
  const removePart = (i: number) => setParts((p) => p.filter((_, j) => j !== i));
  const removeReceipt = () => {
    setParts([]);
    setReceiptUrl(null);
    setScannedParts(null);
    setScanMsg(null);
  };
  const receiptShown = preview ?? (receiptUrl ? `${receiptUrl}?size=thumb` : null);

  /** Uploads a newly attached receipt, runs `send` with its link, and removes the upload again if saving fails. */
  const withReceipt = async <R,>(send: (url: string | null) => Promise<R>): Promise<R> => {
    let uploaded: string | null = null;
    if (receiptFile && !isTransfer) {
      // several parts are joined top to bottom into one tall picture
      const source = parts.length > 1 ? await stitchReceipt(parts) : receiptFile;
      const fullBlob = await prepareReceiptImage(source);
      const dims = await createImageBitmap(fullBlob).then((b) => ({ width: b.width, height: b.height })).catch(() => ({ width: 0, height: 0 }));
      const thumb = await prepareImage(parts[0], 480, 0.75);
      const fd = new FormData();
      fd.append("file", fullBlob, "receipt.jpg");
      fd.append("thumb", thumb.blob, "thumb.jpg");
      fd.append("width", String(dims.width));
      fd.append("height", String(dims.height));
      fd.append("trip_id", bundle.trip.id);
      fd.append("kind", "receipt");
      fd.append("caption", title.trim().slice(0, 200));
      const res = await fetch("/api/media", { method: "POST", body: fd, credentials: "same-origin" });
      const data = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!res.ok || !data.id) throw new ApiError(data.error ?? "Receipt upload failed", res.status);
      uploaded = `/api/media/${data.id}`;
    }
    try {
      return await send(isTransfer ? null : uploaded ?? receiptUrl);
    } catch (e) {
      if (uploaded) await api(`${uploaded}`, "DELETE").catch(() => {});
      throw e;
    }
  };

  // ---- split preview ------------------------------------------------------
  // each ticked person's fraction under the per-family rule, e.g. "1/3", "1/6"
  const fractionOf = useMemo(() => {
    const order = people.map((p) => p.id).filter((id) => selected.includes(id));
    const w = shareWeights(order, people, splitBy);
    const sum = w.reduce((a, b) => a + b, 0);
    return Object.fromEntries(order.map((id, i) => [id, fraction(w[i] / sum)]));
  }, [people, selected, splitBy]);
  const splitResult = useMemo((): { splits: Split[]; problem: string | null; note?: string } => {
    if (isTransfer) return { splits: [], problem: null };
    if (amountBase <= 0) return { splits: [], problem: t("Enter an amount") };
    if (mode === "equal") {
      if (selected.length === 0) return { splits: [], problem: t("Pick at least one person") };
      const order = people.map((p) => p.id).filter((id) => selected.includes(id));
      return { splits: splitEquallyBy(amountBase, order, people, splitBy, baseDec), problem: null };
    }
    if (mode === "custom") {
      const weights: Record<string, number> = {};
      let sum = 0;
      for (const p of people) {
        const v = Number(custom[p.id]) || 0;
        if (v > 0) {
          weights[p.id] = v;
          sum += v;
        }
      }
      const remaining = round2(amountLocal - sum);
      if (Object.keys(weights).length === 0) return { splits: [], problem: t("Enter at least one amount") };
      if (Math.abs(toCents(remaining)) > 0)
        return {
          splits: splitByWeights(amountBase, weights, baseDec),
          problem:
            remaining > 0
              ? t("{amount} left to assign", { amount: formatMoney(remaining, currency) })
              : t("{amount} over the total", { amount: formatMoney(-remaining, currency) }),
        };
      return { splits: splitByWeights(amountBase, weights, baseDec), problem: null };
    }
    // items
    const parsed = items.map((i) => ({ amount: Number(i.amount) || 0, assignees: i.assignees }));
    if (parsed.every((i) => i.amount <= 0)) return { splits: [], problem: t("Add receipt items") };
    const { splits, unassignedAmount } = splitByLineItems(amountBase, parsed, baseDec);
    const subtotal = round2(parsed.reduce((a, i) => a + Math.max(0, i.amount), 0));
    const extra = round2(amountLocal - subtotal);
    const note =
      Math.abs(extra) >= 0.01
        ? t(extra > 0 ? "{amount} tax/tip/service shared proportionally" : "{amount} discount shared proportionally", {
            amount: formatMoney(Math.abs(extra), currency),
          })
        : undefined;
    if (unassignedAmount > 0)
      return { splits, problem: t("{amount} of items not assigned to anyone", { amount: formatMoney(unassignedAmount, currency) }), note };
    return { splits, problem: null, note };
  }, [isTransfer, amountBase, amountLocal, mode, selected, custom, items, people, currency, baseDec, t]);

  const formProblem =
    people.length === 0
      ? t("Add travellers first (Menu → Trip & travellers)")
      : !isTransfer && !title.trim()
        ? t("Add a description")
        : amountLocal <= 0
          ? t("Enter an amount")
          : foreign && rateNum <= 0
            ? t("Enter the exchange rate")
            : groupDeposit && depositors.length === 0
              ? t("Pick at least one person")
              : (type !== "CASH_EXPENSE" && !isRefund && !groupDeposit && !(isSpend && splitPay) && !paidBy)
                ? t("Choose who paid")
                : isSettle && (!receiver || receiver === paidBy)
                  ? t("Choose who received the payment")
                  : isSpend && splitPay && !(Number(cardPart) > 0 && Number(cardPart) < amountLocal)
                    ? t("The card part must be less than the total")
                    : splitResult.problem;
  const depositorIds = people.map((p) => p.id).filter((id) => depositors.includes(id));
  const totalBase = groupDeposit ? amountBase * depositorIds.length : amountBase;

  const save = async () => {
    if (formProblem) return setError(formProblem);
    setSaving(true);
    setError(null);
    const lineItems =
      !isTransfer && items.length
        ? items
            .filter((i) => i.description.trim() || Number(i.amount))
            .map((i) => ({
              description: i.description.trim() || "Item",
              ...(i.en ? { en: i.en } : {}),
              ...(i.zh ? { zh: i.zh } : {}),
              amount: Number(i.amount) || 0,
              assignees: mode === "items" ? i.assignees : [],
            }))
        : null;
    // Items typed by hand (or scanned before translations existed) get English + 繁中 names.
    // Best effort: if translation is unavailable, the entry is saved with the original wording.
    if (lineItems?.some(needsTranslation)) {
      const todo = lineItems.filter(needsTranslation);
      try {
        const r = await api<{ items: { en: string; zh: string }[] }>("/api/translate", "POST", { texts: todo.map((x) => x.description) });
        todo.forEach((x, i) => {
          if (r.items[i]?.en) x.en = r.items[i].en;
          if (r.items[i]?.zh) x.zh = r.items[i].zh;
        });
      } catch {}
    }
    const payload = {
      trip_id: bundle.trip.id,
      type,
      title:
        title.trim() ||
        (isDeposit ? t("Cash deposit") : isPayout ? t("Paid from kitty") : isSettle ? t("Settle-up payment") : isRefund ? t("Refund") : ""),
      category,
      amount_local: amountLocal,
      currency,
      exchange_rate_to_base: rateNum,
      paid_by_participant_id: type === "CASH_EXPENSE" ? null : isRefund ? refundTo || null : paidBy,
      occurred_at: date,
      line_items: lineItems,
      splits: isSettle ? [{ participant_id: receiver, share_amount_base: amountBase }] : splitResult.splits,
    };
    const ok = isSpend && splitPay && state.mode === "new"
      ? await run(
          () =>
            withReceipt((receipt_url) => api("/api/transactions/split-payment", "POST", {
              ...payload,
              receipt_url,
              card_amount_local: Number(cardPart),
              card_paid_by_participant_id: cardPayer,
              title_kitty: `${payload.title} (${t("kitty part")})`,
              title_card: `${payload.title} (${t("card part")})`,
            })),
          "Split payment logged",
        )
      : groupDeposit
      ? await run(
          () =>
            api("/api/transactions/deposits", "POST", {
              trip_id: bundle.trip.id,
              title: payload.title,
              amount_local: amountLocal,
              currency,
              exchange_rate_to_base: rateNum,
              occurred_at: date,
              participant_ids: depositorIds,
            }),
          "Deposits logged",
        )
      : await run(
          () =>
            withReceipt((receipt_url) =>
              state.mode === "edit"
                ? api(`/api/transactions/${state.tx.id}`, "PUT", { ...payload, receipt_url })
                : api<{ id: string }>("/api/transactions", "POST", { ...payload, receipt_url }).then(async (created) => {
                    const link = state.prefill?.prepaidId;
                    if (link) await api(`/api/prepaid/${link}`, "PUT", { status: "recorded", transaction_id: created.id });
                    return created;
                  }),
            ),
          state.mode === "edit"
            ? "Saved"
            : isDeposit
              ? "Deposit logged"
              : isPayout
                ? "Payout logged"
                : isSettle
                  ? "Settle-up logged"
                  : isRefund
                    ? "Refund logged"
                    : "Expense logged",
        );
    setSaving(false);
    if (ok) onClose();
  };

  const remove = async () => {
    if (state.mode !== "edit" || !confirm(t('Delete "{name}"?', { name: state.tx.title }))) return;
    if (await run(() => api(`/api/transactions/${state.tx.id}`, "DELETE"), "Deleted")) onClose();
  };

  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const shareOf = (id: string) => splitResult.splits.find((s) => s.participant_id === id)?.share_amount_base ?? 0;
  const currencies = [...new Set([base, currency, ...CURRENCIES])];

  return (
    <Modal
      open
      onClose={onClose}
      title={
        state.mode === "edit"
          ? t("Edit transaction")
          : isDeposit
            ? t("Log cash deposit")
            : isPayout
              ? t("Pay out from kitty")
              : isSettle
                ? t("Record settle-up payment")
                : isRefund
                  ? t("Log refund")
                  : t("Log expense")
      }
      footer={
        <div className="space-y-2">
          {error && <p className="text-sm text-neg">{error}</p>}
          <div className="flex gap-2">
            {state.mode === "edit" && (
              <Button variant="danger" onClick={remove} aria-label={t("Delete transaction")}>
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
            <Button className="flex-1" onClick={save} disabled={saving || scanning}>
              {saving ? t("Saving…") : state.mode === "edit" ? t("Save changes") : t("Save")}
              {totalBase > 0 && !saving && <span className="tabular opacity-80">· {formatMoney(totalBase, base)}</span>}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Type selector */}
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-stone-200/70 p-1" role="radiogroup" aria-label={t("Transaction type")}>
          {TYPE_OPTIONS.map((o) => (
            <button
              key={o.type}
              role="radio"
              aria-checked={type === o.type}
              onClick={() => setType(o.type)}
              className={cx("rounded-lg px-1 py-2 text-[11px] font-semibold leading-tight", type === o.type ? "bg-surface shadow-sm" : "text-ink-2")}
            >
              {t(o.label)}
            </button>
          ))}
        </div>
        <p className="-mt-2 text-xs text-ink-3">{t(TYPE_OPTIONS.find((o) => o.type === type)!.hint)}</p>

        {/* Receipt: take or upload a photo; it is saved with the entry. AI reading is optional. */}
        {!isTransfer && (
          <div className="rounded-2xl bg-surface p-3 ring-1 ring-line">
            <div className="flex items-center gap-3">
              {receiptShown ? (
                <a href={preview ?? receiptUrl ?? "#"} target="_blank" rel="noreferrer" className="shrink-0" aria-label={t("View receipt")}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={receiptShown} alt={t("Receipt")} className="h-14 w-14 rounded-lg object-cover ring-1 ring-line" />
                </a>
              ) : (
                <div className="grid h-14 w-14 shrink-0 place-items-center rounded-lg bg-stone-100 text-ink-3">
                  <Receipt className="h-6 w-6" />
                </div>
              )}
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-semibold">
                  {scanning ? t("Reading receipt…") : receiptShown ? t("Receipt attached") : t("Receipt (optional)")}
                </p>
                <p className="text-xs text-ink-3">
                  {parts.length > 1
                    ? t("{n} photos, top to bottom. Saved as one picture.", { n: parts.length })
                    : receiptShown
                      ? t("Saved with this entry. Tap the picture to see it.")
                      : t("Take a photo or upload one; it's kept with the entry.")}
                </p>
              </div>
            </div>
            {parts.length > 1 && (
              <div className="-mx-1 mt-2 flex gap-2 overflow-x-auto px-1 pb-1">
                {partUrls.map((u, i) => (
                  <div key={u} className="relative shrink-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={u} alt={t("Part {n}", { n: i + 1 })} className="h-16 w-12 rounded-md object-cover object-top ring-1 ring-line" />
                    <span className="absolute bottom-0.5 left-0.5 rounded bg-black/60 px-1 text-[10px] font-bold text-white">{i + 1}</span>
                    <button
                      type="button"
                      disabled={scanning}
                      onClick={() => removePart(i)}
                      className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full bg-surface text-ink-2 shadow ring-1 ring-line"
                      aria-label={t("Remove part {n}", { n: i + 1 })}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <label className={cx("flex cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-teal-50 py-2 text-xs font-semibold text-brand", scanning && "pointer-events-none opacity-50")}>
                <Camera className="h-4 w-4" /> {receiptShown ? t("Retake") : t("Take photo")}
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) attachReceipt([f]);
                  }}
                />
              </label>
              <label className={cx("flex cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-stone-100 py-2 text-xs font-semibold text-ink-2", scanning && "pointer-events-none opacity-50")}>
                <ImageUp className="h-4 w-4" /> {t("Upload")}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/heic,image/*"
                  multiple
                  className="sr-only"
                  onChange={(e) => {
                    const fs = [...(e.target.files ?? [])];
                    e.target.value = "";
                    if (fs.length) attachReceipt(fs);
                  }}
                />
              </label>
              {receiptFile && parts.length < MAX_RECEIPT_PARTS && (
                <label
                  className={cx(
                    "col-span-2 flex cursor-pointer items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold text-brand border border-dashed border-teal-300",
                    scanning && "pointer-events-none opacity-50",
                  )}
                >
                  <Plus className="h-4 w-4" /> {t("Long receipt? Add the next part")}
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="sr-only"
                    onChange={(e) => {
                      const fs = [...(e.target.files ?? [])];
                      e.target.value = "";
                      if (fs.length) addPart(fs);
                    }}
                  />
                </label>
              )}
              {receiptFile && !scannedAll && (
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => scan(parts)}
                  className="flex items-center justify-center gap-1.5 rounded-xl bg-violet-50 py-2 text-xs font-semibold text-violet-800 disabled:opacity-50"
                >
                  {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} {parts.length > 1 ? t("Read all {n} parts", { n: parts.length }) : t("Fill in from receipt")}
                </button>
              )}
              {receiptShown && (
                <button
                  type="button"
                  disabled={scanning}
                  onClick={removeReceipt}
                  className={cx(
                    "flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold text-neg ring-1 ring-red-200 disabled:opacity-50",
                    !(receiptFile && !scannedAll) && "col-span-2",
                  )}
                >
                  <Trash2 className="h-4 w-4" /> {t("Remove receipt")}
                </button>
              )}
            </div>
            {scanMsg && <p className="mt-2 text-xs text-ink-2">{scanMsg}</p>}
          </div>
        )}

        <Field label={isTransfer ? t("Note") : t("Description")}>
          <input
            className={inputCls}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={
              isDeposit
                ? t("Cash deposit")
                : isPayout
                  ? t("Paid from kitty")
                  : isSettle
                    ? t("Settle-up payment")
                    : isRefund
                      ? t("Refund for…")
                      : t("Dinner at…")
            }
          />
        </Field>

        <div className="grid grid-cols-[1fr_6.5rem] gap-2">
          <Field label={groupDeposit ? t("Amount each") : t("Amount")}>
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              className={cx(inputCls, "tabular text-lg font-semibold")}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder={currencyDecimals(currency) ? "0.00" : "0"}
            />
          </Field>
          <Field label={t("Currency")}>
            <select
              className={inputCls}
              value={currency}
              onChange={(e) => {
                setCurrency(e.target.value);
                setRateMsg(null);
                if (e.target.value === base) setRate("1");
              }}
            >
              {currencies.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </Field>
        </div>

        {foreign && (
          <Field
            label={t("Exchange rate: 1 {from} = ? {to}", { from: currency, to: base })}
            hint={
              <>
                {amountBase > 0 ? `${formatMoney(amountLocal, currency)} = ${formatMoney(amountBase, base)}` : t("Use the rate you actually got for cash.")}
                {rateMsg && <span className="block">{rateMsg}</span>}
              </>
            }
          >
            <div className="flex gap-1">
              <input type="number" inputMode="decimal" step="any" min="0" className={cx(inputBase, "w-full min-w-0")} value={rate} onChange={(e) => setRate(e.target.value)} />
              <button
                type="button"
                onClick={async () => {
                  setRateMsg(t("Fetching…"));
                  try {
                    const r = await api<{ date: string; rates: Record<string, number> }>(`/api/rates?base=${currency}`);
                    const x = r.rates[base];
                    if (!x) throw new Error();
                    setRate(String(Number(x.toPrecision(6))));
                    setRateMsg(t("Rate on {date}", { date: r.date }));
                  } catch {
                    setRateMsg(t("Exchange rates are unavailable right now — enter a rate manually"));
                  }
                }}
                className="flex items-center gap-1 rounded-xl px-2.5 text-xs font-semibold text-ink-2 ring-1 ring-line"
                title={t("Use today's rate")}
              >
                <RefreshCw className="h-4 w-4" /> {t("Today")}
              </button>
            </div>
          </Field>
        )}

        {isSpend && state.mode === "new" && (
          <label className="flex items-center gap-2.5 rounded-xl bg-surface px-3 py-2.5 text-sm ring-1 ring-line">
            <input type="checkbox" className="h-5 w-5 accent-teal-700" checked={splitPay} onChange={(e) => setSplitPay(e.target.checked)} />
            <span className="flex-1">{t("Paid partly with kitty cash, partly by card")}</span>
          </label>
        )}

        <div className="grid grid-cols-2 gap-2">
          {!isTransfer && (
            <Field label={t("Category")}>
              <select className={inputCls} value={category} onChange={(e) => setCategory(e.target.value)}>
                {[...new Set([...CATEGORIES, category])].map((c) => (
                  <option key={c} value={c}>
                    {t(c)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label={t("Date")}>
            <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>

        {isDeposit && state.mode === "new" && (
          <div>
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-stone-200/70 p-1" role="radiogroup" aria-label={t("Who is depositing?")}>
              {(
                [
                  ["everyone", "Everyone, same amount"],
                  ["single", "One person"],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  role="radio"
                  aria-checked={depositMode === m}
                  onClick={() => setDepositMode(m)}
                  className={cx("rounded-lg px-2 py-2 text-xs font-semibold", depositMode === m ? "bg-surface shadow-sm" : "text-ink-2")}
                >
                  {t(label)}
                </button>
              ))}
            </div>
          </div>
        )}

        {groupDeposit ? (
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-ink-2">{t("Deposited by")}</span>
              <span className="flex gap-3 text-xs font-medium text-brand">
                <button onClick={() => setDepositors(people.map((p) => p.id))}>{t("All")}</button>
                <button onClick={() => setDepositors([])}>{t("None")}</button>
              </span>
            </div>
            <div className="rounded-2xl bg-surface ring-1 ring-line">
              {people.map((p) => (
                <label key={p.id} className="flex items-center gap-3 px-3 py-2.5">
                  <input
                    type="checkbox"
                    className="h-5 w-5 accent-teal-700"
                    checked={depositors.includes(p.id)}
                    onChange={() => setDepositors((d) => toggle(d, p.id))}
                  />
                  <span className="flex-1 text-sm">{p.name}</span>
                  <span className="tabular text-sm text-ink-2">{depositors.includes(p.id) && amountLocal > 0 ? formatMoney(amountLocal, currency) : "—"}</span>
                </label>
              ))}
            </div>
            {amountLocal > 0 && depositorIds.length > 0 && (
              <p className="mt-2 text-xs text-ink-3">
                {t("{n} people × {each} = {total} into the kitty", {
                  n: depositorIds.length,
                  each: formatMoney(amountLocal, currency),
                  total: formatMoney(totalBase, base),
                })}
              </p>
            )}
          </div>
        ) : isRefund ? (
          <Field label={t("Refunded to")}>
            <select className={inputCls} value={refundTo} onChange={(e) => setRefundTo(e.target.value)}>
              <option value="">{t("Kitty (cash back)")}</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {t("{name}'s card", { name: p.name })}
                </option>
              ))}
            </select>
          </Field>
        ) : isSpend && splitPay ? (
          <SplitPaymentFields
            people={people}
            currency={currency}
            totalLocal={amountLocal}
            cardPart={cardPart}
            setCardPart={setCardPart}
            cardPayer={cardPayer}
            setCardPayer={setCardPayer}
          />
        ) : type !== "CASH_EXPENSE" ? (
          <div className={cx(isSettle && "grid grid-cols-2 gap-2")}>
            <Field label={isDeposit ? t("Deposited by") : isPayout ? t("Paid to") : isSettle ? t("From") : t("Paid by")}>
              <select className={inputCls} value={paidBy} onChange={(e) => setPaidBy(e.target.value)}>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            {isSettle && (
              <Field label={t("To")}>
                <select className={inputCls} value={receiver} onChange={(e) => setReceiver(e.target.value)}>
                  {people.map((p) => (
                    <option key={p.id} value={p.id} disabled={p.id === paidBy}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
        ) : (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {t("Paid from the cash kitty — reduces the Treasurer's expected cash by {amount}.", { amount: formatMoney(amountBase, base) })}
          </p>
        )}

        {isPayout && paidBy && (
          <PayoutHelp
            name={people.find((p) => p.id === paidBy)?.name ?? ""}
            net={ledger.balances[paidBy]?.net ?? 0}
            kitty={ledger.pool.balance}
            base={base}
            payoutBase={amountBase}
            editing={state.mode === "edit"}
            onUse={(n) => {
              setCurrency(base);
              setRate("1");
              setAmount(String(n));
            }}
          />
        )}

        {/* Splits */}
        {!isTransfer && (
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-medium text-ink-2">{t("Split between")}</span>
              <div className="inline-flex rounded-lg bg-stone-200/70 p-0.5 text-xs font-semibold">
                {(
                  [
                    ["equal", "Equally"],
                    ["custom", "Custom"],
                    ["items", "Line items"],
                  ] as const
                ).map(([m, label]) => (
                  <button key={m} onClick={() => setMode(m)} className={cx("rounded-md px-2.5 py-1", mode === m ? "bg-surface shadow-sm" : "text-ink-2")}>
                    {t(label)}
                  </button>
                ))}
              </div>
            </div>

            {mode === "equal" && (
              <div className="rounded-2xl bg-surface ring-1 ring-line">
                <div className="flex items-center justify-end gap-3 border-b border-line px-3 py-1.5 text-xs font-medium text-brand">
                  {splitBy === "family" && <span className="mr-auto text-ink-3">{t("One share per family")}</span>}
                  <button onClick={() => setSelected(people.map((p) => p.id))}>{t("All")}</button>
                  <button onClick={() => setSelected([])}>{t("None")}</button>
                </div>
                {people.map((p) => (
                  <label key={p.id} className="flex items-center gap-3 px-3 py-2.5">
                    <input type="checkbox" className="h-5 w-5 accent-teal-700" checked={selected.includes(p.id)} onChange={() => setSelected((s) => toggle(s, p.id))} />
                    <span className="flex-1 text-sm">{p.name}</span>
                    {splitBy === "family" && selected.includes(p.id) && fractionOf[p.id] && (
                      <span className="tabular rounded-full bg-stone-100 px-1.5 py-0.5 text-[11px] text-ink-3">{fractionOf[p.id]}</span>
                    )}
                    <span className="tabular text-sm text-ink-2">{selected.includes(p.id) ? formatMoney(shareOf(p.id), base) : "—"}</span>
                  </label>
                ))}
              </div>
            )}

            {mode === "custom" && (
              <div className="rounded-2xl bg-surface ring-1 ring-line">
                {people.map((p) => (
                  <div key={p.id} className="flex items-center gap-3 px-3 py-2">
                    <span className="flex-1 text-sm">{p.name}</span>
                    {foreign && Number(custom[p.id]) > 0 && <span className="tabular text-xs text-ink-3">{formatMoney(shareOf(p.id), base)}</span>}
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min="0"
                      className={cx(inputBase, "tabular w-28 py-1.5 text-right")}
                      placeholder="0.00"
                      value={custom[p.id] ?? ""}
                      onChange={(e) => setCustom((c) => ({ ...c, [p.id]: e.target.value }))}
                      aria-label={t("{name}'s amount in {currency}", { name: p.name, currency })}
                    />
                  </div>
                ))}
                <p className="border-t border-line px-3 py-2 text-xs text-ink-3">{t("Amounts in {currency}; must add up to the total.", { currency })}</p>
              </div>
            )}

            {mode === "items" && (
              <ItemsEditor items={items} setItems={setItems} people={people} currency={currency} nameOf={nameOf} />
            )}

            {splitResult.note && <p className="mt-2 text-xs text-ink-3">{splitResult.note}</p>}
            {splitResult.problem && amountLocal > 0 && (
              <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-warn">
                <AlertTriangle className="h-3.5 w-3.5" /> {splitResult.problem}
              </p>
            )}
            {mode !== "equal" && splitResult.splits.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {splitResult.splits.map((s) => (
                  <span key={s.participant_id} className="tabular rounded-full bg-stone-100 px-2 py-0.5 text-xs text-ink-2">
                    {nameOf[s.participant_id]} {formatMoney(s.share_amount_base, base)}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Card part + card payer for a bill paid partly from the kitty and partly by card. */
function SplitPaymentFields({
  people,
  currency,
  totalLocal,
  cardPart,
  setCardPart,
  cardPayer,
  setCardPayer,
}: {
  people: TripBundle["participants"];
  currency: string;
  totalLocal: number;
  cardPart: string;
  setCardPart: (v: string) => void;
  cardPayer: string;
  setCardPayer: (v: string) => void;
}) {
  const { t } = useT();
  const card = Number(cardPart) || 0;
  const kitty = round2(totalLocal - card);
  return (
    <div className="space-y-2 rounded-xl bg-sky-50 p-3 ring-1 ring-sky-200">
      <div className="grid grid-cols-2 gap-2">
        <Field label={t("Card part ({currency})", { currency })}>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            className={inputCls}
            value={cardPart}
            onChange={(e) => setCardPart(e.target.value)}
            placeholder={currencyDecimals(currency) ? "0.00" : "0"}
          />
        </Field>
        <Field label={t("Card paid by")}>
          <select className={inputCls} value={cardPayer} onChange={(e) => setCardPayer(e.target.value)}>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {totalLocal > 0 && card > 0 && card < totalLocal && (
        <p className="text-xs text-sky-950">
          {t("Kitty cash pays {kitty}, card pays {card}. Everyone's share is split across both.", {
            kitty: formatMoney(kitty, currency),
            card: formatMoney(card, currency),
          })}
        </p>
      )}
    </div>
  );
}

/** Shows how much the payout recipient is owed and how much cash the kitty holds. */
function PayoutHelp({
  name,
  net,
  kitty,
  base,
  payoutBase,
  editing,
  onUse,
}: {
  name: string;
  net: number;
  kitty: number;
  base: string;
  payoutBase: number;
  editing: boolean;
  onUse: (amount: number) => void;
}) {
  const { t } = useT();
  const owed = round2(net);
  return (
    <div className="space-y-1.5 rounded-xl bg-violet-50 px-3 py-2.5 text-xs text-violet-950 ring-1 ring-violet-200">
      <p>{t("Kitty cash handed to {name} — lowers the kitty and what they're owed by the same amount.", { name })}</p>
      {!editing && (
        <p className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {owed > 0.004
              ? t("{name} is currently owed {amount}.", { name, amount: formatMoney(owed, base) })
              : owed < -0.004
                ? t("{name} currently owes {amount} — a payout would increase that.", { name, amount: formatMoney(-owed, base) })
                : t("{name} is currently settled.", { name })}
          </span>
          {owed > 0.004 && (
            <button className="rounded-full bg-white px-2.5 py-1 font-semibold text-violet-800 ring-1 ring-violet-300" onClick={() => onUse(owed)}>
              {t("Use {amount}", { amount: formatMoney(owed, base) })}
            </button>
          )}
        </p>
      )}
      {!editing && payoutBase > kitty + 0.004 && (
        <p className="font-semibold text-warn">{t("The kitty only holds {amount}.", { amount: formatMoney(kitty, base) })}</p>
      )}
    </div>
  );
}

function ItemsEditor({
  items,
  setItems,
  people,
  currency,
  nameOf,
}: {
  items: ItemDraft[];
  setItems: React.Dispatch<React.SetStateAction<ItemDraft[]>>;
  people: TripBundle["participants"];
  currency: string;
  nameOf: Record<string, string>;
}) {
  const { t, lang } = useT();
  const update = (key: number, patch: Partial<ItemDraft>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  const assignAll = () => setItems((list) => list.map((i) => (i.assignees.length ? i : { ...i, assignees: people.map((p) => p.id) })));
  const subtotal = round2(items.reduce((a, i) => a + (Number(i.amount) || 0), 0));

  return (
    <div className="space-y-2">
      {items.map((it) => (
        <div key={it.key} className="rounded-2xl bg-surface p-2.5 ring-1 ring-line">
          <div className="flex gap-2">
            <input
              className={cx(inputCls, "flex-1 py-1.5 text-sm")}
              value={it.description}
              placeholder={t("Item")}
              onChange={(e) => update(it.key, { description: e.target.value, en: undefined, zh: undefined })}
              aria-label={t("Item description")}
            />
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              className={cx(inputBase, "tabular w-24 py-1.5 text-right text-sm")}
              value={it.amount}
              placeholder="0.00"
              onChange={(e) => update(it.key, { amount: e.target.value })}
              aria-label={t("Item amount")}
            />
            <button className="p-1 text-ink-3 hover:text-neg" onClick={() => setItems((l) => l.filter((x) => x.key !== it.key))} aria-label={t("Remove item")}>
              <X className="h-4 w-4" />
            </button>
          </div>
          {(() => {
            const tr = itemText(it, lang);
            return tr.original ? <p className="mt-1 px-1 text-xs text-ink-2">= {tr.name}</p> : null;
          })()}
          <div className="mt-2 flex flex-wrap gap-1.5">
            {people.map((p) => {
              const on = it.assignees.includes(p.id);
              return (
                <button
                  key={p.id}
                  onClick={() => update(it.key, { assignees: on ? it.assignees.filter((a) => a !== p.id) : [...it.assignees, p.id] })}
                  className={cx(
                    "rounded-full px-2.5 py-1 text-xs font-medium ring-1",
                    on ? "bg-brand text-white ring-brand" : "bg-surface text-ink-2 ring-line",
                  )}
                  aria-pressed={on}
                  aria-label={t(on ? "Unassign {item} from {name}" : "Assign {item} to {name}", { item: itemText(it, lang).name || t("item"), name: nameOf[p.id] })}
                >
                  {on ? "✓ " : ""}
                  {p.name}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      <div className="flex items-center justify-between gap-2">
        <div className="flex gap-2">
          <Button variant="secondary" className="py-1.5 text-xs" onClick={() => setItems((l) => [...l, { key: ++itemKey, description: "", amount: "", assignees: [] }])}>
            <Plus className="h-3.5 w-3.5" /> {t("Item")}
          </Button>
          {items.some((i) => i.assignees.length === 0) && (
            <Button variant="ghost" className="py-1.5 text-xs" onClick={assignAll}>
              {t("Unassigned → everyone")}
            </Button>
          )}
        </div>
        <span className="tabular text-xs text-ink-3">{t("Items: {amount}", { amount: formatMoney(subtotal, currency) })}</span>
      </div>
    </div>
  );
}

/** A share as a simple fraction ("1/3") when it is one, else a percentage. */
function fraction(x: number): string {
  for (let d = 1; d <= 24; d++) {
    const n = Math.round(x * d);
    if (n > 0 && Math.abs(n / d - x) < 1e-9) return n === d ? "1" : `${n}/${d}`;
  }
  return `${Math.round(x * 100)}%`;
}
