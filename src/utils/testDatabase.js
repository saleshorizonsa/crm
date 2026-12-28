// The live CRM's Supabase project ("crm-sandbox" in the Supabase dashboard, despite its name).
// Previews may use another project through Vercel's Preview environment variables.
export const LIVE_PROJECT = "sywtvrfoexnvwpuiveag";
/** True when `url` is a Supabase address other than the live project's. */
export const isTestDatabase = (url) => {
  const u = String(url || "").trim();
  return u !== "" && !u.includes(`//${LIVE_PROJECT}.`);
};
