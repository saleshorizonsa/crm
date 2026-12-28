import React, { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useLanguage } from "../i18n";
import {
  clearReturnsReadFailure,
  getReturnsReadFailure,
  subscribeReturnsReadFailure,
} from "utils/returnsReadStatus";

/**
 * Shown when a sales-returns read failed on this page (utils/returnsReadStatus).
 *
 * Mounted once (Routes.jsx). Achieved figures on the page then include no
 * credit notes, so they read high; this says so instead of letting a gross
 * figure pass for a net one. Cleared on the next page, or with ×. Bottom-LEFT
 * so it never sits on the Next step panel (bottom-right).
 */
export default function ReturnsReadNotice() {
  const { language } = useLanguage();
  const { pathname } = useLocation();
  const [failure, setFailure] = useState(getReturnsReadFailure());
  const firstPath = useRef(pathname);

  useEffect(() => subscribeReturnsReadFailure(setFailure), []);

  // A new page starts clean: whatever failed belonged to the last one.
  useEffect(() => {
    if (pathname === firstPath.current) return;
    firstPath.current = pathname;
    clearReturnsReadFailure();
  }, [pathname]);

  if (!failure) return null;
  const ar = language === "ar";
  return (
    <div
      role="alert"
      data-testid="returns-read-notice"
      dir={ar ? "rtl" : "ltr"}
      className="fixed z-[700] bottom-4 left-4 right-4 sm:right-auto lg:left-[calc(var(--side-left,0px)+1rem)] sm:w-[380px] bg-amber-50 border border-amber-300 text-amber-900 rounded-xl shadow-lg px-4 py-3"
    >
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-700">
            {ar ? "تعذّرت قراءة المرتجعات" : "Sales returns not read"}
          </p>
          <p className="text-sm leading-snug mt-0.5">
            {ar
              ? "تعذّرت قراءة مرتجعات المبيعات، لذا تظهر أرقام المحقَّق في هذه الصفحة قبل خصم المرتجعات وقد تكون أعلى من الحقيقة."
              : "Sales returns could not be read, so Achieved figures on this page are shown before returns and may read high."}
          </p>
          <button
            type="button"
            data-testid="returns-read-reload"
            onClick={() => window.location.reload()}
            className="mt-2 text-xs px-2.5 py-1 rounded border border-amber-300 bg-white text-amber-800 hover:bg-amber-100"
          >
            {ar ? "إعادة التحميل" : "Reload"}
          </button>
        </div>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={clearReturnsReadFailure}
          className="w-7 h-7 -mr-1 -mt-1 rounded hover:bg-amber-100 text-amber-700 text-lg leading-none flex-shrink-0"
        >
          ×
        </button>
      </div>
    </div>
  );
}
