import { normHeader, parseDate, parseNumber } from './erpImport';

/**
 * PRICE LIST UPLOAD (session 51) — reading an Excel sheet of list prices:
 * material code, unit, unit price, valid from. Pure; the screen is
 * pages/settings/components/erp/ErpPriceList.jsx.
 */
export const PRICE_FIELDS = [
  { key: 'material_code', label: 'Material code', required: true,
    aliases: ['material code', 'material', 'material no', 'item code', 'item', 'item no', 'sku', 'product code', 'code', 'رمز الماده', 'كود الماده', 'كود الصنف', 'رقم الصنف', 'الصنف'] },
  { key: 'unit', label: 'Unit', required: false,
    aliases: ['unit', 'uom', 'unit of measure', 'الوحده', 'وحده القياس'] },
  { key: 'unit_price', label: 'Unit price', required: true,
    aliases: ['unit price', 'price', 'list price', 'price per unit', 'سعر الوحده', 'السعر'] },
  { key: 'valid_from', label: 'Valid from', required: true,
    aliases: ['valid from', 'effective date', 'effective from', 'start date', 'from', 'date', 'ساري من', 'تاريخ السريان', 'من تاريخ'] },
];

/** { field: column index } from the header row; exact alias first, then a contained alias. */
export function detectPriceColumns(header) {
  const h = (header || []).map(normHeader);
  const used = new Set();
  const out = {};
  PRICE_FIELDS.forEach((f) => {
    const al = f.aliases.map(normHeader);
    let i = h.findIndex((x, j) => !used.has(j) && al.includes(x));
    if (i < 0) {
      const longest = [...al].sort((a, b) => b.length - a.length);
      i = h.findIndex((x, j) => !used.has(j) && x && longest.some((a) => a.length > 2 && x.includes(a)));
    }
    if (i >= 0) { out[f.key] = i; used.add(i); }
  });
  return out;
}

/**
 * Rows of cells (header first) → { items, errors, missing }.
 * items: { material_code, unit, unit_price, valid_from } — one per good row,
 * the last row winning when the file repeats material + unit + valid from.
 */
export function parsePriceRows(rows) {
  const [header = [], ...body] = rows || [];
  const cols = detectPriceColumns(header);
  const missing = PRICE_FIELDS.filter((f) => f.required && cols[f.key] == null).map((f) => f.label);
  if (missing.length) return { items: [], errors: [], missing, duplicatesInFile: 0 };
  const errors = [];
  const byKey = new Map();
  let duplicatesInFile = 0;
  body.forEach((r, n) => {
    const line = n + 2;
    const cell = (k) => (cols[k] == null ? '' : r[cols[k]]);
    const mat = String(cell('material_code') ?? '').trim();
    const unit = String(cell('unit') ?? '').trim();
    const price = parseNumber(cell('unit_price'));
    const from = parseDate(cell('valid_from'));
    if (!mat && (cell('unit_price') === '' || cell('unit_price') == null)) return; // blank row
    const why = [];
    if (!mat) why.push('no material code');
    if (price == null) why.push('price is not a number');
    else if (price < 0) why.push('price is negative');
    if (!from) why.push('valid from is not a date');
    if (why.length) { errors.push({ line, reason: why.join('; ') }); return; }
    const key = `${mat}\u0001${unit}\u0001${from}`;
    if (byKey.has(key)) duplicatesInFile += 1;
    byKey.set(key, { material_code: mat, unit: unit || null, unit_price: price, valid_from: from });
  });
  return { items: [...byKey.values()], errors, missing: [], duplicatesInFile };
}

export const priceKey = (p) => `${String(p.material_code).trim()}\u0001${p.unit ? String(p.unit).trim() : ''}\u0001${String(p.valid_from).slice(0, 10)}`;

export const PRICE_TEMPLATE = [
  ['Material code', 'Unit', 'Unit price', 'Valid from'],
  ['PVC-110-6', 'PC', 132.5, '2027-01-01'],
];
