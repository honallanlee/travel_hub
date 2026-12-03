"use client";
import type { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { ArrowLeft, Fingerprint, KeyRound, LoaderCircle, Lock } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/client";
import { LanguageToggle, useT } from "@/lib/i18n";
import { Button, Card, inputCls } from "./ui";

/** Unlock this device with a passkey (Face ID / Touch ID / fingerprint). Returns true on success. */
export async function unlockWithPasskey(tripId: string): Promise<boolean> {
  const optionsJSON = await api<Parameters<typeof startAuthentication>[0]["optionsJSON"]>(`/api/trips/${tripId}/passkeys`, "POST", { action: "auth-options" });
  const { startAuthentication } = await import("@simplewebauthn/browser");
  const response = await startAuthentication({ optionsJSON });
  await api(`/api/trips/${tripId}/passkeys`, "POST", { action: "auth", response });
  return true;
}

/** Save a passkey for this trip on this device (the trip must already be unlocked here). */
export async function savePasskey(tripId: string, label: string): Promise<void> {
  const optionsJSON = await api<Parameters<typeof startRegistration>[0]["optionsJSON"]>(`/api/trips/${tripId}/passkeys`, "POST", { action: "register-options" });
  const { startRegistration } = await import("@simplewebauthn/browser");
  const response = await startRegistration({ optionsJSON });
  await api(`/api/trips/${tripId}/passkeys`, "POST", { action: "register", response, label });
}

/** Removes everything this device saved for a trip (offline copy, itinerary, saved page). */
export function forgetTripOnDevice(tripId: string) {
  try {
    localStorage.removeItem(`tms:cache:${tripId}`);
    localStorage.removeItem(`tms:guide:${tripId}`);
  } catch {}
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: "forget", pages: [`/trips/${tripId}`] });
  } catch {}
}

/** Same check as the passkey library, without loading it. */
export const browserSupportsWebAuthn = () => typeof window !== "undefined" && typeof window.PublicKeyCredential === "function";

export const deviceLabel = () => {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android phone" : /Mac/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows PC" : "This device";
};

/**
 * Lock screen for a locked trip: group passcode, or a passkey saved on this device.
 * After a passcode unlock it offers to save a passkey, so next time is one tap.
 */
export default function TripLock({ tripId, hasPasskeys: initialHasPasskeys }: { tripId: string; hasPasskeys?: boolean }) {
  const { t } = useT();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"code" | "passkey" | "save" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [offerPasskey, setOfferPasskey] = useState(false);
  const [canPasskey, setCanPasskey] = useState(false);
  const [hasPasskeys, setHasPasskeys] = useState(initialHasPasskeys ?? false);
  useEffect(() => setCanPasskey(browserSupportsWebAuthn()), []);
  useEffect(() => {
    if (initialHasPasskeys !== undefined) return;
    api<{ count: number }>(`/api/trips/${tripId}/passkeys`)
      .then((r) => setHasPasskeys(r.count > 0))
      .catch(() => {});
  }, [tripId, initialHasPasskeys]);

  const done = () => window.location.reload();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy("code");
    setErr(null);
    try {
      await api(`/api/trips/${tripId}/unlock`, "POST", { passcode: code });
      if (canPasskey) setOfferPasskey(true);
      else done();
    } catch (e) {
      setErr(t((e as Error).message));
    } finally {
      setBusy(null);
    }
  };

  const passkey = async () => {
    setBusy("passkey");
    setErr(null);
    try {
      await unlockWithPasskey(tripId);
      done();
    } catch (e) {
      setErr(e instanceof ApiError ? t(e.message) : t("The passkey wasn't used — try again or enter the passcode"));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy("save");
    setErr(null);
    try {
      await savePasskey(tripId, deviceLabel());
      done();
    } catch {
      setErr(t("Couldn't save the passkey — you can add it later from the menu"));
      setBusy(null);
    }
  };

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-4 pt-[max(1rem,env(safe-area-inset-top))]">
      <header className="flex items-center justify-between py-3">
        <Link href="/" className="rounded-full p-2 text-ink-2 hover:bg-stone-200" aria-label={t("All trips")}>
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <LanguageToggle />
      </header>
      <Card className="mt-6 p-6 text-center">
        <div className="mx-auto mb-3 grid h-14 w-14 place-items-center rounded-2xl bg-teal-50 text-brand">
          <Lock className="h-7 w-7" />
        </div>
        {offerPasskey ? (
          <>
            <h1 className="text-lg font-bold">{t("Unlocked")}</h1>
            <p className="mt-1 text-sm text-ink-2">{t("Use Face ID, Touch ID or your fingerprint next time instead of the passcode?")}</p>
            <Button className="mt-4 w-full" onClick={save} disabled={busy !== null}>
              {busy === "save" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Fingerprint className="h-4 w-4" />} {t("Save a passkey on this device")}
            </Button>
            <Button variant="ghost" className="mt-2 w-full" onClick={done}>
              {t("Not now")}
            </Button>
          </>
        ) : (
          <>
            <h1 className="text-lg font-bold">{t("This trip is private")}</h1>
            <p className="mt-1 text-sm text-ink-2">{t("Enter the trip passcode from your group to open it on this device.")}</p>
            {hasPasskeys && canPasskey && (
              <Button className="mt-4 w-full" onClick={passkey} disabled={busy !== null}>
                {busy === "passkey" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Fingerprint className="h-4 w-4" />} {t("Unlock with passkey")}
              </Button>
            )}
            <form onSubmit={submit} className="mt-4 space-y-2 text-left">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-ink-2">{t("Trip passcode")}</span>
                <input
                  className={inputCls}
                  type="password"
                  autoComplete="current-password"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  autoFocus={!hasPasskeys}
                />
              </label>
              <Button type="submit" variant={hasPasskeys && canPasskey ? "secondary" : "primary"} className="w-full" disabled={!code || busy !== null}>
                {busy === "code" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />} {t("Unlock")}
              </Button>
            </form>
          </>
        )}
        {err && <p className="mt-3 text-sm text-neg">{err}</p>}
      </Card>
      <p className="mt-4 px-2 text-center text-xs text-ink-3">{t("The Treasurer can also open it in Treasurer Mode from the trip list.")}</p>
    </main>
  );
}
