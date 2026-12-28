import React, { useState } from "react";
import { useLanguage } from "../../i18n";
import { useAuth } from "../../contexts/AuthContext";
import useDiscardGuard from "../../hooks/useDiscardGuard";
import {
  NO_DIVISION, EXPORT_KEY, canSetCustomerDivision, setCustomerDivision,
  useCustomerDivisionInfo, useCompanyDivisions, exportDivisionOf,
} from "utils/customerDivision";

/**
 * CUSTOMER'S DIVISION — the Customers page pieces (session 51a). Everything
 * renders nothing until customer_division_enabled() exists. An export
 * customer shows "Export", read-only: Export always wins (session 22).
 */

const tf = (t, key, vars = {}) => Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(String(v)), t(key));

/** The division key a customer row filters on: 'export', a division id, or 'none'. */
export const customerDivisionKey = (contact, divisionId) => {
  if (contact?.is_export) return EXPORT_KEY;
  return divisionId || NO_DIVISION;
};

/** The badge. */
export function CustomerDivisionBadge({ contact, divisionId, divisions }) {
  const { t } = useLanguage();
  if (contact?.is_export) {
    return (
      <span data-testid="customer-division-badge" data-division="export" title={t("custDivision.exportReadOnly")}
        className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium bg-indigo-50 text-indigo-700 whitespace-nowrap">
        {t("custDivision.export")}
      </span>
    );
  }
  const name = divisionId ? (divisions || []).find((d) => d.id === divisionId)?.name : null;
  if (!divisionId || !name) {
    return (
      <span data-testid="customer-division-badge" data-division="none" className="text-[11px] text-muted-foreground whitespace-nowrap">
        {t("custDivision.none")}
      </span>
    );
  }
  return (
    <span data-testid="customer-division-badge" data-division={divisionId}
      className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-700 whitespace-nowrap">
      {name}
    </span>
  );
}

/**
 * Set / change / clear the division of one or more customers. Export
 * customers in the selection are skipped (and said so). Reports what moved.
 */
export function SetCustomerDivisionDialog({ contacts, companyId, current = null, onClose, onSaved }) {
  const { t } = useLanguage();
  const divisions = useCompanyDivisions(companyId);
  const exportDiv = exportDivisionOf(divisions);
  const choices = divisions.filter((d) => !exportDiv || d.id !== exportDiv.id);
  const [choice, setChoice] = useState(current || "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [done, setDone] = useState(false);
  // Session 52b: no close on an outside click; Cancel / Escape ask first.
  const guard = useDiscardGuard({ values: choice, onClose, disabled: busy });
  const list = contacts || [];
  const exportCount = list.filter((c) => c?.is_export).length;
  const ids = list.filter((c) => c && !c.is_export).map((c) => c.id);
  const many = list.length > 1;

  const save = async () => {
    setMessage("");
    if (!ids.length) { setMessage(tf(t, "custDivision.exportSkipped", { n: exportCount })); return; }
    setBusy(true);
    const r = await setCustomerDivision(ids, choice || null);
    setBusy(false);
    if (r.error) {
      setMessage(/only a manager/i.test(r.error) ? t("custDivision.refused") : r.error);
      onSaved?.(r);
      return;
    }
    const lines = [];
    if (choice) {
      lines.push(tf(t, "custDivision.moved", {
        deals: r.moved.deals, items: r.moved.plan_items, orders: r.moved.future_orders, targets: r.moved.targets,
      }));
      if (r.moved.not_moved) lines.push(tf(t, "custDivision.notMoved", { n: r.moved.not_moved }));
    }
    if (r.notChanged.length) lines.push(tf(t, "custDivision.notChanged", { n: r.notChanged.length }));
    if (exportCount) lines.push(tf(t, "custDivision.exportSkipped", { n: exportCount }));
    onSaved?.(r);
    if (lines.length) { guard.markSaved(); setMessage(lines.join(" ")); setDone(true); return; }
    onClose?.();
  };

  return (
    <div className="fixed inset-0 z-[800] flex items-center justify-center p-4" data-testid="customer-division-dialog" onClick={(e) => e.stopPropagation()}>
      <div className="absolute inset-0 bg-black/40" data-testid="modal-backdrop" />
      <div className="relative bg-white rounded-xl shadow-xl w-full max-w-sm p-5 space-y-3" {...guard.armProps}>
        <h3 className="text-base font-semibold text-gray-900">
          {current ? t("custDivision.change") : t("custDivision.set")}
          {many && <span className="ml-2 text-xs font-normal text-gray-500">{list.length} {t("custDivision.selected")}</span>}
        </h3>
        <p className="text-xs text-gray-500">{t("custDivision.help")}</p>
        <div className="space-y-1.5" role="radiogroup" aria-label={t("custDivision.label")}>
          {[...choices.map((d) => d.id), ""].map((k) => (
            <label key={k || "none"} className="flex items-center gap-2 cursor-pointer text-sm">
              <input type="radio" name="customer-division" value={k} checked={choice === k} disabled={done}
                onChange={() => setChoice(k)} data-testid={`customer-division-option-${k || "none"}`} />
              {k ? <span>{choices.find((d) => d.id === k)?.name}</span> : <span className="text-gray-500">{t("custDivision.clear")}</span>}
            </label>
          ))}
        </div>
        {!choice && <p className="text-[11px] text-gray-500">{t("custDivision.clearHelp")}</p>}
        {message && <p className={`text-xs ${done ? "text-gray-700" : "text-red-600"}`} data-testid="customer-division-message">{message}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={guard.requestClose} className="px-3 py-1.5 text-sm rounded-md border border-gray-300 text-gray-700">{t("custDivision.cancel")}</button>
          {!done && (
            <button type="button" data-edit onClick={save} disabled={busy} data-testid="customer-division-save" className="px-3 py-1.5 text-sm rounded-md bg-blue-600 text-white disabled:opacity-50">{t("custDivision.save")}</button>
          )}
        </div>
      </div>
      {guard.dialog}
    </div>
  );
}

/**
 * A customer's division with its control in a table row: managers and above
 * can change it; everyone else sees it with the control disabled. Export
 * customers: "Export", no control.
 */
export function CustomerDivisionControl({ contact, companyId, compact = false, onChanged }) {
  const { t } = useLanguage();
  const { userProfile } = useAuth();
  const { enabled, divisionId } = useCustomerDivisionInfo(contact?.id || null);
  const divisions = useCompanyDivisions(enabled ? companyId : null);
  const [open, setOpen] = useState(false);
  if (!enabled || !contact?.id) return null;
  const allowed = canSetCustomerDivision(userProfile?.role);
  return (
    <span className="inline-flex items-center gap-1.5" data-testid="customer-division-control" onClick={(e) => e.stopPropagation()}>
      <CustomerDivisionBadge contact={contact} divisionId={divisionId} divisions={divisions} />
      {!contact.is_export && (
        <button
          type="button"
          disabled={!allowed}
          title={allowed ? (divisionId ? t("custDivision.change") : t("custDivision.set")) : t("custDivision.setByManager")}
          onClick={() => setOpen(true)}
          data-edit data-testid="customer-division-edit"
          className={`text-[11px] ${allowed ? "text-blue-600 hover:underline" : "text-gray-300 cursor-not-allowed"}`}
        >
          {compact ? "✎" : (divisionId ? t("custDivision.change") : t("custDivision.set"))}
        </button>
      )}
      {open && (
        <SetCustomerDivisionDialog
          contacts={[contact]}
          companyId={companyId}
          current={divisionId}
          onClose={() => setOpen(false)}
          onSaved={(r) => onChanged?.(r)}
        />
      )}
    </span>
  );
}

/** Filter chips: Export, each division, No division. value: array of keys; empty = no filter. */
export function CustomerDivisionFilter({ companyId, value = [], onChange }) {
  const { t } = useLanguage();
  const divisions = useCompanyDivisions(companyId);
  const exportDiv = exportDivisionOf(divisions);
  const keys = [EXPORT_KEY, ...divisions.filter((d) => !exportDiv || d.id !== exportDiv.id).map((d) => d.id), NO_DIVISION];
  const label = (k) => (k === EXPORT_KEY ? t("custDivision.export") : k === NO_DIVISION ? t("custDivision.none") : divisions.find((d) => d.id === k)?.name);
  const on = new Set(value || []);
  const toggle = (k) => {
    const next = new Set(on);
    if (next.has(k)) next.delete(k); else next.add(k);
    onChange?.(keys.filter((x) => next.has(x)));
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="customer-division-filter">
      <span className="text-sm text-muted-foreground mr-1">{t("custDivision.filter")}:</span>
      {keys.map((k) => (
        <button key={k} type="button" aria-pressed={on.has(k)} data-testid={`customer-division-filter-${k}`} onClick={() => toggle(k)}
          className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${on.has(k) ? "bg-slate-800 text-white border-slate-800" : "bg-white text-slate-600 border-slate-200"}`}>
          {label(k)}
        </button>
      ))}
    </div>
  );
}

/** The customer record's section. */
export function CustomerDivisionDetailSection({ contact, companyId }) {
  const { t } = useLanguage();
  const { enabled } = useCustomerDivisionInfo(contact?.id || null);
  if (!enabled || !contact?.id) return null;
  return (
    <div className="space-y-1" data-testid="customer-division-detail">
      <div className="text-sm font-medium text-card-foreground">{t("custDivision.title")}</div>
      <CustomerDivisionControl contact={contact} companyId={companyId} />
      <p className="text-xs text-muted-foreground">{contact.is_export ? t("custDivision.exportReadOnly") : t("custDivision.help")}</p>
    </div>
  );
}
