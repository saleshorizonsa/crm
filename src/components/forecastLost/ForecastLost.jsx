import React, { useEffect, useState } from "react";
import { useLanguage } from "../../i18n";
import { useAuth } from "../../contexts/AuthContext";
import Term from "../dictionary/Term";
import { useForecastEnabled } from "../../services/forecastSimpleService";
import { canConfirmLost, getLost, setLost, useForecastStatuses } from "../../services/forecastLostService";

/**
 * SESSION 52 — "Lost" confirmation and the forecast status of a customer.
 *   ForecastLostSection  the customer window (A + C)
 *   ForecastStatusBadge  one chip: Lost (confirmed) / At risk / Lapsed / Active / Sparse (C)
 *   ForecastStatusFilter chips for the customer list (C)
 *   LostAction           Mark lost / Undo, used by the Forecast tab (B)
 * Nothing shows until forecast_phase1.sql is applied; the status needs
 * forecast_lost_ui.sql too.
 */
export const FC_STATUS = {
  lost: { en: "Lost (confirmed)", ar: "مفقود (مؤكد)", bg: "#FEE2E2", fg: "#991B1B" },
  lapsed: { en: "Lapsed", ar: "منقطع", bg: "#FFEDD5", fg: "#9A3412" },
  at_risk: { en: "At risk", ar: "معرّض للخطر", bg: "#FEF3C7", fg: "#92400E" },
  active: { en: "Active", ar: "نشط", bg: "#DCFCE7", fg: "#166534" },
  sparse: { en: "Sparse", ar: "متقطع", bg: "#F1F5F9", fg: "#475569" },
};
export const FILTER_KEYS = ["lapsed", "at_risk", "lost"];

const day = (d, ar) => {
  if (!d) return "—";
  const x = new Date(String(d).length === 10 ? `${d}T00:00:00Z` : d);
  return x.toLocaleDateString(ar ? "ar-SA-u-nu-latn" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Riyadh" });
};
const monthOf = (d, ar) => {
  if (!d) return "";
  const x = new Date(`${String(d).slice(0, 7)}-01T00:00:00Z`);
  return x.toLocaleDateString(ar ? "ar-SA-u-nu-latn" : "en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
};

/** The status key a customer shows: a confirmed Lost wins over the last run's status. */
export const forecastKeyOf = (contact, row) => (contact?.forecast_lost_at ? "lost" : row?.status || null);

export function ForecastStatusBadge({ statusKey, title, testid = "fc-status-badge" }) {
  const { language } = useLanguage();
  const s = FC_STATUS[statusKey];
  if (!s) return <span className="text-xs text-gray-400">—</span>;
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap"
      style={{ background: s.bg, color: s.fg }} title={title} data-testid={testid} data-status={statusKey}>
      {language === "ar" ? s.ar : s.en}
    </span>
  );
}

export function ForecastStatusFilter({ value = [], onChange }) {
  const { language } = useLanguage();
  const on = new Set(value);
  const toggle = (k) => {
    const next = new Set(on);
    if (next.has(k)) next.delete(k); else next.add(k);
    onChange?.(FILTER_KEYS.filter((x) => next.has(x)));
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="fc-status-filter">
      <span className="text-sm text-muted-foreground mr-1">
        <Term id="fc_status">{language === "ar" ? "حالة التوقع" : "Forecast status"}</Term>:
      </span>
      {FILTER_KEYS.map((k) => {
        const s = FC_STATUS[k];
        const active = on.has(k);
        return (
          <button key={k} type="button" aria-pressed={active} data-testid={`fc-status-filter-${k}`} onClick={() => toggle(k)}
            className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border"
            style={active ? { background: s.bg, color: s.fg, borderColor: s.fg } : { background: "#fff", color: "#475569", borderColor: "#E2E8F0" }}>
            {language === "ar" ? s.ar : s.en}
          </button>
        );
      })}
    </div>
  );
}

/** Mark lost / Undo with an inline "are you sure" (no browser dialog). */
export function LostAction({ contactId, lost, onChanged, compact = false }) {
  const { language } = useLanguage();
  const L = (en, ar) => (language === "ar" ? ar : en);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const act = async (v) => {
    setBusy(true); setErr("");
    try { await setLost(contactId, v); setAsk(false); onChanged?.(v); }
    catch (e) {
      setErr(e.code === "not_allowed" || e.code === "42501"
        ? L("You are not allowed to change this customer.", "غير مسموح لك بتعديل هذا العميل.")
        : e.message);
    } finally { setBusy(false); }
  };
  const btn = `px-2 py-1 rounded-md border ${compact ? "text-xs" : "text-sm"}`;
  if (lost) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <button type="button" className={`${btn} border-gray-300 text-gray-700 hover:bg-gray-50`} disabled={busy} data-edit onClick={() => act(false)} data-testid="fc-lost-undo">
          {L("Undo lost", "إلغاء الفقد")}
        </button>
        {err && <span className="text-xs text-red-600" data-testid="fc-lost-error">{err}</span>}
      </span>
    );
  }
  if (!ask) {
    return (
      <button type="button" className={`${btn} border-red-300 text-red-700 hover:bg-red-50`} data-edit onClick={() => { setAsk(true); setErr(""); }} data-testid="fc-lost-mark">
        {L("Confirm lost", "تأكيد الفقد")}
      </button>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="fc-lost-confirm">
      <span className={compact ? "text-xs text-gray-700" : "text-sm text-gray-700"}>
        {L("Forecast this customer at 0 from the next run?", "هل يُتوقع لهذا العميل صفر من التشغيل القادم؟")}
      </span>
      <button type="button" className={`${btn} border-red-600 bg-red-600 text-white hover:bg-red-700`} disabled={busy} onClick={() => act(true)} data-testid="fc-lost-yes">
        {L("Yes, mark lost", "نعم، مفقود")}
      </button>
      <button type="button" className={`${btn} border-gray-300 text-gray-700`} disabled={busy} onClick={() => setAsk(false)} data-testid="fc-lost-cancel">
        {L("Cancel", "إلغاء")}
      </button>
      {err && <span className="text-xs text-red-600" data-testid="fc-lost-error">{err}</span>}
    </span>
  );
}

/** The customer window's section: status from the last run (C) and the Lost confirmation (A). */
export function ForecastLostSection({ contact, onLostChanged }) {
  const { language } = useLanguage();
  const ar = language === "ar";
  const L = (en, a) => (ar ? a : en);
  const { user, userProfile } = useAuth();
  const enabled = useForecastEnabled(!!contact?.id);
  const { on: statusOn, rows } = useForecastStatuses(enabled && !!contact?.id);
  const [lost, setLostState] = useState(null);
  const [changed, setChanged] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    setLostState(null);
    if (!enabled || !contact?.id) return undefined;
    getLost(contact.id).then((x) => { if (alive) setLostState(x); }).catch(() => { if (alive) setLostState({ lostAt: null, lostBy: null, lostByName: "" }); });
    return () => { alive = false; };
  }, [enabled, contact?.id, reload]);
  useEffect(() => { setChanged(false); }, [contact?.id]);

  if (!enabled || !contact?.id || !lost) return null;
  const row = statusOn ? rows.get(contact.id) : null;
  const may = canConfirmLost(userProfile?.role, contact.owner_id, user?.id);
  const isLost = !!lost.lostAt;
  return (
    <div className="px-6 pb-4" data-testid="fc-lost-section">
      <div className="border border-border rounded-xl p-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium text-card-foreground">
            <Term id="fc_lost">{L("Forecast — lost customer", "التوقع — عميل مفقود")}</Term>
          </span>
          {isLost ? <ForecastStatusBadge statusKey="lost" /> : row ? <ForecastStatusBadge statusKey={row.status} /> : null}
        </div>
        {statusOn && (
          <p className="text-xs text-gray-600" data-testid="fc-lost-status">
            {row
              ? L(`Last forecast (${monthOf(row.run_month)}): ${FC_STATUS[row.status]?.en || row.status} × ${Number(row.status_factor)} · last order ${day(row.last_order)}`,
                `آخر توقع (${monthOf(row.run_month, true)}): ${FC_STATUS[row.status]?.ar || row.status} × ${Number(row.status_factor)} · آخر طلب ${day(row.last_order, true)}`)
              : L("Not in the last forecast run (not matched to ERP data, or nothing forecast).", "ليس في آخر تشغيل للتوقع (غير مطابق لبيانات ERP أو لا توقع له).")}
          </p>
        )}
        <p className="text-sm text-gray-700" data-testid="fc-lost-state">
          {isLost
            ? L(`Lost — confirmed by ${lost.lostByName || "—"}, ${day(lost.lostAt)}.`, `مفقود — أكده ${lost.lostByName || "—"}، ${day(lost.lostAt, true)}.`)
            : L("Not marked lost.", "غير مؤكد كمفقود.")}
        </p>
        {may && (
          <LostAction contactId={contact.id} lost={isLost} onChanged={(v) => { setChanged(true); setReload((n) => n + 1); onLostChanged?.(contact.id, v ? new Date().toISOString() : null); }} />
        )}
        {changed && (
          <p className="text-xs text-blue-700" data-testid="fc-lost-next-run">
            {L("Saved. The forecast changes at the next Run forecast.", "تم الحفظ. يتغير التوقع عند التشغيل القادم.")}
          </p>
        )}
      </div>
    </div>
  );
}
