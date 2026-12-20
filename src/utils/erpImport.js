/**
 * ERP INVOICE IMPORT (session 50 — Blind forecast, step 1). Pure functions:
 * header mapping, row parsing and validation, the line hash, chunking, and
 * the template. Nothing here talks to the database (services/erpService.js).
 *
 * One file = one batch. A line is identified by (company, invoice number,
 * material, document type, line hash); the hash is taken over the line's
 * content plus its occurrence number among identical lines of the same file,
 * so two genuinely identical lines on one invoice stay two lines, and
 * uploading the same file again adds nothing.
 *
 * Credit notes are stored NEGATIVE (amount and quantity) whether the ERP
 * exports them positive or negative. Internal / related-party sales are kept
 * but flagged; every total and view excludes them.
 *
 * Finance's monthly sales report (JASCO PVC, from Dec 2026) is read as it is:
 * its "(NEW)" customer and item-group columns and "QTY in TON" are matched by
 * exact header; a column it does not have can be filled by a RULE instead
 * (RULE = -2 in the mapping): document type from the amount's sign, internal
 * = No on every line, unit = TON when the quantity column is in tons. Its
 * product groups lose their "1- " numbering, and take the spelling the company
 * already uses ("SANITARY" → "Sanitary"). Quantities are read to 4 decimals
 * and amounts to 2 (toFixed), as the earlier uploads were prepared; the
 * database keeps 3 and 2.
 * Finance's file is cumulative (2021 to the latest month), so the screen
 * imports only the months not loaded yet (newMonthsOnly).
 */

// ── the columns ──────────────────────────────────────────────────────────────
// required: the import refuses a file without it. recommended: used when present.
// `exact`: headers matched only when equal (never "contained"), checked with the
// aliases in the exact pass. `rule`: what the field takes when the file has no
// such column (mapping value RULE).
export const RULE = -2;
export const ERP_FIELDS = [
  { key: 'invoice_no', label: 'Invoice number', ar: 'رقم الفاتورة', required: true,
    aliases: ['invoice number', 'invoice no', 'invoice no.', 'invoice #', 'invoice', 'billing document', 'document number', 'doc no', 'رقم الفاتورة', 'رقم المستند', 'الفاتورة'] },
  { key: 'invoice_date', label: 'Invoice date', ar: 'تاريخ الفاتورة', required: true,
    aliases: ['invoice date', 'billing date', 'document date', 'posting date', 'date', 'تاريخ الفاتورة', 'تاريخ المستند', 'التاريخ'] },
  { key: 'order_date', label: 'Order date', ar: 'تاريخ الطلب', required: false,
    aliases: ['order date', 'sales order date', 'so date', 'تاريخ الطلب', 'تاريخ امر البيع', 'تاريخ أمر البيع'] },
  { key: 'customer_code', label: 'Customer code', ar: 'رقم العميل', required: true,
    aliases: ['customer code', 'customer no', 'customer number', 'customer id', 'sold-to party', 'sold to', 'account code', 'كود العميل', 'رقم العميل', 'رمز العميل'],
    exact: ['customer number (new)', 'customer code (new)', 'customer no (new)'] },
  { key: 'customer_name', label: 'Customer name', ar: 'اسم العميل', required: true,
    aliases: ['customer name', 'customer', 'sold-to name', 'account name', 'اسم العميل', 'العميل'],
    exact: ['customer name (new)'] },
  { key: 'customer_group_code', label: 'Customer group code', ar: 'رمز مجموعة العملاء', required: false,
    aliases: ['customer group code', 'customer group', 'group code', 'parent code', 'رمز مجموعة العملاء', 'مجموعة العملاء', 'كود المجموعة'] },
  { key: 'material_code', label: 'Material code', ar: 'رمز المادة', required: true,
    aliases: ['material code', 'material', 'material no', 'item code', 'product code', 'sku', 'رمز المادة', 'كود المادة', 'رقم المادة', 'كود الصنف', 'رقم الصنف'],
    exact: ['item', 'item (new)'] },
  { key: 'product_group', label: 'Product group', ar: 'مجموعة المنتج', required: true,
    aliases: ['product group', 'material group', 'item group', 'category', 'مجموعة المنتج', 'مجموعة المواد', 'مجموعة الصنف', 'الفئة'],
    exact: ['item group (new)', 'product group (new)'] },
  { key: 'quantity', label: 'Quantity', ar: 'الكمية', required: true,
    aliases: ['quantity', 'qty', 'billed quantity', 'invoiced quantity', 'الكمية'],
    exact: ['qty in ton', 'qty in tons', 'quantity in ton', 'quantity in tons', 'quantity (ton)', 'qty (ton)'] },
  { key: 'unit', label: 'Unit', ar: 'الوحدة', required: true,
    aliases: ['unit', 'uom', 'unit of measure', 'sales unit', 'base unit', 'الوحدة', 'وحدة القياس'],
    rule: 'TON (the quantity column is in tons)' },
  { key: 'net_amount', label: 'Net amount without VAT (SAR)', ar: 'صافي المبلغ بدون ضريبة', required: true,
    aliases: ['net amount without vat (sar)', 'net amount without vat', 'net amount', 'net value', 'net sales', 'amount excl vat', 'amount without vat', 'net', 'صافي المبلغ بدون ضريبة', 'صافي المبلغ', 'المبلغ بدون ضريبة', 'صافي القيمة', 'المبلغ الصافي'] },
  { key: 'salesman', label: 'Salesman code or name', ar: 'المندوب', required: true,
    aliases: ['salesman code or name', 'salesman', 'salesman code', 'salesman name', 'sales employee', 'sales rep', 'sales person', 'المندوب', 'مندوب المبيعات', 'البائع', 'رمز المندوب', 'اسم المندوب'] },
  { key: 'doc_type', label: 'Document type', ar: 'نوع المستند', required: true,
    aliases: ['document type', 'doc type', 'billing type', 'type', 'نوع المستند', 'نوع الوثيقة', 'النوع'],
    rule: 'From the amount: negative = Credit note' },
  { key: 'is_internal', label: 'Internal or related-party sale', ar: 'بيع داخلي أو لطرف ذي علاقة', required: true,
    aliases: ['internal or related-party sale', 'internal or related party sale', 'internal sale', 'related party', 'related-party', 'internal', 'intercompany', 'بيع داخلي أو لطرف ذي علاقة', 'بيع داخلي', 'طرف ذو علاقة', 'داخلي'],
    rule: 'No on every line (no internal sales)' },
  { key: 'region', label: 'Region or city', ar: 'المنطقة أو المدينة', required: false,
    aliases: ['region or city', 'region', 'city', 'area', 'المنطقة أو المدينة', 'المنطقة', 'المدينة'] },
];
export const REQUIRED_FIELDS = ERP_FIELDS.filter((f) => f.required).map((f) => f.key);
export const CHUNK_SIZE = 500;
export const PREVIEW_ROWS = 20;

// ── text helpers ─────────────────────────────────────────────────────────────
const AR_DIGITS = /[٠-٩۰-۹]/g;
const toLatinDigits = (s) => String(s).replace(AR_DIGITS, (d) => String((d.charCodeAt(0) & 0xf) % 10));
/** A header as compared: lower case, Arabic letters unified, punctuation and spacing folded. */
export function normHeader(h) {
  return toLatinDigits(String(h ?? ''))
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')       // harakat, tatweel
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[_\-–—/\\.:()[\]#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A quantity header that says the quantity is in tons ("QTY in TON", "Quantity (tons)"). */
export const isTonHeader = (h) => /\b(ton|tons|tonne|tonnes|طن)\b/.test(normHeader(h));

/**
 * Which file column feeds which field. `saved` (the company's last mapping,
 * { field: header }) wins where that header is still in the file; otherwise
 * an exact alias match, then a contained alias (longest alias first).
 * Then the rules: a quantity in tons sets the unit to TON (unless the saved
 * mapping named a unit column); a missing document type or internal column
 * takes its rule. Returns { field: columnIndex | RULE }.
 */
export function detectMapping(headers, saved = null) {
  const H = (headers || []).map(normHeader);
  const map = {};
  const used = new Set();
  const fromSaved = new Set();
  if (saved) {
    for (const f of ERP_FIELDS) {
      const want = saved[f.key];
      if (want == null) continue;
      const i = H.indexOf(normHeader(want));
      if (i >= 0 && !used.has(i)) { map[f.key] = i; used.add(i); fromSaved.add(f.key); }
    }
  }
  for (const f of ERP_FIELDS) {
    if (map[f.key] != null) continue;
    const al = [...(f.exact || []), ...f.aliases].map(normHeader);
    const i = H.findIndex((h, k) => !used.has(k) && al.includes(h));
    if (i >= 0) { map[f.key] = i; used.add(i); }
  }
  for (const f of ERP_FIELDS) {
    if (map[f.key] != null) continue;
    const al = f.aliases.map(normHeader).filter((a) => a.length >= 4).sort((a, b) => b.length - a.length);
    const i = H.findIndex((h, k) => !used.has(k) && h && al.some((a) => h.includes(a)));
    if (i >= 0) { map[f.key] = i; used.add(i); }
  }
  if (map.quantity != null && isTonHeader(headers[map.quantity]) && !fromSaved.has('unit')) map.unit = RULE;
  if (map.doc_type == null) map.doc_type = RULE;
  if (map.is_internal == null) map.is_internal = RULE;
  return map;
}
/** The mapping as { field: header text }, to remember for the company's next file. */
export const mappingToHeaders = (map, headers) => Object.fromEntries(Object.entries(map).filter(([, i]) => i != null && i >= 0).map(([k, i]) => [k, String(headers[i] ?? '')]));
export const missingRequired = (map) => REQUIRED_FIELDS.filter((k) => map[k] == null || (map[k] < 0 && !(map[k] === RULE && ERP_FIELDS.find((f) => f.key === k)?.rule)));

// ── values ───────────────────────────────────────────────────────────────────
const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => {
  const Y = Number(y); const M = Number(m); const D = Number(d);
  if (!(Y >= 1990 && Y <= 2100 && M >= 1 && M <= 12 && D >= 1 && D <= 31)) return null;
  const dt = new Date(Date.UTC(Y, M - 1, D));
  if (dt.getUTCMonth() !== M - 1) return null;               // 31 Feb
  return `${Y}-${pad(M)}-${pad(D)}`;
};
/** A calendar date as yyyy-MM-dd: Excel serial, Date, yyyy-mm-dd, dd/mm/yyyy (day first, as in Saudi exports). */
export function parseDate(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    // xlsx gives a local-midnight Date for a date cell; read its local parts.
    return ymd(v.getFullYear(), v.getMonth() + 1, v.getDate());
  }
  if (typeof v === 'number') {
    if (Number.isInteger(v) && v >= 19900101 && v <= 21001231) return parseDate(String(v));   // 20261005
    if (!(v > 20000 && v < 80000)) return null;              // 1954 – 2119 as Excel serials
    const ms = Math.round((v - 25569) * 86400000);
    const d = new Date(ms);
    return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  const s = toLatinDigits(String(v)).trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/);
  if (m) return ymd(m[1], m[2], m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[ T].*)?$/);
  if (m) return ymd(m[3], m[2], m[1]);
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return ymd(m[1], m[2], m[3]);
  if (/^\d{5}(\.\d+)?$/.test(s)) return parseDate(Number(s));
  return null;
}
/** A number: thousands separators, Arabic digits and separators, (1,234.50) and trailing minus as negative. */
export function parseNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v == null) return null;
  let s = toLatinDigits(String(v)).trim().replace(/٫/g, '.').replace(/[٬،,\s]/g, '').replace(/(SAR|ر\.?س\.?|﷼)/gi, '');
  if (s === '') return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/-$/.test(s)) { neg = true; s = s.slice(0, -1); }
  if (!/^[-+]?\d*\.?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}
const DOC_INVOICE = ['invoice', 'inv', 'sales invoice', 'tax invoice', 'billing', 'f2', 'فاتوره', 'فاتوره مبيعات', 'فاتوره ضريبيه'];
const DOC_CREDIT = ['credit note', 'credit memo', 'credit', 'cn', 'cr', 'return', 'returns', 'sales return', 'g2', 're', 'اشعار دائن', 'إشعار دائن', 'مرتجع', 'مرتجعات', 'مردود', 'اشعار خصم'];
/** 'invoice' | 'credit_note' | null. */
export function parseDocType(v) {
  const s = normHeader(v);
  if (!s) return null;
  if (DOC_INVOICE.map(normHeader).includes(s)) return 'invoice';
  if (DOC_CREDIT.map(normHeader).includes(s)) return 'credit_note';
  if (/credit|return|مرتجع|دائن/.test(s)) return 'credit_note';
  if (/invoice|فاتوره/.test(s)) return 'invoice';
  return null;
}
/** Internal / related-party flag: true | false | null (unreadable). Blank means No. */
export function parseYesNo(v) {
  if (v === true || v === false) return v;
  if (v == null || String(v).trim() === '') return false;
  const s = normHeader(v);
  if (['yes', 'y', 'true', '1', 'internal', 'related', 'related party', 'intercompany', 'نعم', 'داخلي'].includes(s)) return true;
  if (['no', 'n', 'false', '0', 'external', 'لا', 'خارجي'].includes(s)) return false;
  return null;
}
/**
 * A product group as stored: the "1- " / "12 - " numbering of Finance's report
 * removed, and the company's existing spelling when one matches regardless of
 * case ("SANITARY" → "Sanitary"). `known`: the company's product groups.
 */
export function cleanGroup(v, known = []) {
  const s = toLatinDigits(String(v ?? '')).replace(/\s+/g, ' ').trim().replace(/^\d{1,3}\s*[-–.)]\s+(?=\S)/, '').trim();
  if (!s) return null;
  const k = (known || []).find((g) => g && String(g).toLowerCase() === s.toLowerCase());
  return k ? String(k) : s;
}
const text = (v) => {
  if (v == null) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  return toLatinDigits(String(v)).replace(/\s+/g, ' ').trim();
};

// ── the line hash ────────────────────────────────────────────────────────────
// cyrb53: a fast 53-bit string hash; with invoice, material and doc type also in
// the unique key a collision would need two different lines of the SAME
// invoice and material to collide.
export function hash53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed; let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}
const lineKey = (l) => [l.invoice_no, l.invoice_date, l.customer_code, l.material_code, l.quantity, l.net_amount.toFixed(2),
  l.doc_type, l.is_internal ? 1 : 0, l.salesman_raw || '', l.unit || ''].join('␟');

/**
 * Parse the data rows (arrays, header row excluded) with a mapping.
 * Returns { lines, errors, summary }. A row with any error is NOT imported;
 * errors carry the spreadsheet row number (header = row 1).
 */
export function parseRows(rows, map, { firstRowNumber = 2, knownGroups = [] } = {}) {
  const lines = [];
  const errors = [];
  const seen = new Map();
  const get = (r, k) => (map[k] == null || map[k] < 0 ? undefined : r[map[k]]);
  (rows || []).forEach((r, idx) => {
    const rowNo = idx + firstRowNumber;
    if (!r || r.every((c) => c == null || String(c).trim() === '')) return;   // blank row
    const why = [];
    const invoice_no = text(get(r, 'invoice_no'));
    const customer_code = text(get(r, 'customer_code'));
    const material_code = text(get(r, 'material_code'));
    if (!invoice_no) why.push('no invoice number');
    if (!customer_code) why.push('no customer code');
    if (!material_code) why.push('no material code');
    const invoice_date = parseDate(get(r, 'invoice_date'));
    if (!invoice_date) why.push(`invoice date "${text(get(r, 'invoice_date'))}" is not a date`);
    const rawOrder = get(r, 'order_date');
    const order_date = rawOrder == null || text(rawOrder) === '' ? null : parseDate(rawOrder);
    if (rawOrder != null && text(rawOrder) !== '' && !order_date) why.push(`order date "${text(rawOrder)}" is not a date`);
    // A blank quantity is a value-only line (a discount or price correction): 0.
    const rawQty = get(r, 'quantity');
    const qty = rawQty == null || text(rawQty) === '' ? 0 : parseNumber(rawQty);
    if (qty == null) why.push(`quantity "${text(rawQty)}" is not a number`);
    const amt = parseNumber(get(r, 'net_amount'));
    if (amt == null) why.push(`net amount "${text(get(r, 'net_amount'))}" is not a number`);
    const doc_type = map.doc_type === RULE ? (amt == null ? null : amt < 0 ? 'credit_note' : 'invoice') : parseDocType(get(r, 'doc_type'));
    if (!doc_type && map.doc_type !== RULE) why.push(`document type "${text(get(r, 'doc_type'))}" is neither Invoice nor Credit note`);
    const is_internal = map.is_internal === RULE ? false : parseYesNo(get(r, 'is_internal'));
    if (is_internal == null) why.push(`internal "${text(get(r, 'is_internal'))}" is neither Yes nor No`);
    if (why.length) { errors.push({ row: rowNo, reasons: why }); return; }
    // Credit notes negative, invoices positive — whatever sign the export used.
    // An invoice line with a negative amount is a correction the ERP should
    // send as a credit note: reported, not guessed.
    if (doc_type === 'invoice' && amt < 0) { errors.push({ row: rowNo, reasons: ['negative amount on an Invoice line (should it be a Credit note?)'] }); return; }
    const sign = doc_type === 'credit_note' ? -1 : 1;
    const line = {
      invoice_no,
      invoice_date,
      order_date,
      customer_code,
      customer_name: text(get(r, 'customer_name')) || null,
      customer_group_code: text(get(r, 'customer_group_code')) || null,
      material_code,
      product_group: cleanGroup(get(r, 'product_group'), knownGroups),
      quantity: sign * Number(Math.abs(qty).toFixed(4)),
      unit: map.unit === RULE ? 'TON' : (text(get(r, 'unit')) || null),
      net_amount: sign * Number(Math.abs(amt).toFixed(2)),
      doc_type,
      is_internal,
      salesman_raw: text(get(r, 'salesman')) || null,
      region: text(get(r, 'region')) || null,
    };
    const key = lineKey(line);
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    line.line_hash = `${hash53(key)}-${n}`;
    line.raw = { row: rowNo };
    lines.push(line);
  });
  return { lines, errors, summary: summarise(lines) };
}

/** Every month (yyyy-MM) from `from` to `to` (dates or months), inclusive. */
export function monthsBetween(from, to) {
  if (!from || !to) return [];
  let [y, m] = String(from).slice(0, 7).split('-').map(Number);
  const [ty, tm] = String(to).slice(0, 7).split('-').map(Number);
  const out = [];
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1; if (m > 12) { m = 1; y += 1; }
    if (out.length > 1200) break;
  }
  return out;
}
/** The months the company's batches already cover (rejected batches do not count). */
export const loadedMonths = (batches) => new Set((batches || []).filter((b) => b.status !== 'rejected')
  .flatMap((b) => monthsBetween(b.period_from, b.period_to)));
/** Split lines into months not loaded yet (`fresh`) and months already loaded (`skipped`). */
export function newMonthsOnly(lines, loaded) {
  const fresh = []; const skipped = [];
  for (const l of lines || []) (loaded && loaded.has(l.invoice_date.slice(0, 7)) ? skipped : fresh).push(l);
  return { fresh, skipped };
}

/** Totals the screen shows before importing. */
export function summarise(lines) {
  let net = 0; let internal = 0; let credit = 0; let from = null; let to = null;
  const months = new Map();
  for (const l of lines) {
    if (l.is_internal) internal += l.net_amount; else net += l.net_amount;
    if (l.doc_type === 'credit_note' && !l.is_internal) credit += l.net_amount;
    if (!from || l.invoice_date < from) from = l.invoice_date;
    if (!to || l.invoice_date > to) to = l.invoice_date;
    const m = l.invoice_date.slice(0, 7);
    if (!l.is_internal) months.set(m, (months.get(m) || 0) + l.net_amount);
  }
  const r2 = (x) => Math.round(x * 100) / 100;
  return {
    lines: lines.length, net: r2(net), internal: r2(internal), creditNotes: r2(credit), from, to,
    months: [...months.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, v]) => ({ month, net: r2(v) })),
  };
}

export const chunk = (arr, n = CHUNK_SIZE) => {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

/**
 * The template: sheet "Invoice lines" = the English header row and two example
 * lines (an invoice and its credit note); sheet "Columns" = each column's
 * Arabic name, whether it is required, and what it holds. Arabic headers are
 * accepted in the file as well.
 */
export function templateSheets() {
  return [
    {
      name: 'Invoice lines',
      data: [
        ERP_FIELDS.map((f) => f.label),
        ['93001234', '2026-10-05', '2026-10-01', 'C10045', 'Al Lugmani Trading Co.', 'G100', 'PVC-110-6', 'PVC Pipes', 120, 'PC', 15840.5, 'S07 Hussein', 'Invoice', 'No', 'Riyadh'],
        ['93001290', '2026-10-20', '', 'C10045', 'Al Lugmani Trading Co.', 'G100', 'PVC-110-6', 'PVC Pipes', 10, 'PC', 1320, 'S07 Hussein', 'Credit note', 'No', 'Riyadh'],
      ],
    },
    {
      name: 'Columns',
      data: [
        ['Column (English header)', 'Arabic header', 'Required', 'Notes'],
        ...ERP_FIELDS.map((f) => [f.label, f.ar, f.required ? 'Required' : 'Recommended', FIELD_NOTES[f.key] || '']),
      ],
    },
  ];
}
const FIELD_NOTES = {
  invoice_date: 'The invoice day. yyyy-mm-dd or dd/mm/yyyy.',
  order_date: 'The sales-order day, when known.',
  customer_group_code: 'The parent / group code when one customer has several ERP codes.',
  quantity: 'Positive. Credit notes are stored negative automatically.',
  net_amount: 'SAR, without VAT. Positive; credit notes are stored negative automatically.',
  salesman: 'The ERP salesman code or name; paired once with a CRM user.',
  doc_type: 'Invoice or Credit note (فاتورة / إشعار دائن).',
  is_internal: 'Yes for internal or related-party sales (excluded from every total), else No.',
};
export const requiredLabel = (key) => ERP_FIELDS.find((f) => f.key === key)?.label || key;
