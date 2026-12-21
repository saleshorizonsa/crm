import React, { useCallback, useState } from "react";
import VisitSheet from "components/VisitSheet";
import { money } from "components/DrillSheet";
import { NO_CUSTOMER, isDayOff } from "utils/salesMonitor";
import { RESPONSE_TONE, toneChip, purposeChip } from "utils/monitorColours";
import { PURPOSE_LABEL } from "utils/visitPurpose";
import { ContactStrategyDot } from "components/strategy/StrategyBadge";

/**
 * ONE DAY'S VISITS, CALLS AND WHATSAPPS — the list the Sales Monitor and the
 * Insights Visits panel both render (session 34), from computeSalesMonitor's
 * `dayContacts` and `noVisitPeople`. Nothing is computed here.
 *
 *   per salesman  time · type · customer ("customer not recorded" if none) ·
 *                 In plan + plan value · response · next action · outcome
 *   no contact    the target-holders in scope with nothing that day. On a day
 *                 off (Friday, Saturday) they are listed but not flagged.
 *
 * A row opens the read-only Visit sheet (components/VisitSheet.jsx). It never
 * opens a deal or a customer by itself: the sheet's two links do, when pressed
 * (CEO, 2026-11-12 — a director wants to see the visit, not edit a deal).
 */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const shortDay = (d) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ""));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : "—";
};

// responseChips (session 42, Sales Monitor only): the response as a coloured
// pill — the word kept. Off by default, so the Insights panel is unchanged.
// range (Sales Monitor, 21 Dec 2026): utils/salesMonitor.visitRange's result.
// Given, the list shows that From–To range instead of model.day — with a date
// on every row when it spans more than one day. Not given (Insights), nothing
// changes.
export default function DailyVisitsList({ model, onOpenPerson = null, noContactTestid = "monitor-no-visit", showOutcome = true, responseChips = false, range = null }) {
  const contacts = range ? range.rows : model.dayContacts;
  const noContact = range ? range.noContact : model.noVisitPeople;
  const dayOff = range ? range.allDaysOff : isDayOff(model.day);
  const showDate = !!range && !range.single;
  const when = range && !range.single ? `${shortDay(range.from)} – ${shortDay(range.to)}` : shortDay(range ? range.from : model.day);
  const [sheet, setSheet] = useState(null);
  const closeSheet = useCallback(() => setSheet(null), []);
  const byPerson = new Map();
  contacts.forEach((r) => {
    if (!byPerson.has(r.ownerId)) byPerson.set(r.ownerId, []);
    byPerson.get(r.ownerId).push(r);
  });
  // One day: in time order. A range: newest day first, each day in time order.
  const groups = [...byPerson.entries()]
    .map(([pid, rows]) => [pid, [...rows].sort((a, b) => (showDate ? b.date.localeCompare(a.date) : 0) || String(a.time || "").localeCompare(String(b.time || "")))])
    .sort((a, b) => a[1][0].person.localeCompare(b[1][0].person));

  return (
    <div className="space-y-4">
      {groups.map(([pid, rows]) => (
        <div key={pid} data-testid={`day-person-${pid}`}>
          <h3 className="text-sm font-semibold text-gray-800">{rows[0].person} <span className="font-normal text-gray-500">· {rows.length}</span></h3>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-xs mt-1">
              <tbody className="divide-y divide-gray-50">
                {rows.map((r) => {
                  return (
                    <tr
                      key={r.id}
                      data-testid={`day-row-${r.id}`}
                      onClick={() => setSheet(r)}
                      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSheet(r); } }}
                      tabIndex={0}
                      title="Open the visit"
                      className="cursor-pointer hover:bg-gray-50 focus:outline-none focus-visible:bg-gray-50"
                    >
                      {showDate && <td className="py-1.5 pr-2 text-gray-600 whitespace-nowrap w-24" data-testid="day-row-date">{shortDay(r.date)}</td>}
                      <td className="py-1.5 pr-2 font-mono text-gray-500 w-12">{r.time || "—"}</td>
                      <td className="py-1.5 pr-2 w-20">{r.kindLabel}</td>
                      {/* Session 40: the purpose, once the column exists (no amount: 40a). */}
                      {model.purposeColumns && (
                        <td className="py-1.5 pr-2 whitespace-nowrap" data-testid="day-row-purpose">
                          <span className={purposeChip(r.purpose)}>{PURPOSE_LABEL[r.purpose]}</span>
                        </td>
                      )}
                      <td className={`py-1.5 pr-2 ${r.customerKnown ? "text-gray-900" : "italic text-gray-500"}`}>{r.customerKnown ? r.customer : NO_CUSTOMER}{r.customerId && <> <ContactStrategyDot contactId={r.customerId} withLabel={false} /></>}</td>
                      <td className="py-1.5 pr-2">
                        {r.inPlan
                          ? <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded border bg-blue-50 text-blue-700 border-blue-200">In plan · {money(r.planValue)}</span>
                          : <span className="text-gray-300">—</span>}
                      </td>
                      <td className={`py-1.5 pr-2 capitalize ${responseChips ? "" : r.response === "negative" ? "text-red-700" : r.response === "positive" ? "text-emerald-700" : "text-gray-600"}`}>
                        {responseChips && RESPONSE_TONE[r.response]
                          ? <span data-deco="wrap" className={toneChip(RESPONSE_TONE[r.response])}>{r.response}</span>
                          : r.response || "—"}
                      </td>
                      <td className="py-1.5 pr-2 text-gray-700">{r.nextAction || "—"}</td>
                      {showOutcome && <td className="py-1.5 text-gray-600">{r.planOutcome || ""}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ))}
      {!contacts.length && <p className="text-sm text-gray-500">Nothing logged {range && !range.single ? "from" : "on"} {when}.</p>}
      {sheet && <VisitSheet row={sheet} nameOf={model.userName || (() => null)} onClose={closeSheet} showPurpose={!!model.purposeColumns} />}
      <div data-testid={noContactTestid}>
        <h3 className="text-sm font-semibold text-gray-800">
          {range && !range.single ? "No contact in these dates" : "No contact that day"} ({noContact.length}){dayOff ? (range && !range.single ? " — all days off, not flagged" : " — a day off, not flagged") : ""}
        </h3>
        {noContact.length ? (
          <ul className="mt-1 flex flex-wrap gap-1.5">
            {noContact.map((p) => {
              const cls = dayOff
                ? "border-gray-200 bg-gray-50 text-gray-600"
                : "border-red-200 bg-red-50 text-red-700 hover:bg-red-100";
              const body = <>{p.name}<span className={dayOff ? "text-gray-400" : "text-red-500"}> · last {shortDay(p.lastVisit)}</span></>;
              return (
                <li key={p.id} data-testid={`no-contact-${p.id}`} data-flagged={dayOff ? "no" : "yes"}>
                  {onOpenPerson
                    ? <button type="button" onClick={() => onOpenPerson(p.id)} className={`text-xs px-2 py-1 rounded border ${cls}`}>{body}</button>
                    : <span className={`inline-block text-xs px-2 py-1 rounded border ${cls}`}>{body}</span>}
                </li>
              );
            })}
          </ul>
        ) : <p className="text-xs text-gray-500 mt-1">Everyone logged at least one.</p>}
      </div>
    </div>
  );
}
