import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env?.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env?.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    "Missing Supabase environment variables. Please check your .env file for VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY"
  );
}

// Pages that read the database with no one signed in. Everywhere else a data
// request without a session is leftover work from a page the user just signed
// out of (the Planning team board, for one, reads each person in turn for
// several seconds): the database refuses it, and every refusal used to land in
// the console as "permission denied". Such a request is dropped before it is
// sent and never settles, so the leftover work simply stops. Auth calls
// (sign-in, password reset) are not data requests and are never touched.
const SIGNED_OUT_DATA_PAGES = ["/accept-invitation"];

/** True for a data request (/rest/v1) sent with no session, off the pages above. */
export function isSignedOutDataRequest(url, headers, path, anonKey = supabaseAnonKey) {
  if (!String(url).includes("/rest/v1/")) return false;
  if (SIGNED_OUT_DATA_PAGES.some((p) => String(path || "").startsWith(p))) return false;
  const auth = new Headers(headers || {}).get("Authorization") || "";
  return auth === `Bearer ${anonKey}`;
}

const guardedFetch = (input, init = {}) => {
  const url = typeof input === "string" ? input : input?.url;
  const headers = init.headers || (typeof input === "object" ? input?.headers : undefined);
  if (isSignedOutDataRequest(url, headers, window.location.pathname)) {
    return new Promise(() => {});
  }
  return fetch(input, init);
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
    storage: localStorage,
  },
  global: { fetch: guardedFetch },
});

// Users are created server-side by api/admin-create-user.js (no public
// sign-up from the browser), so there is no second auth client here.
