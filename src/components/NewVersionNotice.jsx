import React, { useEffect, useRef, useState } from "react";
import { useLanguage } from "../i18n";
import { runningScript, latestScript, isNewVersion } from "../utils/appVersion";

const EVERY_MS = 5 * 60 * 1000; // check every 5 minutes
const MIN_GAP_MS = 60 * 1000; // and when the tab comes back, at most once a minute

/**
 * "A new version of the CRM is available – Refresh" (24 Dec 2026). Nothing reloads by
 * itself: the person may have typed something, so they choose when. "Later" hides it
 * until the next new version.
 */
export default function NewVersionNotice() {
  const { language } = useLanguage();
  const L = (en, ar) => (language === "ar" ? ar : en);
  const [latest, setLatest] = useState(null);
  const [hidden, setHidden] = useState(null);
  const running = useRef(runningScript());
  const last = useRef(0);

  useEffect(() => {
    if (!running.current) return undefined; // dev server: nothing to compare
    let alive = true;
    const check = async () => {
      if (Date.now() - last.current < MIN_GAP_MS) return;
      last.current = Date.now();
      const s = await latestScript();
      if (alive && isNewVersion(running.current, s)) setLatest(s);
    };
    const onVisible = () => { if (document.visibilityState === "visible") check(); };
    const timer = setInterval(check, EVERY_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => { alive = false; clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("focus", onVisible); };
  }, []);

  if (!latest || hidden === latest) return null;
  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[1200] flex items-center gap-3 bg-gray-900 text-white text-sm rounded-lg shadow-xl px-4 py-2.5"
      role="status" aria-live="polite" data-testid="new-version-notice" dir={language === "ar" ? "rtl" : "ltr"}>
      <span>{L("A new version of the CRM is available.", "يتوفر إصدار جديد من النظام.")}</span>
      <button type="button" onClick={() => window.location.reload()} data-testid="new-version-refresh"
        className="px-3 py-1 rounded-md bg-blue-600 hover:bg-blue-500 font-medium">{L("Refresh", "تحديث")}</button>
      <button type="button" onClick={() => setHidden(latest)} data-testid="new-version-later"
        className="px-2 py-1 rounded-md text-gray-300 hover:text-white">{L("Later", "لاحقاً")}</button>
    </div>
  );
}
