import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  customerCodes, companyUsers, companyContacts, pairCustomers, unpairCustomer, createCustomer,
  erpSalesmen, pairSalesman, unpairSalesman,
} from "../../../../services/erpService";
import { suggestCustomers, suggestUsers, matchRate, contactName, normaliseName, prepareContacts } from "../../../../utils/erpMatching";
import { Btn, Note, Section, Table, Td, SAR, pctText } from "./ui";

const PAGE = 50;
const WHY = { group: "same customer group", name: "same name", similar: "similar name" };

/** Pick any CRM customer of the company by typing part of the name. */
function ContactPicker({ contacts, onPick, testid }) {
  const [q, setQ] = useState("");
  const hits = useMemo(() => {
    const n = normaliseName(q);
    if (n.length < 2) return [];
    return contacts.filter((c) => (c._n ?? normaliseName(contactName(c))).includes(n)).slice(0, 8);
  }, [q, contacts]);
  return (
    <div className="relative">
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Pick another customer…" data-testid={testid}
        className="w-56 px-2 py-1 border border-gray-300 rounded-md text-sm" />
      {hits.length > 0 && (
        <ul className="absolute z-10 mt-1 w-72 bg-white border border-gray-200 rounded-md shadow-lg max-h-56 overflow-y-auto">
          {hits.map((c) => (
            <li key={c.id}>
              <button type="button" className="w-full text-left px-2 py-1 text-sm hover:bg-blue-50" data-testid="erp-pick-hit"
                onClick={() => { setQ(""); onPick(c); }}>{contactName(c)}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CustomerMatch({ companyId, userId, refresh }) {
  const [codes, setCodes] = useState(null);
  const [contacts, setContacts] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [wholeGroup, setWholeGroup] = useState({});
  const [showMatched, setShowMatched] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      const users = await companyUsers(companyId);
      const [c, k] = await Promise.all([companyContacts(companyId, users), customerCodes(companyId)]);
      setContacts(prepareContacts(c)); setCodes(k);
    } catch (e) { setError(e.message); }
  }, [companyId]);
  useEffect(() => { load(); }, [load, refresh]);

  const byId = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  // Customer group → the codes in it, and the CRM customers its paired codes point at.
  const groups = useMemo(() => {
    const g = new Map();
    for (const k of codes || []) {
      if (!k.customer_group_code) continue;
      if (!g.has(k.customer_group_code)) g.set(k.customer_group_code, { codes: [], contacts: new Set() });
      g.get(k.customer_group_code).codes.push(k);
      if (k.contact_id) g.get(k.customer_group_code).contacts.add(k.contact_id);
    }
    return g;
  }, [codes]);
  const groupPairs = useMemo(() => new Map([...groups].map(([code, v]) => [code, v.contacts])), [groups]);
  const rate = useMemo(() => matchRate(codes || []), [codes]);
  const unmatched = useMemo(() => {
    const n = normaliseName(q);
    return (codes || []).filter((k) => !k.contact_id && !k.ignored)
      .filter((k) => !n || normaliseName(`${k.customer_code} ${k.customer_name}`).includes(n))
      .sort((a, b) => Math.abs(Number(b.net_amount) || 0) - Math.abs(Number(a.net_amount) || 0) || String(a.customer_code).localeCompare(String(b.customer_code)));
  }, [codes, q]);
  const matched = useMemo(() => (codes || []).filter((k) => k.contact_id || k.ignored), [codes]);

  const run = async (fn) => {
    setBusy(true); setError("");
    try { await fn(); await load(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  /** The codes one decision applies to: this one, or every unmatched code of its group. */
  const targets = (k) => {
    if (!wholeGroup[k.customer_code] || !k.customer_group_code) return [k];
    return (groups.get(k.customer_group_code)?.codes || []).filter((x) => !x.contact_id && !x.ignored);
  };
  const accept = (k, contact) => run(() => pairCustomers(companyId, targets(k), contact.id));
  const ignore = (k) => run(() => pairCustomers(companyId, targets(k), null));
  const createNew = (k) => run(async () => {
    const c = await createCustomer(companyId, k.customer_name || k.customer_code, userId);
    await pairCustomers(companyId, targets(k), c.id);
  });

  if (!codes) return <p className="text-sm text-gray-500">{error || "Loading ERP customers…"}</p>;
  return (
    <Section title="Customers"
      sub="Each ERP customer code is paired once with a CRM customer; the pair is reused for every later month."
      right={(
        <div className="text-sm text-right" data-testid="erp-match-rate">
          <div><b>{pctText(rate.pctCodes)}</b> of codes matched ({rate.matched.toLocaleString()} of {rate.codes.toLocaleString()})</div>
          <div className="text-xs text-gray-500">{pctText(rate.pctAmount)} of net sales · {rate.ignored} ignored</div>
        </div>
      )}>
      {error && <Note tone="error">{error}</Note>}
      {codes.length === 0 ? <Note tone="info">No ERP customer yet — upload a file first.</Note> : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <input type="search" value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE); }} placeholder="Find an ERP customer…"
              data-testid="erp-match-search" className="w-64 px-2 py-1 border border-gray-300 rounded-md text-sm" />
            <span className="text-xs text-gray-500">{unmatched.length.toLocaleString()} not matched yet, largest first</span>
          </div>
          <Table testid="erp-unmatched" head={["ERP customer", "Group", { label: "Net (SAR)", right: true }, "Suggested CRM customer", "Or"]}>
            {unmatched.slice(0, shown).map((k) => {
              const sugg = suggestCustomers(k, contacts, { groupPairs });
              const g = k.customer_group_code ? groups.get(k.customer_group_code) : null;
              const groupOpen = g ? g.codes.filter((x) => !x.contact_id && !x.ignored).length : 0;
              return (
                <tr key={k.customer_code} data-testid="erp-unmatched-row" data-code={k.customer_code}>
                  <Td><div className="font-medium">{k.customer_name || "—"}</div><div className="text-xs text-gray-500">{k.customer_code} · {Number(k.lines).toLocaleString()} lines</div></Td>
                  <Td className="text-xs">
                    {k.customer_group_code ? (
                      <>
                        <div>{k.customer_group_code} <span className="text-gray-400">({g?.codes.length} code{g?.codes.length === 1 ? "" : "s"})</span></div>
                        {groupOpen > 1 && (
                          <label className="flex items-center gap-1 mt-1">
                            <input type="checkbox" checked={!!wholeGroup[k.customer_code]} data-testid="erp-whole-group"
                              onChange={(e) => setWholeGroup((w) => ({ ...w, [k.customer_code]: e.target.checked }))} />
                            all {groupOpen} unmatched codes of the group
                          </label>
                        )}
                      </>
                    ) : "—"}
                  </Td>
                  <Td right>{SAR(k.net_amount)}</Td>
                  <Td>
                    {sugg.length ? sugg.map((s) => (
                      <div key={s.contact.id} className="flex items-center gap-2">
                        <Btn kind="secondary" className="!py-0.5" disabled={busy} data-testid="erp-accept" onClick={() => accept(k, s.contact)}>Accept</Btn>
                        <span>{contactName(s.contact)}</span><span className="text-[11px] text-gray-400">{WHY[s.why]}</span>
                      </div>
                    )) : <span className="text-xs text-gray-400">no close name</span>}
                  </Td>
                  <Td className="space-y-1">
                    <ContactPicker contacts={contacts} onPick={(c) => accept(k, c)} testid="erp-pick" />
                    <div className="space-x-3">
                      <Btn kind="link" disabled={busy} onClick={() => createNew(k)} data-testid="erp-create">Create as new customer</Btn>
                      <Btn kind="link" disabled={busy} onClick={() => ignore(k)} data-testid="erp-ignore" className="text-gray-600">Ignore</Btn>
                    </div>
                  </Td>
                </tr>
              );
            })}
          </Table>
          {unmatched.length > shown && <Btn kind="secondary" onClick={() => setShown((n) => n + PAGE)}>Show {Math.min(PAGE, unmatched.length - shown)} more</Btn>}
          <div>
            <Btn kind="link" onClick={() => setShowMatched((v) => !v)} data-testid="erp-show-matched">{showMatched ? "Hide" : "Show"} matched and ignored ({matched.length.toLocaleString()})</Btn>
            {showMatched && (
              <Table testid="erp-matched" head={["ERP customer", "Group", "CRM customer", ""]}>
                {matched.map((k) => (
                  <tr key={k.customer_code} data-testid="erp-matched-row" data-code={k.customer_code}>
                    <Td>{k.customer_name} <span className="text-xs text-gray-500">· {k.customer_code}</span></Td>
                    <Td className="text-xs">{k.customer_group_code || "—"}</Td>
                    <Td>{k.ignored ? <span className="text-gray-500">Ignored</span> : contactName(byId.get(k.contact_id)) || k.contact_id}</Td>
                    <Td><Btn kind="link" disabled={busy} onClick={() => run(() => unpairCustomer(companyId, k.customer_code))}>Undo</Btn></Td>
                  </tr>
                ))}
              </Table>
            )}
          </div>
        </>
      )}
    </Section>
  );
}

function SalesmanMatch({ companyId, refresh }) {
  const [rows, setRows] = useState(null);
  const [users, setUsers] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setError("");
    try {
      const [u, s] = await Promise.all([companyUsers(companyId), erpSalesmen(companyId)]);
      setUsers(u.filter((x) => x.is_active !== false)); setRows(s);
    } catch (e) { setError(e.message); }
  }, [companyId]);
  useEffect(() => { load(); }, [load, refresh]);
  const byId = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  const rate = useMemo(() => matchRate(rows || []), [rows]);
  const run = async (fn) => {
    setBusy(true); setError("");
    try { await fn(); await load(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  if (!rows) return <p className="text-sm text-gray-500">{error || "Loading ERP salesmen…"}</p>;
  return (
    <Section title="Salesmen" sub="Each ERP salesman code or name is paired once with a CRM user."
      right={<div className="text-sm" data-testid="erp-salesman-rate"><b>{pctText(rate.pctCodes)}</b> matched ({rate.matched} of {rate.codes})</div>}>
      {error && <Note tone="error">{error}</Note>}
      {rows.length === 0 ? <Note tone="info">No ERP salesman yet — upload a file first.</Note> : (
        <Table testid="erp-salesmen" head={["ERP salesman", { label: "Net (SAR)", right: true }, "CRM user", ""]}>
          {rows.map((s) => {
            const sugg = s.user_id || s.ignored ? [] : suggestUsers(s.erp_salesman, users);
            return (
              <tr key={s.erp_salesman} data-testid="erp-salesman-row" data-salesman={s.erp_salesman}>
                <Td className="font-medium">{s.erp_salesman}<div className="text-xs text-gray-500">{Number(s.lines).toLocaleString()} lines</div></Td>
                <Td right>{SAR(s.net_amount)}</Td>
                <Td>
                  {s.user_id ? <span data-testid="erp-salesman-paired">{byId.get(s.user_id)?.full_name || s.user_id}</span>
                    : s.ignored ? <span className="text-gray-500">Ignored</span> : (
                      <div className="flex flex-wrap items-center gap-2">
                        {sugg.map((x) => (
                          <Btn key={x.user.id} kind="secondary" className="!py-0.5" disabled={busy} data-testid="erp-salesman-accept"
                            onClick={() => run(() => pairSalesman(companyId, s.erp_salesman, x.user.id))}>{x.user.full_name}</Btn>
                        ))}
                        <select defaultValue="" disabled={busy} data-testid="erp-salesman-pick"
                          onChange={(e) => e.target.value && run(() => pairSalesman(companyId, s.erp_salesman, e.target.value))}
                          className="px-2 py-1 border border-gray-300 rounded-md text-sm bg-white">
                          <option value="">Pick a user…</option>
                          {users.map((u) => <option key={u.id} value={u.id}>{u.full_name} ({u.role})</option>)}
                        </select>
                      </div>
                    )}
                </Td>
                <Td className="whitespace-nowrap space-x-3">
                  {(s.user_id || s.ignored)
                    ? <Btn kind="link" disabled={busy} onClick={() => run(() => unpairSalesman(companyId, s.erp_salesman))}>Undo</Btn>
                    : <Btn kind="link" className="text-gray-600" disabled={busy} onClick={() => run(() => pairSalesman(companyId, s.erp_salesman, null))}>Ignore</Btn>}
                </Td>
              </tr>
            );
          })}
        </Table>
      )}
    </Section>
  );
}

export default function ErpMatch({ companyId, userId, refresh }) {
  const [part, setPart] = useState("customers");
  return (
    <div className="space-y-4" data-testid="erp-match">
      <div className="inline-flex rounded-md border border-gray-200 overflow-hidden">
        {[["customers", "Customers"], ["salesmen", "Salesmen"]].map(([k, l]) => (
          <button key={k} type="button" onClick={() => setPart(k)} data-testid={`erp-match-${k}`}
            className={`px-3 py-1.5 text-sm ${part === k ? "bg-blue-600 text-white" : "bg-white text-gray-700"}`}>{l}</button>
        ))}
      </div>
      {part === "customers" ? <CustomerMatch companyId={companyId} userId={userId} refresh={refresh} /> : <SalesmanMatch companyId={companyId} refresh={refresh} />}
    </div>
  );
}
