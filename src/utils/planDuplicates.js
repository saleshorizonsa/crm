// DUPLICATE PLAN ITEMS AND FUTURE ORDERS (session 52a).
//
// Production, Alseyed, 30 Nov – 1 Dec 2026: 3.50M of a 5.65M December plan
// were copies of one customer (same amount, same month), and two identical
// pending January future orders sat for one customer. Two causes:
//   (a) Future Orders → "Move to Current Sales Plan" added an item to the
//       current month although the same owner already had an open/converted
//       item for that customer there;
//   (b) a deal's "Move to Future" asks for a replacement plan item, and the
//       replacement was the SAME customer — one click, a December item AND a
//       January order for the same business.
//
// ONE rule, read by every create path, the numbers-check and the Sales
// Monitor, so they cannot disagree about what a duplicate is:
//
//   plan item      same owner, same customer, same month, status open or
//                  converted (what "planned this month" means everywhere)
//   future order   same owner, same customer, same month, status pending
//
// "Same customer" is the same contact, or the same name normalised the way
// planningDrill.customerKey normalises it (trimmed, spaces collapsed,
// upper-cased) — the Monitor's own customer identity.
//
// Nothing here changes or deletes a row. A duplicate is ASKED about (Cancel /
// Add anyway, with a reason); the reason is written onto the NEW row — a plan
// item's notes, a future order's reason — and nothing else.
import { supabase } from 'lib/supabase';

export const PLANNED_STATUSES = ['open', 'converted'];
export const PENDING_ORDER_STATUS = 'pending';

/** The line "Add anyway" writes into the new row. Parsed back by duplicateReasonOf. */
export const DUPLICATE_REASON_PREFIX = 'Added although already planned this month: ';
export const DUPLICATE_ORDER_REASON_PREFIX = 'Added although already pending for this month: ';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const fmt = (n) => Math.round(num(n)).toLocaleString('en-US');
const pad = (n) => String(n).padStart(2, '0');
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Trimmed, whitespace collapsed, upper-cased; '' when there is no name. */
export function normName(s) {
  return String(s || '').trim().replace(/\s+/g, ' ').toUpperCase();
}

/** yyyy-MM-01 of any yyyy-MM / yyyy-MM-dd / Date. */
export function monthStartOf(m) {
  if (m instanceof Date) return `${m.getFullYear()}-${pad(m.getMonth() + 1)}-01`;
  const s = String(m || '');
  return /^\d{4}-\d{2}/.test(s) ? `${s.slice(0, 7)}-01` : '';
}

/** Last day of that month, yyyy-MM-dd. */
export function monthEndOf(m) {
  const start = monthStartOf(m);
  if (!start) return '';
  const y = Number(start.slice(0, 4));
  const mo = Number(start.slice(5, 7));
  return `${start.slice(0, 7)}-${pad(new Date(y, mo, 0).getDate())}`;
}

/** "December 2026". */
export function monthLabelOf(m) {
  const start = monthStartOf(m);
  if (!start) return '';
  return `${MONTH_LONG[Number(start.slice(5, 7)) - 1]} ${start.slice(0, 4)}`;
}

/**
 * Same customer: the same contact, or — when either side has no contact or
 * the contacts differ only by record — the same normalised name.
 */
export function sameCustomer(a, b) {
  if (!a || !b) return false;
  if (a.contact_id && b.contact_id && a.contact_id === b.contact_id) return true;
  const na = normName(a.customer_name);
  return !!na && na === normName(b.customer_name);
}

/** The customer identity used for grouping (the Monitor's customerKey). */
export function duplicateCustomerKey(row, contactName = null) {
  const viaContact = row?.contact_id ? contactName?.get?.(row.contact_id) : null;
  const name = normName(viaContact || row?.customer_name || row?.title || '');
  if (name) return `n:${name}`;
  return row?.contact_id ? `c:${row.contact_id}` : 'n:—';
}

/** "Already planned this month: 1,750,000 (open)" — every existing item, joined. */
export function alreadyPlannedMessage(items) {
  const parts = (items || []).map((o) => `${fmt(o.planned_amount)} (${o.status || 'open'})`);
  return `Already planned this month: ${parts.join(', ')}`;
}

/** "Already a pending future order for January 2027: 1,750,000". */
export function alreadyPendingMessage(orders, month) {
  const parts = (orders || []).map((o) => fmt(o.planned_amount));
  return `Already a pending future order for ${monthLabelOf(month)}: ${parts.join(', ')}`;
}

/** The replacement-customer refusal (brief, session 52a). */
export function replacementSameCustomerMessage(month) {
  return `This customer's business is moving to ${monthLabelOf(month) || 'a later month'}. The replacement must be another customer.`;
}

/** notes + the reason line, for a plan item added anyway. */
export function withDuplicateReason(notes, reason) {
  const line = `${DUPLICATE_REASON_PREFIX}${String(reason || '').trim()}`;
  return notes && String(notes).trim() ? `${String(notes).trim()}\n${line}` : line;
}

/** The reason recorded on a row added anyway, or null. Reads notes or reason. */
export function duplicateReasonOf(row) {
  const text = `${row?.notes || ''}\n${row?.reason || ''}`;
  for (const prefix of [DUPLICATE_REASON_PREFIX, DUPLICATE_ORDER_REASON_PREFIX]) {
    const at = text.indexOf(prefix);
    if (at >= 0) return text.slice(at + prefix.length).split('\n')[0].trim() || null;
  }
  return null;
}

/**
 * The owner's open/converted plan items for this customer in this month.
 * A failed read returns { items: [], error } — the caller lets the create
 * through (a guard must never stop work because a read failed) and logs it.
 */
export async function findPlannedItems({ companyId, ownerId, contactId = null, customerName = '', month, excludeId = null }) {
  const start = monthStartOf(month);
  if (!companyId || !ownerId || !start) return { items: [], error: null };
  const { data, error } = await supabase
    .from('opportunities')
    .select('id, owner_id, contact_id, customer_name, planned_amount, status, expected_month, deal_id, notes')
    .eq('company_id', companyId)
    .eq('owner_id', ownerId)
    .in('status', PLANNED_STATUSES)
    .gte('expected_month', start)
    .lte('expected_month', monthEndOf(start));
  if (error) return { items: [], error };
  const probe = { contact_id: contactId, customer_name: customerName };
  return { items: (data || []).filter((o) => o.id !== excludeId && sameCustomer(o, probe)), error: null };
}

/** The owner's pending future orders for this customer in this month. */
export async function findPendingOrders({ companyId, ownerId, contactId = null, customerName = '', month }) {
  const start = monthStartOf(month);
  if (!companyId || !ownerId || !start) return { orders: [], error: null };
  const { data, error } = await supabase
    .from('future_orders')
    .select('id, owner_id, contact_id, customer_name, planned_amount, status, expected_month')
    .eq('company_id', companyId)
    .eq('owner_id', ownerId)
    .eq('status', PENDING_ORDER_STATUS)
    .gte('expected_month', start)
    .lte('expected_month', monthEndOf(start));
  if (error) return { orders: [], error };
  const probe = { contact_id: contactId, customer_name: customerName };
  return { orders: (data || []).filter((o) => sameCustomer(o, probe)), error: null };
}

/**
 * The deal an invoice-balance plan item is the remainder of, or null.
 * utils/invoiceBalance.js writes it to replaces_deal_id and leaves
 * is_replacement unset; a real replacement (is_replacement true) is not one.
 */
export function balanceSourceOf(row) {
  return row && !row.is_replacement && row.replaces_deal_id ? row.replaces_deal_id : null;
}

/**
 * One key per piece of BUSINESS among rows of one owner/customer/month. A
 * balance item and the item converted into its source deal (deal_id = that
 * deal) share a key: they are one deal, split by a short invoice — not two
 * plans. Every other row is its own key, exactly as before.
 * @returns {Map<rowId, key>}
 */
export function businessKeys(rows) {
  const sources = new Set((rows || []).map(balanceSourceOf).filter(Boolean));
  const out = new Map();
  (rows || []).forEach((r) => {
    const src = balanceSourceOf(r);
    out.set(r.id, src ? `deal:${src}` : (r.deal_id && sources.has(r.deal_id) ? `deal:${r.deal_id}` : `id:${r.id}`));
  });
  return out;
}

/**
 * Group rows into duplicate sets: same owner, same customer key, same month,
 * holding TWO OR MORE pieces of business (businessKeys). Biggest first.
 * `rows` must already be filtered to the statuses that count
 * (PLANNED_STATUSES / pending).
 * @returns {Array<{ key, ownerId, month, customer, rows, count, copies, amount, extra }>}
 *   count  = rows in the group (all listed); copies = pieces of business − 1;
 *   extra  = the amount above ONE piece (the sum of all but the largest piece).
 */
export function groupDuplicates(rows, { contactName = null, monthOf = (r) => r.expected_month } = {}) {
  const groups = new Map();
  (rows || []).forEach((r) => {
    const month = monthStartOf(monthOf(r));
    if (!r?.owner_id || !month) return;
    const key = `${r.owner_id}|${month}|${duplicateCustomerKey(r, contactName)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  });
  const out = [];
  groups.forEach((list, key) => {
    if (list.length < 2) return;
    const keys = businessKeys(list);
    const pieces = new Map();
    list.forEach((r) => { const k = keys.get(r.id); pieces.set(k, (pieces.get(k) || 0) + num(r.planned_amount)); });
    if (pieces.size < 2) return;
    const sorted = list.slice().sort((a, b) => num(b.planned_amount) - num(a.planned_amount)
      || String(a.created_at || '').localeCompare(String(b.created_at || '')));
    const amount = sorted.reduce((s, r) => s + num(r.planned_amount), 0);
    const first = sorted[0];
    out.push({
      key,
      ownerId: first.owner_id,
      month: monthStartOf(monthOf(first)),
      customer: (first.contact_id && contactName?.get?.(first.contact_id)) || first.customer_name || '—',
      rows: sorted,
      count: sorted.length,
      copies: pieces.size - 1,
      amount,
      extra: amount - Math.max(...pieces.values()),
    });
  });
  return out.sort((a, b) => b.extra - a.extra || a.key.localeCompare(b.key));
}

/**
 * contact id -> name (company name, else first + last), the Monitor's
 * contactName map, for duplicateCustomerKey. One read per 200 ids.
 */
export async function fetchContactNames(ids) {
  const out = new Map();
  const list = [...new Set((ids || []).filter(Boolean))];
  for (let i = 0; i < list.length; i += 200) {
    // eslint-disable-next-line no-await-in-loop
    const { data, error } = await supabase.from('contacts')
      .select('id, company_name, first_name, last_name').in('id', list.slice(i, i + 200));
    if (error) return { names: out, error };
    (data || []).forEach((c) => {
      const nm = c.company_name || [c.first_name, c.last_name].filter(Boolean).join(' ');
      if (nm) out.set(c.id, nm);
    });
  }
  return { names: out, error: null };
}

/** Flat rows for an .xlsx export of duplicate groups. */
export function duplicateExportRows(groups, { nameOf = (id) => id, kind = 'plan item' } = {}) {
  const rows = [];
  (groups || []).forEach((g, gi) => {
    g.rows.forEach((r, i) => {
      rows.push({
        Group: gi + 1,
        Copy: `${i + 1} of ${g.count}`,
        Salesman: nameOf(g.ownerId) || '',
        Customer: r.customer_name || g.customer,
        Month: monthLabelOf(g.month),
        Amount: Math.round(num(r.planned_amount) * 100) / 100,
        Status: r.status || '',
        Kind: kind,
        'Created at': String(r.created_at || '').slice(0, 16).replace('T', ' '),
        'Reason recorded': duplicateReasonOf(r) || '',
        'Balance of deal': balanceSourceOf(r) || '',
        'Record id': r.id,
      });
    });
  });
  return rows;
}
