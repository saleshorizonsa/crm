import React, { useEffect, useState } from "react";
import { useLanguage } from "../i18n";
import { VIEW_ONLY_EVENT } from "../utils/viewOnly";

/** One line at the bottom when a view-only user triggers something that would save. */
export default function ViewOnlyNotice() {
  const { language } = useLanguage();
  const [at, setAt] = useState(0);
  useEffect(() => {
    const show = () => setAt(Date.now());
    window.addEventListener(VIEW_ONLY_EVENT, show);
    return () => window.removeEventListener(VIEW_ONLY_EVENT, show);
  }, []);
  useEffect(() => {
    if (!at) return undefined;
    const t = setTimeout(() => setAt(0), 5000);
    return () => clearTimeout(t);
  }, [at]);
  if (!at) return null;
  const ar = language === "ar";
  return (
    <div role="status" aria-live="polite" data-testid="view-only-notice" dir={ar ? "rtl" : "ltr"}
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[1200] bg-gray-900 text-white text-sm rounded-lg shadow-xl px-4 py-2.5">
      {ar ? "حسابك للعرض فقط. لم يتم تغيير أي شيء." : "Your account is view only. Nothing was changed."}
    </div>
  );
}
