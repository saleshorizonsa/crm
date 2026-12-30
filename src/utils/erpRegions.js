/**
 * Sales regions on the Forecast page (30 Dec 2026), from the region column of the ERP file.
 * A company gets the region view only when every region in its ERP lines is listed here:
 * JASCO Steels has these four; JASCO PVC has city names that still need a grouping.
 */
const REGIONS = {
  jeddah: ['Jeddah', 'جدة'],
  riyadh: ['Riyadh', 'الرياض'],
  dammam: ['Dammam', 'الدمام'],
  export: ['Export', 'التصدير'],
};
const norm = (raw) => String(raw || '').trim().toLowerCase();

/** { customer key: ERP region } → Map(customer key → 'jeddah' …), or null when the company has no region view. */
export function regionsOf(raw) {
  const m = new Map();
  for (const [key, region] of Object.entries(raw || {})) {
    if (!REGIONS[norm(region)]) return null;
    m.set(key, norm(region));
  }
  return new Set(m.values()).size > 1 ? m : null;
}

export const regionName = (id, L) => {
  const r = REGIONS[id];
  if (!r) return L ? L('No region', 'بلا منطقة') : 'No region';
  return L ? L(r[0], r[1]) : r[0];
};
