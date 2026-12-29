/**
 * WRONG-COMPANY CHECK for the ERP upload (29 Dec 2026). A file goes to the
 * company selected in the header, so a Steels file could land in PVC. The
 * file's customer codes say whose it is: JASCO PVC and JASCO Steels share none,
 * and a real month always shared at least 57% with the months before it.
 *
 *   ok       the company knows these customers
 *   wrong    another company knows them better: the import is stopped
 *   confirm  cannot be told (few known customers, first upload, a mix, or the
 *            check could not run): the user ticks that the company is right
 */
export const SAMPLE_SIZE = 150;
export const KNOWN_SHARE = 0.4;
export const MIX_SHARE = 0.05;

/** The file's customer codes, at most SAMPLE_SIZE, spread evenly over the sorted list. */
export function sampleCodes(lines, size = SAMPLE_SIZE) {
  const codes = [...new Set((lines || []).map((l) => String(l.customer_code ?? '').trim()).filter(Boolean))].sort();
  if (codes.length <= size) return codes;
  return Array.from({ length: size }, (_, i) => codes[Math.floor((i * codes.length) / size)]);
}

/**
 * companies: [{ id, name, hasData, known }] where known = how many of the
 * `checked` codes that company already has. Includes the selected company.
 */
export function companyVerdict({ companyId, checked, companies }) {
  const share = (c) => (checked ? (c?.known || 0) / checked : 0);
  const own = (companies || []).find((c) => c.id === companyId);
  const other = (companies || []).filter((c) => c.id !== companyId).sort((a, b) => share(b) - share(a))[0] || null;
  const base = { known: own?.known || 0, checked, other: share(other) > 0 ? { name: other.name, known: other.known } : null };
  if (!checked) return { ...base, level: 'confirm', reason: 'unchecked' };
  if (share(other) > share(own)) return { ...base, level: 'wrong', reason: 'other' };
  if (share(other) >= MIX_SHARE) return { ...base, level: 'confirm', reason: 'mixed' };
  if (!own?.hasData) return { ...base, level: 'confirm', reason: 'first' };
  if (share(own) < KNOWN_SHARE) return { ...base, level: 'confirm', reason: 'unknown' };
  return { ...base, level: 'ok', reason: 'known' };
}
