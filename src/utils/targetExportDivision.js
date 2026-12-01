import { useEffect, useMemo, useState } from 'react';
import { supabase } from 'lib/supabase';
import { fetchExportFlags, fetchExportDivision } from 'utils/exportCustomers';
import { useDivisionsForUser } from 'components/DivisionPicker';
import {
  probeCustomerDivision, fetchCustomerDivisions, fetchCompanyDivisions, customerDivisionLabel,
} from 'utils/customerDivision';

/**
 * EXPORT CUSTOMERS' TARGETS ARE EXPORT (session 50a).
 *
 * Plan items, deals and future orders for an export customer are always
 * Export (session 22, enforced by the database). Targets were not: a
 * "by customers" target for Mohamed Kamal, December 2026, 400,000 for Al BADAH
 * (contacts.is_export = true), was saved on 3 Nov under PVC Compound, because
 * the division picker pre-selects the assignee's primary and nothing tied the
 * customer to Export.
 *
 * The rule, for a BY-CUSTOMERS target:
 *   every customer export      → the division is locked to Export
 *   export and local together  → not saved; they are two targets
 *   every customer local       → the picker, as before
 * By value and by product targets name no customer, so they keep the picker.
 *
 * ONE implementation for the four target forms (Director, Manager,
 * Supervisor, SalesTargetAssignment) and for /numbers-check, which lists the
 * rows saved before this existed.
 *
 * DEGRADES like utils/exportCustomers.js: when is_export cannot be read, no
 * customer is export and nothing is locked or blocked.
 */

export const BY_CUSTOMERS = 'by_clients';

/** The text shown where the division picker would be. */
export const exportCustomerLabel = (divisionName = 'Export', count = 1) =>
  `${divisionName} (Export customer${count > 1 ? 's' : ''})`;

/** Why a mixed target cannot be saved. */
export const mixedCustomersMessage = (localDivisionName) =>
  `Export and local customers must be separate targets (Export / ${localDivisionName || 'their division'})`;

/**
 * Which kind of by-customer target these customers make.
 * @returns {{ kind: 'none'|'export'|'local'|'mixed', exportIds: string[], localIds: string[] }}
 */
export function classifyTargetCustomers(contactIds, exportIdSet) {
  const ids = [...new Set((contactIds || []).filter(Boolean))];
  const exportIds = ids.filter((id) => exportIdSet && exportIdSet.has(id));
  const localIds = ids.filter((id) => !(exportIdSet && exportIdSet.has(id)));
  let kind = 'none';
  if (exportIds.length && localIds.length) kind = 'mixed';
  else if (exportIds.length) kind = 'export';
  else if (localIds.length) kind = 'local';
  return { kind, exportIds, localIds };
}

/** Why a target spanning customers of several divisions cannot be saved (session 51a). */
export const differentDivisionsMessage = (names) =>
  `Customers of different divisions must be separate targets (${(names || []).map((x) => x || 'their division').join(' / ')})`;

/**
 * SESSION 51a — each customer's own division counts too. A customer resolves
 * to Export when export, else to its own division (customer_division_for), else
 * to nothing (the picker decides). groups: the distinct resolved divisions,
 * null standing for "no division of its own".
 * @returns {{ groups: Array<string|null>, byCustomer: Map<string, string|null>, anyOwnDivision: boolean }}
 */
export function classifyTargetDivisions(contactIds, exportIdSet, exportDivisionId, ownDivisionOf) {
  const ids = [...new Set((contactIds || []).filter(Boolean))];
  const byCustomer = new Map();
  let anyOwnDivision = false;
  ids.forEach((id) => {
    if (exportDivisionId && exportIdSet && exportIdSet.has(id)) { byCustomer.set(id, exportDivisionId); return; }
    const own = (ownDivisionOf && ownDivisionOf(id)) || null;
    if (own) anyOwnDivision = true;
    byCustomer.set(id, own);
  });
  return { groups: [...new Set(byCustomer.values())], byCustomer, anyOwnDivision };
}

/**
 * The customers a by-customer form's target will hold: the ticked ones with an
 * amount (exactly what the save inserts into client_targets), or — before any
 * amount is typed — the ticked ones, so the lock shows as soon as a customer is
 * ticked.
 */
export function targetFormCustomerIds(clientTargets) {
  const ticked = (clientTargets || []).filter((ct) => ct && ct.enabled);
  const withAmount = ticked.filter((ct) => parseFloat(ct.target_amount) > 0);
  return (withAmount.length ? withAmount : ticked).map((ct) => ct.contact_id);
}

/**
 * For a target form.
 *
 * @param {object} p
 * @param {string} p.companyId
 * @param {string} p.userId           the assignee
 * @param {string} p.targetType       'total_value' | 'by_clients' | 'by_products'
 * @param {string[]} p.contactIds     the customers on screen (targetFormCustomerIds)
 * @param {string|null} p.divisionId  the picker's current value
 * @param {string|null} [p.editingTargetId]  an existing by-customer target being
 *        edited. Its saved client_targets count too: an edit changes the amount,
 *        and the customers it already holds stay on the row.
 * @returns {{
 *   locked: {id: string, label: string}|null,   pass to DivisionPicker `locked`
 *   kind: 'none'|'export'|'local'|'mixed',
 *   checking: boolean,                          the lookup for THESE customers has not finished
 *   blockMessage: string|null,                  why saving is not allowed right now
 * }}
 */
export function useTargetExportLock({
  companyId, userId, targetType, contactIds, divisionId, editingTargetId = null,
}) {
  const active = targetType === BY_CUSTOMERS;

  // The saved customers of the target being edited.
  const [saved, setSaved] = useState({ targetId: null, ids: [] });
  useEffect(() => {
    let alive = true;
    if (!active || !editingTargetId) { setSaved({ targetId: null, ids: [] }); return undefined; }
    (async () => {
      const { data, error } = await supabase.from('client_targets')
        .select('contact_id').eq('sales_target_id', editingTargetId);
      if (alive) setSaved({ targetId: editingTargetId, ids: error ? [] : (data || []).map((r) => r.contact_id) });
    })();
    return () => { alive = false; };
  }, [active, editingTargetId]);
  const savedReady = !active || !editingTargetId || saved.targetId === editingTargetId;

  const ids = useMemo(() => {
    if (!active) return [];
    const all = [...(saved.targetId === editingTargetId ? saved.ids : []), ...(contactIds || [])];
    return [...new Set(all.filter(Boolean))].sort();
  }, [active, contactIds, saved, editingTargetId]);
  const key = ids.join(',');

  // Export flags for exactly these customers, and which division is Export —
  // and (session 51a, only once customer_division_enabled() exists) each
  // customer's own division and the company's divisions.
  const [flags, setFlags] = useState({ key: null, exportIds: new Set(), division: null, own: new Map(), divisions: [] });
  useEffect(() => {
    let alive = true;
    if (!active || !key || !companyId) { setFlags({ key, exportIds: new Set(), division: null, own: new Map(), divisions: [] }); return undefined; }
    (async () => {
      const list = key.split(',');
      const [{ ids: exportIds }, division, on] = await Promise.all([
        fetchExportFlags(list),
        fetchExportDivision(companyId),
        probeCustomerDivision(),
      ]);
      const [ownInfo, divisions] = on
        ? await Promise.all([fetchCustomerDivisions(list), fetchCompanyDivisions(companyId)])
        : [new Map(), []];
      // Only a division of THIS company counts (the database's rule).
      const own = new Map();
      ownInfo.forEach((info, id) => {
        if (info?.divisionId && divisions.some((d) => d.id === info.divisionId)) own.set(id, info.divisionId);
      });
      // No Export division in this company: there is nothing to lock to, so no
      // customer counts as export (the rule useExportCustomer applies).
      if (alive) setFlags({ key, exportIds: division ? exportIds : new Set(), division: division || null, own, divisions });
    })();
    return () => { alive = false; };
  }, [active, key, companyId]);

  const { options, primaryId } = useDivisionsForUser({ companyId: active ? companyId : null, userId: active ? userId : null });

  if (!active) return { locked: null, kind: 'none', checking: false, blockMessage: null };

  // Only an answer about THESE customers (the session-25 rule).
  const checking = !savedReady || (!!key && flags.key !== key);
  if (checking) {
    return {
      locked: null,
      kind: 'none',
      checking: true,
      blockMessage: 'Checking which of these customers are export…',
    };
  }

  // SESSION 51a: a customer with a division of its own. Without any, the
  // session-50a rule below answers exactly as before.
  const split = classifyTargetDivisions(ids, flags.exportIds, flags.division?.id, (id) => flags.own.get(id));
  if (split.anyOwnDivision) {
    const nameOf = (id) => flags.divisions.find((d) => d.id === id)?.name
      || options.find((o) => o.id === id)?.name || null;
    if (split.groups.length === 1) {
      const only = split.groups[0];
      return {
        locked: { id: only, label: customerDivisionLabel(nameOf(only)) },
        kind: 'customer',
        checking: false,
        blockMessage: null,
      };
    }
    // The "no division of its own" part goes where the picker says, else the primary.
    const ownIds = new Set(split.groups.filter(Boolean));
    const localId = (divisionId && !ownIds.has(divisionId) && divisionId)
      || (primaryId && !ownIds.has(primaryId) && primaryId) || null;
    const names = split.groups.map((g) => (g ? nameOf(g) : nameOf(localId)));
    return { locked: null, kind: 'mixed', checking: false, blockMessage: differentDivisionsMessage(names) };
  }

  const { kind, exportIds } = classifyTargetCustomers(ids, flags.exportIds);
  if (kind === 'export') {
    return {
      locked: { id: flags.division.id, label: exportCustomerLabel(flags.division.name, exportIds.length) },
      kind,
      checking: false,
      blockMessage: null,
    };
  }
  if (kind === 'mixed') {
    // The local part's division: what the picker shows, unless that is Export
    // itself, then the assignee's primary.
    const nameOf = (id) => options.find((o) => o.id === id)?.name || null;
    const exportId = flags.division?.id;
    const local = (divisionId && divisionId !== exportId && nameOf(divisionId))
      || (primaryId && primaryId !== exportId && nameOf(primaryId))
      || options.find((o) => o.id !== exportId)?.name
      || null;
    return { locked: null, kind, checking: false, blockMessage: mixedCustomersMessage(local) };
  }
  return { locked: null, kind, checking: false, blockMessage: null };
}
