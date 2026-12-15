import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useLanguage } from "../../../../i18n";
import Term from "../../../../components/dictionary/Term";
import { productGroups } from "../../../../services/erpService";
import { listGroupDivisions, saveGroupDivision, groupDivisionSuggestions } from "../../../../services/forecastSimpleService";
import { Btn, Note, Section, Table, Td, SAR, dayLabel } from "./ui";

/**
 * SETTINGS → ERP DATA → FORECAST → "Product group → division" (session 51b).
 *
 * The forecast gives a customer × product group a division in this order:
 * the customer's division (export → Export) → this list → the owner's primary
 * division → Unassigned. Suggestions (where most invoiced CRM deal value of the
 * group sits) are shown pre-selected but are NOT saved until someone confirms.
 * Admin, director and head edit; other ERP readers see the list.
 * Hidden until migrations/forecast_group_divisions.sql is applied.
 */
export default function ErpGroupDivisions({ companyId, canEdit, divisions, userName }) {
  const { language } = useLanguage();
  const L = (en, ar) => (language === "ar" ? ar : en);
  const [state, setState] = useState(null);       // { on, rows }
  const [groups, setGroups] = useState([]);
  const [sugg, setSugg] = useState(new Map());
  const [pick, setPick] = useState({});            // product_group → division id ("" = none), unsaved choices
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      const s = await listGroupDivisions(companyId);
      setState(s);
      if (!s.on) return;
      const [g, sg] = await Promise.all([productGroups(companyId).catch(() => []), groupDivisionSuggestions(companyId)]);
      setGroups(g);
      setSugg(new Map(sg.map((x) => [String(x.product_group).trim(), x])));
    } catch (e) { setError(e.message); setState({ on: true, rows: [] }); }
  }, [companyId]);
  useEffect(() => { load(); }, [load]);

  const savedBy = useMemo(() => new Map((state?.rows || []).map((r) => [String(r.product_group).trim(), r])), [state]);
  const allGroups = useMemo(() => [...new Set([...groups.map((g) => String(g).trim()), ...savedBy.keys()])].filter(Boolean).sort(), [groups, savedBy]);
  // What each row shows: an unsaved choice, else the saved division, else the suggestion.
  const shownOf = (g) => (g in pick ? pick[g] : (savedBy.get(g)?.division_id || sugg.get(g)?.division_id || ""));
  const dirty = (g) => (shownOf(g) || "") !== (savedBy.get(g)?.division_id || "");
  const pending = allGroups.filter((g) => dirty(g));

  if (!state || !state.on) return null;
  const divList = Object.entries(divisions || {}).sort((a, b) => a[1].localeCompare(b[1]));

  const save = async (list) => {
    setBusy(L("Saving…", "جارٍ الحفظ…")); setError("");
    try {
      for (const g of list) {
        // eslint-disable-next-line no-await-in-loop
        await saveGroupDivision(companyId, g, shownOf(g) || null);
      }
      setPick((p) => { const n = { ...p }; list.forEach((g) => delete n[g]); return n; });
      setSaved(true);
      await load();
    } catch (e) { setError(e.message); } finally { setBusy(""); }
  };

  return (
    <Section title={<Term id="fc_group_division">{L("Product group → division", "مجموعة المنتجات ← القسم")}</Term>}
      sub={L("Used when a customer has no division of its own (export customers are always Export). Then the owner's division, then Unassigned. Suggested = where most of the group's invoiced CRM deal value sits; nothing counts until it is saved.",
        "يُستخدم عندما لا يكون للعميل قسم خاص به (عملاء التصدير دائماً في التصدير). ثم قسم المالك، ثم غير مُسنَد. المقترح = القسم الذي يقع فيه معظم قيمة صفقات المجموعة المفوترة؛ لا يُحتسب شيء حتى يُحفظ.")}
      right={canEdit && pending.length > 0 && (
        <Btn onClick={() => save(pending)} disabled={!!busy} data-testid="gd-save-all">{L(`Save all (${pending.length})`, `حفظ الكل (${pending.length})`)}</Btn>
      )} data-testid="fc-group-divisions">
      {error && <Note tone="error" data-testid="gd-error">{error}</Note>}
      {busy && <Note data-testid="gd-busy">{busy}</Note>}
      {saved && <Note tone="ok" data-testid="gd-saved">{L("Saved. It counts from the next Run forecast; runs already made do not change.", "تم الحفظ. يُحتسب من التشغيل القادم؛ التشغيلات السابقة لا تتغير.")}</Note>}
      {allGroups.length === 0 ? <p className="text-sm text-gray-500">{L("No product groups in the ERP lines yet.", "لا توجد مجموعات منتجات في بنود ERP بعد.")}</p> : (
        <Table testid="gd-table" head={[L("Product group", "مجموعة المنتجات"), L("Division", "القسم"), L("Where it comes from", "المصدر"), ""]}>
          {allGroups.map((g) => {
            const sv = savedBy.get(g);
            const sg = sugg.get(g);
            const val = shownOf(g);
            const isSuggested = !sv && !(g in pick) && !!sg;
            return (
              <tr key={g} data-testid="gd-row" data-group={g}>
                <Td className="font-medium text-gray-900">{g}</Td>
                <Td>
                  {canEdit ? (
                    <select value={val} onChange={(e) => { const v = e.target.value; setPick((p) => ({ ...p, [g]: v })); setSaved(false); }}
                      className="px-2 py-1 text-sm border border-gray-300 rounded-md" data-testid="gd-select">
                      <option value="">{L("— none —", "— بلا —")}</option>
                      {divList.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                    </select>
                  ) : (val ? divisions[val] || L("Division", "قسم") : "—")}
                </Td>
                <Td className="text-xs text-gray-600">
                  {sv && !dirty(g) && <span data-testid="gd-saved-by">{L(`Saved by ${userName(sv.set_by)}, ${dayLabel(sv.set_at)}`, `حفظه ${userName(sv.set_by)}، ${dayLabel(sv.set_at)}`)}</span>}
                  {isSuggested && <span className="px-1.5 rounded bg-amber-100 text-amber-800" data-testid="gd-suggested">
                    {L(`Suggested: ${Math.round((Number(sg.division_value) / (Number(sg.group_value) || 1)) * 100)}% of ${SAR(sg.group_value)} SAR invoiced deal value — not saved`,
                      `مقترح: ${Math.round((Number(sg.division_value) / (Number(sg.group_value) || 1)) * 100)}% من ${SAR(sg.group_value)} ريال قيمة صفقات مفوترة — غير محفوظ`)}</span>}
                  {!sv && !sg && !(g in pick) && <span>{L("No deal history: not set", "لا سجل صفقات: غير محدد")}</span>}
                  {dirty(g) && !isSuggested && <span className="text-blue-700">{L("Changed — not saved", "تغيّر — غير محفوظ")}</span>}
                </Td>
                <Td>{canEdit && dirty(g) && <Btn kind="link" onClick={() => save([g])} disabled={!!busy} data-testid="gd-save">{L("Save", "حفظ")}</Btn>}</Td>
              </tr>
            );
          })}
        </Table>
      )}
    </Section>
  );
}
