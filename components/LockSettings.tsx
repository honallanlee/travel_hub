"use client";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { Fingerprint, KeyRound, LoaderCircle, Lock, LockOpen, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client";
import { useT } from "@/lib/i18n";
import type { Trip } from "@/lib/types";
import { deviceLabel, forgetTripOnDevice, savePasskey } from "./TripLock";
import { Button, cx, inputCls, SectionTitle } from "./ui";

interface LockInfo {
  locked: boolean;
  hasPasscode: boolean;
  passkeys: { id: string; label: string | null; created_at: string }[];
}

/**
 * "Private trip" settings in the menu.
 *  - Treasurer: turn the lock on/off, set the group passcode, remove passkeys (e.g. a lost phone).
 *  - Anyone who has opened a locked trip: save a passkey here, or lock it again on this device.
 */
export default function LockSettings({ trip, treasurer, onToast }: { trip: Trip; treasurer: boolean; onToast: (msg: string) => void }) {
  const { t, lang } = useT();
  const [info, setInfo] = useState<LockInfo | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [canPasskey, setCanPasskey] = useState(false);
  useEffect(() => setCanPasskey(browserSupportsWebAuthn()), []);

  const load = useCallback(async () => {
    if (!treasurer) return;
    try {
      setInfo(await api<LockInfo>(`/api/trips/${trip.id}/lock`));
    } catch {}
  }, [treasurer, trip.id]);
  useEffect(() => {
    load();
  }, [load]);

  const locked = info?.locked ?? !!trip.locked;

  const act = async (key: string, fn: () => Promise<unknown>, success: string) => {
    setBusy(key);
    try {
      await fn();
      onToast(t(success));
      await load();
      return true;
    } catch (e) {
      onToast(t((e as Error).message));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const setLock = (on: boolean) =>
    act("toggle", () => api(`/api/trips/${trip.id}/lock`, "PUT", { locked: on, ...(code.trim() ? { passcode: code.trim() } : {}) }), on ? "Trip locked" : "Lock removed").then((ok) => {
      if (ok) {
        setCode("");
        window.location.reload();
      }
    });

  const savePasscode = () =>
    act("code", () => api(`/api/trips/${trip.id}/lock`, "PUT", { passcode: code.trim() }), "Passcode changed — share it with your group").then((ok) => ok && setCode(""));

  const addPasskey = () => act("passkey", () => savePasskey(trip.id, deviceLabel()), "Passkey saved on this device");

  const removePasskey = (id: string) => act(id, () => api(`/api/trips/${trip.id}/passkeys?passkey=${id}`, "DELETE"), "Passkey removed");

  const lockHere = async () => {
    setBusy("here");
    try {
      await api(`/api/trips/${trip.id}/unlock`, "DELETE");
    } catch {}
    forgetTripOnDevice(trip.id);
    window.location.reload();
  };

  if (!treasurer && !trip.locked) return null;

  return (
    <>
      <SectionTitle>{t("Private trip")}</SectionTitle>
      {treasurer && (
        <div className="space-y-2 rounded-xl border border-line p-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-sm font-semibold">
                {locked ? <Lock className="h-4 w-4 text-brand" /> : <LockOpen className="h-4 w-4 text-ink-3" />}
                {locked ? t("Locked — passcode or passkey needed") : t("Not locked — anyone with the link can open it")}
              </p>
              <p className="mt-0.5 text-xs text-ink-3">{t("The trip name is hidden on the trip list until a device unlocks it.")}</p>
            </div>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-ink-2">{info?.hasPasscode ? t("New passcode") : t("Passcode")}</span>
            <input
              className={inputCls}
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={t("At least 4 characters")}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            {locked ? (
              <Button variant="secondary" onClick={() => setLock(false)} disabled={busy !== null}>
                {busy === "toggle" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <LockOpen className="h-4 w-4" />} {t("Remove lock")}
              </Button>
            ) : (
              <Button onClick={() => setLock(true)} disabled={busy !== null || (!info?.hasPasscode && code.trim().length < 4)}>
                {busy === "toggle" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />} {t("Lock this trip")}
              </Button>
            )}
            <Button variant="secondary" onClick={savePasscode} disabled={busy !== null || code.trim().length < 4}>
              {busy === "code" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />} {t("Save passcode")}
            </Button>
          </div>
          <p className="text-xs text-ink-3">{t("Changing the passcode signs out every device that used the old one. Saved passkeys keep working until you remove them.")}</p>
          {info && info.passkeys.length > 0 && (
            <div className="pt-1">
              <p className="mb-1 text-xs font-medium text-ink-2">{t("Saved passkeys")}</p>
              <ul className="divide-y divide-line rounded-lg border border-line">
                {info.passkeys.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      <Fingerprint className="h-4 w-4 shrink-0 text-ink-3" />
                      <span className="truncate">{p.label || t("Passkey")}</span>
                      <span className="shrink-0 text-xs text-ink-3">{new Date(p.created_at).toLocaleDateString(lang === "zh-Hant" ? "zh-HK" : "en-GB")}</span>
                    </span>
                    <button
                      className="rounded-full p-1.5 text-ink-3 hover:bg-stone-100 hover:text-neg"
                      onClick={() => removePasskey(p.id)}
                      disabled={busy !== null}
                      aria-label={t("Remove passkey")}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {locked && (
        <div className={cx("space-y-2", treasurer && "mt-2")}>
          {canPasskey && (
            <Button variant="secondary" className="w-full justify-start" onClick={addPasskey} disabled={busy !== null}>
              {busy === "passkey" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Fingerprint className="h-4 w-4" />} {t("Save a passkey on this device")}
            </Button>
          )}
          {!treasurer && (
            <Button variant="secondary" className="w-full justify-start" onClick={lockHere} disabled={busy !== null}>
              <Lock className="h-4 w-4" /> {t("Lock this trip on this device")}
            </Button>
          )}
          <p className="px-1 text-xs text-ink-3">{t("A passkey lets this phone open the trip with Face ID, Touch ID or a fingerprint instead of the passcode.")}</p>
        </div>
      )}
    </>
  );
}
