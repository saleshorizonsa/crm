import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Btn, Note, Section, Table, Td, SAR, monthLabel, dayLabel } from "../../../settings/components/erp/ui";
import { lockedForecastLines, targetsOfYear, createTargets } from "../../../../services/forecastSimpleService";
import {
  draftYearOf, forecastByPerson, managerAllocations, newCustomersByDivision, teamTargets, existingKeys, heldByManager, yearMonths, monthBounds,
} from "../../../../utils/targetDraft";

/**
 * NEXT YEAR'S TARGETS FROM THE LOCKED FORECAST (21 Dec 2026). Two steps, as the
 * target rules in the database require (see utils/targetDraft.js):
 *   director → each manager's yearly amount per division (forecast + growth %);
 *   manager  → monthly targets for himself and his team, scaled to that amount.
 * Nothing is written until the button is clicked; rows that already have a target
 * are left alone.
 */
const n0 = (x) => SAR(x, 0);
const K = (...p) => p.map((x) => x || "").join("\u0001");
const REASON = {
  no_owner: ["Customer has no owner", "العميل بلا مالك"],
  no_division: ["No division", "بلا قسم"],
  no_manager: ["No manager above the owner", "لا يوجد مدير فوق المالك"],
};

export default function TargetDraftPanel({ companyId, me, users, divName, userName, L }) {
  const role = me?.role;
  const isDirector = role === "director";
  const isManager = role === "manager";
  const [state, setState] = useState({ loading: true });
  const [growth, setGrowth] = useState({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const src = await lockedForecastLines(companyId);
      if (!src) { setState({ loading: false, none: true }); return; }
      const year = draftYearOf(src.run);
      const targets = await targetsOfYear(companyId, year).catch(() => []);
      setState({ loading: false, run: src.run, lines: src.lines, year, targets });
    } catch (e) { setState({ loading: false, error: e.message }); }
  }, [companyId]);
  useEffect(() => { load(); }, [load]);

  const draft = useMemo(() => (state.lines ? forecastByPerson(state.lines, users || [], state.year) : null), [state.lines, state.year, users]);
  const exist = useMemo(() => existingKeys(state.targets || [], state.year), [state.targets, state.year]);
  const divisions = useMemo(() => [...new Set((draft?.people || []).map((p) => p.division_id))], [draft]);

  // Step 1 (director): yearly amount per manager × division, with the division's new customers line.
  const ncByDiv = useMemo(() => (state.run ? newCustomersByDivision(state.run.summary?.new_customers, state.lines) : {}), [state.run, state.lines]);
  const alloc = useMemo(() => (draft ? managerAllocations(draft.people, growth, ncByDiv) : []), [draft, growth, ncByDiv]);
  const unplaced = alloc.unplaced || [];
  const hasNc = alloc.some((a) => a.newCustomers > 0);
  // Step 2 (manager): his team's monthly targets.
  const held = useMemo(() => (isManager && state.targets ? heldByManager(state.targets, me.id, state.year) : {}), [isManager, state.targets, me?.id, state.year]);
  const team = useMemo(() => (draft && isManager ? draft.people.filter((p) => p.manager_id === me.id) : []), [draft, isManager, me?.id]);
  const plan = useMemo(() => teamTargets(team, held), [team, held]);

  if (!isDirector && !isManager && role !== "admin") return null;
  const yearText = state.year || "";
  const title = L(`${yearText || "Next year's"} targets from the forecast`, `أهداف ${yearText} من التوقع`);

  if (state.loading) return <Section title={title} data-testid="erpfc-draft"><p className="text-sm text-gray-500">{L("Loading…", "جارٍ التحميل…")}</p></Section>;
  if (state.error) return <Section title={title} data-testid="erpfc-draft"><Note tone="error">{state.error}</Note></Section>;
  if (state.none) {
    return (
      <Section title={L("Next year's targets from the forecast", "أهداف السنة القادمة من التوقع")} data-testid="erpfc-draft">
        <p className="text-sm text-gray-500" data-testid="erpfc-draft-none">{L("The target draft is made from a locked forecast. None is locked yet: a director locks it in Settings → ERP data → Forecast.", "تُعد مسودة الأهداف من توقع مقفل. لا يوجد توقع مقفل بعد: يقفله المدير العام من الإعدادات ← بيانات ERP ← التوقع.")}</p>
      </Section>
    );
  }

  const run = state.run;
  const filled = draft.sources.filter((s) => s.from && s.from !== s.month);
  const sub = L(
    `From the forecast locked ${dayLabel(run.locked_at)} (data through ${monthLabel(run.data_through)}), with its approved adjustments.${filled.length ? ` ${filled.map((s) => monthLabel(s.month)).join(", ")} use the forecast for ${filled.map((s) => monthLabel(s.from)).join(", ")} (same calendar month).` : ""}`,
    `من التوقع المقفل في ${dayLabel(run.locked_at)} (البيانات حتى ${monthLabel(run.data_through)})، مع التعديلات المعتمدة.`);
  const note = `Draft from the forecast locked ${dayLabel(run.locked_at)} (data through ${String(run.data_through).slice(0, 7)})`;

  const toAssign = draft.toAssign.filter((t) => t.total > 0.5);
  const toAssignBox = toAssign.length > 0 && (
    <Note tone="warn" data-testid="erpfc-draft-unassigned">
      {L(`${n0(toAssign.reduce((s, t) => s + t.total, 0))} SAR of the forecast is nobody's target yet: `, `${n0(toAssign.reduce((s, t) => s + t.total, 0))} ريال من التوقع ليست هدفاً لأحد بعد: `)}
      {toAssign.map((t) => `${L(...REASON[t.reason])}${t.owner_id ? ` (${userName(t.owner_id)})` : ""}${t.division_id ? ` · ${divName(t.division_id)}` : ""} ${n0(t.total)}`).join("; ")}.
      {L(" Assign those customers, then lock a new forecast.", " عيّن هؤلاء العملاء ثم اقفل توقعاً جديداً.")}
    </Note>
  );

  const run1 = async () => {
    const rows = alloc.filter((a) => !exist.yearly.has(K(a.manager_id, a.division_id)));
    if (!rows.length) return;
    const total = rows.reduce((s, a) => s + a.amount, 0);
    if (!window.confirm(L(`Create ${rows.length} yearly ${state.year} targets for managers, ${n0(total)} SAR in all?`, `إنشاء ${rows.length} هدفاً سنوياً لعام ${state.year} للمديرين، بإجمالي ${n0(total)} ريال؟`))) return;
    setBusy(true); setMsg(null);
    try {
      await createTargets(rows.map((a) => ({
        assigned_by: me.id, assigned_to: a.manager_id, company_id: companyId, target_amount: a.amount, currency: "SAR",
        period_type: "yearly", period_start: `${state.year}-01-01`, period_end: `${state.year}-12-31`, status: "active",
        target_type: "total_value", division_id: a.division_id, notes: `${note}${a.newCustomers ? `, new customers ${a.newCustomers}` : ""}, growth ${a.growth}%`,
      })));
      setMsg({ tone: "ok", text: L(`${rows.length} targets created. Each manager can now set his team's monthly targets here.`, `أُنشئ ${rows.length} هدفاً. يمكن لكل مدير الآن تحديد أهداف فريقه الشهرية هنا.`) });
      await load();
    } catch (e) { setMsg({ tone: "error", text: e.message }); }
    setBusy(false);
  };

  const run2 = async () => {
    const rows = plan.rows.filter((r) => !exist.monthly.has(K(r.owner_id, r.division_id, r.month)));
    if (!rows.length) return;
    const total = rows.reduce((s, r) => s + r.amount, 0);
    if (!window.confirm(L(`Create ${rows.length} monthly ${state.year} targets for you and your team, ${n0(total)} SAR in all?`, `إنشاء ${rows.length} هدفاً شهرياً لعام ${state.year} لك ولفريقك، بإجمالي ${n0(total)} ريال؟`))) return;
    setBusy(true); setMsg(null);
    try {
      await createTargets(rows.map((r) => {
        const b = monthBounds(r.month);
        return {
          assigned_by: me.id, assigned_to: r.owner_id, company_id: companyId, target_amount: r.amount, currency: "SAR",
          period_type: "monthly", period_start: b.start, period_end: b.end, status: "active",
          target_type: "total_value", division_id: r.division_id, notes: note,
        };
      }));
      setMsg({ tone: "ok", text: L(`${rows.length} monthly targets created.`, `أُنشئ ${rows.length} هدفاً شهرياً.`) });
      await load();
    } catch (e) { setMsg({ tone: "error", text: e.message }); }
    setBusy(false);
  };

  // ── Director / admin: step 1 ──
  if (!isManager) {
    const pending = alloc.filter((a) => !exist.yearly.has(K(a.manager_id, a.division_id)));
    return (
      <Section title={title} sub={sub} data-testid="erpfc-draft">
        <div className="space-y-4">
          <p className="text-sm text-gray-600">{L("Step 1 of 2: each manager gets a yearly amount per division: his team's forecast, plus his share of that division's new customers estimate, plus the growth you set. Step 2: each manager turns it into monthly targets for his team, here on his Forecast page.", "الخطوة 1 من 2: يحصل كل مدير على مبلغ سنوي لكل قسم: توقع فريقه، زائد حصته من تقدير العملاء الجدد للقسم، زائد النمو الذي تحدده. الخطوة 2: يحوّله كل مدير إلى أهداف شهرية لفريقه من صفحة التوقع.")}</p>
          <div className="flex flex-wrap gap-3" data-testid="erpfc-draft-growth">
            {divisions.map((d) => (
              <label key={d} className="flex items-center gap-2 text-sm">
                <span className="text-gray-700">{divName(d)}</span>
                <input type="number" step="1" value={growth[d] ?? 0} disabled={!isDirector}
                  onChange={(e) => setGrowth((g) => ({ ...g, [d]: e.target.value === "" ? 0 : Number(e.target.value) }))}
                  className="w-20 px-2 py-1 border border-gray-300 rounded text-right tabular-nums" data-testid="erpfc-draft-growth-input" />
                <span className="text-gray-500">%</span>
              </label>
            ))}
          </div>
          <Table testid="erpfc-draft-alloc" head={[L("Manager", "المدير"), L("Division", "القسم"), { label: L("Forecast", "التوقع"), right: true }, ...(hasNc ? [{ label: L("New customers", "عملاء جدد"), right: true }] : []), { label: L("Growth", "النمو"), right: true }, { label: L(`${state.year} target`, `هدف ${state.year}`), right: true }, L("Status", "الحالة")]}>
            {alloc.map((a) => {
              const done = exist.yearly.has(K(a.manager_id, a.division_id));
              return (
                <tr key={K(a.manager_id, a.division_id)} data-testid="erpfc-draft-alloc-row">
                  <Td>{userName(a.manager_id)}</Td><Td>{divName(a.division_id)}</Td><Td right>{n0(a.forecast)}</Td>
                  {hasNc && <Td right data-testid="erpfc-draft-alloc-new">{a.newCustomers ? n0(a.newCustomers) : "—"}</Td>}
                  <Td right>{a.growth}%</Td><Td right className="font-medium">{n0(a.amount)}</Td>
                  <Td className={done ? "text-emerald-700" : "text-gray-500"}>{done ? L("Already has a target", "له هدف بالفعل") : L("Will be created", "سيُنشأ")}</Td>
                </tr>
              );
            })}
            <tr className="border-t border-gray-300 font-medium">
              <Td>{L("Total", "الإجمالي")}</Td><Td /><Td right>{n0(alloc.reduce((s, a) => s + a.forecast, 0))}</Td>
              {hasNc && <Td right>{n0(alloc.reduce((s, a) => s + a.newCustomers, 0))}</Td>}<Td />
              <Td right data-testid="erpfc-draft-alloc-total">{n0(alloc.reduce((s, a) => s + a.amount, 0))}</Td><Td />
            </tr>
          </Table>
          {hasNc && (
            <p className="text-xs text-gray-500" data-testid="erpfc-draft-new-note">
              {L("New customers: the forecast's estimate of what customers who have not bought yet will bring (average of the last 3 years), less the new business salesmen have already named. Each division's part is shared among its managers by their team's forecast.",
                "العملاء الجدد: تقدير التوقع لما سيجلبه عملاء لم يشتروا بعد (متوسط آخر 3 سنوات)، مطروحاً منه الأعمال الجديدة التي سمّاها المندوبون. يُوزّع جزء كل قسم على مديريه حسب توقع فرقهم.")}
            </p>
          )}
          {unplaced.length > 0 && (
            <Note tone="warn" data-testid="erpfc-draft-new-unplaced">
              {L("New customers estimate with no manager to give it to: ", "تقدير عملاء جدد بلا مدير يُمنح له: ")}
              {unplaced.map((u) => `${divName(u.division_id)} ${n0(u.amount)}`).join("; ")}.
            </Note>
          )}
          {toAssignBox}
          {msg && <Note tone={msg.tone} data-testid="erpfc-draft-msg">{msg.text}</Note>}
          {isDirector ? (
            <Btn data-edit onClick={run1} disabled={busy || !pending.length} data-testid="erpfc-draft-create">
              {pending.length ? L(`Give managers their ${state.year} targets (${pending.length})`, `امنح المديرين أهداف ${state.year} (${pending.length})`) : L("Every manager has his target", "لكل مدير هدفه")}
            </Btn>
          ) : (
            <Note tone="info">{L("Only a director can give managers their targets.", "المدير العام وحده يمنح المديرين أهدافهم.")}</Note>
          )}
        </div>
      </Section>
    );
  }

  // ── Manager: step 2 ──
  const months = yearMonths(state.year);
  const byPerson = new Map();
  plan.rows.forEach((r) => {
    const k = K(r.owner_id, r.division_id);
    if (!byPerson.has(k)) byPerson.set(k, { owner_id: r.owner_id, division_id: r.division_id, months: {}, total: 0 });
    const e = byPerson.get(k); e.months[r.month] = r.amount; e.total += r.amount;
  });
  const lines = [...byPerson.values()].sort((a, b) => b.total - a.total);
  const pending = plan.rows.filter((r) => !exist.monthly.has(K(r.owner_id, r.division_id, r.month)));
  return (
    <Section title={title} sub={sub} data-testid="erpfc-draft">
      <div className="space-y-4">
        <p className="text-sm text-gray-600">{L("Step 2 of 2: monthly targets for you and your team, from each person's forecast, scaled to the yearly amount the director gave you for each division. Amounts are rounded down, so they never pass that amount.", "الخطوة 2 من 2: أهداف شهرية لك ولفريقك من توقع كل شخص، معدّلة لتساوي المبلغ السنوي الذي منحك إياه المدير العام لكل قسم.")}</p>
        {plan.missing.length > 0 && (
          <Note tone="warn" data-testid="erpfc-draft-missing">
            {L(`No ${state.year} amount from the director yet for: ${plan.missing.map(divName).join(", ")}. Those divisions get no targets until he gives one.`, `لا يوجد مبلغ ${state.year} من المدير العام بعد لـ: ${plan.missing.map(divName).join("، ")}.`)}
          </Note>
        )}
        {lines.length > 0 && (
          <div className="overflow-x-auto">
            <Table testid="erpfc-draft-team" head={[L("Person", "الشخص"), L("Division", "القسم"), { label: L("Year", "السنة"), right: true }, ...months.map((m) => ({ label: monthLabel(m).slice(0, 3), right: true }))]}>
              {lines.map((p) => (
                <tr key={K(p.owner_id, p.division_id)} data-testid="erpfc-draft-team-row">
                  <Td className="whitespace-nowrap">{userName(p.owner_id)}</Td><Td className="whitespace-nowrap">{divName(p.division_id)}</Td>
                  <Td right className="font-medium">{n0(p.total)}</Td>
                  {months.map((m) => <Td key={m} right className={exist.monthly.has(K(p.owner_id, p.division_id, m)) ? "text-emerald-700" : ""}>{p.months[m] ? n0(p.months[m]) : "—"}</Td>)}
                </tr>
              ))}
              <tr className="border-t border-gray-300 font-medium">
                <Td>{L("Total", "الإجمالي")}</Td><Td />
                <Td right data-testid="erpfc-draft-team-total">{n0(lines.reduce((s, p) => s + p.total, 0))}</Td>
                {months.map((m) => <Td key={m} right>{n0(lines.reduce((s, p) => s + (p.months[m] || 0), 0))}</Td>)}
              </tr>
            </Table>
          </div>
        )}
        {Object.keys(held).length > 0 && (
          <p className="text-xs text-gray-500" data-testid="erpfc-draft-held">
            {L("Given to you for the year: ", "الممنوح لك للسنة: ")}{Object.entries(held).map(([d, v]) => `${divName(d)} ${n0(v)}`).join(" · ")}
          </p>
        )}
        {toAssignBox}
        {msg && <Note tone={msg.tone} data-testid="erpfc-draft-msg">{msg.text}</Note>}
        <Btn data-edit onClick={run2} disabled={busy || !pending.length} data-testid="erpfc-draft-create">
          {pending.length ? L(`Create ${state.year} monthly targets (${pending.length})`, `إنشاء أهداف ${state.year} الشهرية (${pending.length})`) : lines.length ? L("Every month has its target", "لكل شهر هدفه") : L("Nothing to create yet", "لا شيء لإنشائه بعد")}
        </Btn>
      </div>
    </Section>
  );
}
