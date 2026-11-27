/**
 * ERP ↔ CRM MATCHING (session 50). Pure functions.
 *
 * A CRM customer carries no ERP code, so an ERP customer is matched once, by a
 * person, and the pair (erp_customer_aliases) is reused for every later month.
 * The screen suggests candidates:
 *   1. CODE — the ERP code already paired (then it is not "unmatched" at all),
 *      or the same code paired elsewhere in the file's customer group;
 *   2. NAME — the normalised names are equal (score 1), else share most of
 *      their words (score = shared ÷ longer, shown when ≥ 0.5).
 *
 * Normalising a name: trim, lower case, Arabic letters unified (أ إ آ → ا,
 * ى → ي, ة → ه, harakat and tatweel removed), Arabic digits as 0-9,
 * punctuation as spaces, a space between Arabic and Latin runs, and the
 * legal-form words removed: Co. / Company / Est. / Establishment / شركة /
 * مؤسسة (and Ltd / LLC). Nothing else is dropped.
 */
const AR_DIGITS = /[٠-٩۰-۹]/g;
const LEGAL = new Set(['co', 'company', 'est', 'establishment', 'ltd', 'llc', 'شركه', 'مؤسسه']);

export function normaliseName(s) {
  const t = String(s ?? '')
    .replace(AR_DIGITS, (d) => String((d.charCodeAt(0) & 0xf) % 10))
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/([؀-ۿ])([a-z0-9])/g, '$1 $2')
    .replace(/([a-z0-9])([؀-ۿ])/g, '$1 $2')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return t.split(/\s+/).filter((w) => w && !LEGAL.has(w)).join(' ');
}

/** A CRM customer's display name. */
export const contactName = (c) => (c?.company_name || [c?.first_name, c?.last_name].filter(Boolean).join(' ') || '').trim();

/** The customer's company: its own, else its owner's (371 JASCO PVC customers have none of their own). */
export const contactCompany = (c, userCompany) => c?.company_id || userCompany?.(c?.owner_id) || null;

function wordScore(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = new Set(a.split(' ')); const Bw = new Set(b.split(' '));
  let shared = 0;
  A.forEach((w) => { if (Bw.has(w)) shared += 1; });
  return shared / Math.max(A.size, Bw.size);
}

/**
 * Suggested CRM customers for one ERP customer, best first (at most `limit`).
 * `contacts` are the company's customers. `groupPairs` maps a customer group
 * code to the contact ids already paired with other codes of that group.
 */
export function suggestCustomers(erp, contacts, { groupPairs = null, limit = 3 } = {}) {
  const n = normaliseName(erp?.customer_name);
  const out = [];
  const byGroup = erp?.customer_group_code && groupPairs?.get(erp.customer_group_code);
  for (const c of contacts || []) {
    let score = 0; let why = null;
    if (byGroup && byGroup.has(c.id)) { score = 1.5; why = 'group'; }
    const s = wordScore(n, c._n ?? normaliseName(contactName(c)));   // _n: the name normalised once (prepareContacts)
    if (s > score) { score = s; why = s === 1 ? 'name' : 'similar'; }
    if (score >= 0.5) out.push({ contact: c, score, why });
  }
  return out.sort((a, b) => b.score - a.score || contactName(a.contact).localeCompare(contactName(b.contact))).slice(0, limit);
}

/** Contacts with their normalised name computed once, for many suggestions in a row. */
export const prepareContacts = (contacts) => (contacts || []).map((c) => ({ ...c, _n: normaliseName(contactName(c)) }));

/** Suggested CRM users for one ERP salesman (code or name), best first. */
export function suggestUsers(erpSalesman, users, { limit = 3 } = {}) {
  // "S07 Hussein" / "Hussein - S07": the code part (a word with a digit) is set
  // aside and the remaining words compared with the user's name.
  const words = normaliseName(erpSalesman).split(' ').filter((w) => w && !/\d/.test(w));
  const n = words.join(' ');
  const out = [];
  for (const u of users || []) {
    const name = normaliseName(u.full_name);
    const nameWords = new Set(name.split(' '));
    let s = wordScore(n, name);
    // Every ERP word is in the user's name ("Hussein" → "Hussein Ali").
    if (words.length && words.every((w) => nameWords.has(w))) s = Math.max(s, 0.75);
    if (s >= 0.5) out.push({ user: u, score: s, why: s === 1 ? 'name' : 'similar' });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Match rate over ERP codes: by codes and by net amount (a big customer matched counts more). */
export function matchRate(codes) {
  let n = 0; let m = 0; let amt = 0; let amtM = 0; let ignored = 0;
  for (const c of codes || []) {
    if (c.ignored) { ignored += 1; continue; }
    n += 1; amt += Math.abs(Number(c.net_amount) || 0);
    if (c.contact_id || c.user_id) { m += 1; amtM += Math.abs(Number(c.net_amount) || 0); }
  }
  return { codes: n, matched: m, ignored, pctCodes: n ? m / n : 0, pctAmount: amt ? amtM / amt : 0 };
}

// ── customer activity ────────────────────────────────────────────────────────
export const ACTIVITY = [
  { key: 'active', label: 'Active', hint: 'bought in the last 12 months' },
  { key: 'dormant', label: 'Dormant', hint: 'last bought 13–36 months ago' },
  { key: 'lapsed', label: 'No purchase in 36 months', hint: 'in the ERP data, but no invoice in 36 months' },
  { key: 'never', label: 'Never in ERP', hint: 'not paired with any ERP customer' },
];
/** Whole months from a yyyy-MM-dd to today's Riyadh yyyy-MM-dd (same month = 0). */
export function monthsAgo(date, today) {
  const [y1, m1] = String(date).slice(0, 7).split('-').map(Number);
  const [y2, m2] = String(today).slice(0, 7).split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}
/**
 * One class per CRM customer. `lastPurchase` is the last reconciled,
 * non-internal invoice day (or null); `inErp` whether any ERP code is paired
 * with the customer. Active = last purchase this month or in the 11 before it
 * (12 calendar months); Dormant = 12–35 months back (months 13–36);
 * otherwise "No purchase in 36 months"; never paired = "Never in ERP".
 */
export function activityClass({ lastPurchase, inErp }, today) {
  if (lastPurchase) {
    const k = monthsAgo(lastPurchase, today);
    if (k <= 11) return 'active';
    if (k <= 35) return 'dormant';
    return 'lapsed';
  }
  return inErp ? 'lapsed' : 'never';
}
