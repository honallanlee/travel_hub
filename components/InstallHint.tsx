"use client";
import { Download, Share, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";

type BIPEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
const KEY = "tms:install-hint";

/**
 * "Add to Home Screen" hint for phone visitors. Android Chrome gets a real Install button
 * (beforeinstallprompt); iPhone Safari never shows a prompt, so it gets the Share → Add steps.
 * Hidden once installed, dismissed, or on desktop.
 */
export default function InstallHint() {
  const { t } = useT();
  const [mode, setMode] = useState<"android" | "ios" | null>(null);
  const [evt, setEvt] = useState<BIPEvent | null>(null);

  useEffect(() => {
    const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone;
    let dismissed = false;
    try {
      dismissed = localStorage.getItem(KEY) === "dismissed";
    } catch {}
    if (standalone || dismissed) return;
    const ua = navigator.userAgent;
    const iOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    if (iOS) setMode("ios");
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setEvt(e as BIPEvent);
      setMode("android");
    };
    const onInstalled = () => setMode(null);
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const dismiss = () => {
    setMode(null);
    try {
      localStorage.setItem(KEY, "dismissed");
    } catch {}
  };

  if (!mode) return null;
  return (
    <div className="mx-3 mt-3 flex items-start gap-2.5 rounded-xl bg-teal-50 p-2.5 text-xs text-teal-950 ring-1 ring-teal-200">
      {mode === "ios" ? <Share className="mt-0.5 h-4 w-4 shrink-0 text-brand" /> : <Download className="mt-0.5 h-4 w-4 shrink-0 text-brand" />}
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{t("Add Travel Hub to your Home Screen")}</p>
        <p className="mt-0.5 text-teal-900/80">
          {mode === "ios"
            ? t("In Safari, tap Share, then “Add to Home Screen”. It opens like an app and works without signal.")
            : t("Install it so the trip opens like an app and works without signal.")}
        </p>
        {mode === "android" && evt && (
          <button
            onClick={async () => {
              await evt.prompt();
              const choice = await evt.userChoice.catch(() => ({ outcome: "dismissed" }));
              if (choice.outcome === "accepted") setMode(null);
            }}
            className="mt-1.5 rounded-lg bg-brand px-3 py-1.5 font-semibold text-white"
          >
            {t("Install app")}
          </button>
        )}
      </div>
      <button onClick={dismiss} className="rounded-full p-1 text-teal-900/70 hover:bg-teal-100" aria-label={t("Close")}>
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
