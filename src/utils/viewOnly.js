/**
 * View-only users (28 Dec 2026): users.role 'director' + users.is_read_only.
 * They see what a director sees in the companies the admin ticked, and change
 * nothing.
 *
 * THE DATABASE IS THE LOCK (migrations/view_only_users.sql refuses every write).
 * What is here is manners: the buttons are hidden, a write that still gets
 * triggered is stopped before it is sent, and one line says why.
 *
 * Hiding: put `data-edit` on a button or block that only changes data; the rule
 * in styles/index.css hides it while <html data-view-only> is set.
 */
export const VIEW_ONLY_EVENT = "crm:view-only-refused";
export const VIEW_ONLY_MESSAGE = "Your account is view only. Nothing was changed.";

let on = false;

export const isViewOnlyUser = (profile) => profile?.is_read_only === true;
export const viewOnlyActive = () => on;

export function setViewOnly(profile) {
  on = isViewOnlyUser(profile);
  if (typeof document !== "undefined") document.documentElement.toggleAttribute("data-view-only", on);
}

// The person's own things: marking a notification read, display settings.
const OWN = { notifications: ["PATCH"], user_settings: ["POST", "PATCH"] };
// Saved by the app itself while a page opens: dropped without a message.
const QUIET = new Set(["company_win_rates"]);

/** null = let it through; otherwise { quiet } for a write that must not be sent. */
export function viewOnlyRefusal(url, method, active = on) {
  if (!active) return null;
  const m = String(method || "GET").toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return null;
  const u = String(url);
  if (u.includes("/storage/v1/object/")) return /\/object\/(sign|list)\//.test(u) ? null : { quiet: false };
  const table = u.match(/\/rest\/v1\/([^/?#]+)/)?.[1];
  // Functions (rpc/...) mostly read; the database refuses the ones that write.
  if (!table || table === "rpc" || OWN[table]?.includes(m)) return null;
  return { quiet: QUIET.has(table) };
}

export function announceViewOnly() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(VIEW_ONLY_EVENT));
}

export function viewOnlyResponse() {
  return new Response(
    JSON.stringify({ code: "42501", message: VIEW_ONLY_MESSAGE, error: "view_only", statusCode: "403", details: null, hint: null }),
    { status: 403, headers: { "Content-Type": "application/json" } },
  );
}

// A page often asks for the same list several times while it opens (the
// Dashboard asks for every deal eleven times). A view-only user cannot change
// anything, so the same question within a few seconds has the same answer and
// is sent once. Never used for anyone else: their own save could sit between.
const REUSE_MS = 5000;
const reads = new Map();
export function viewOnlyShared(url, init, send) {
  if (!on || init?.signal || String(init?.method || "GET").toUpperCase() !== "GET" || !String(url).includes("/rest/v1/")) return send();
  const key = JSON.stringify([String(url), [...new Headers(init?.headers || {})]]);
  if (!reads.has(key)) {
    const p = send();
    reads.set(key, p);
    const drop = () => { if (reads.get(key) === p) reads.delete(key); };
    p.then((r) => (r.ok ? setTimeout(drop, REUSE_MS) : drop()), drop);
  }
  return reads.get(key).then((r) => r.clone());
}

/**
 * Ids of the view-only users the caller can see, so nobody's plan or alert is
 * handed to one. An error (the column is not in the database yet) means none.
 */
export async function viewOnlyUserIds(client, companyId = null) {
  try {
    let q = client.from("users").select("id").eq("is_read_only", true);
    if (companyId) q = q.eq("company_id", companyId);
    const { data, error } = await q;
    return new Set(error ? [] : (data || []).map((u) => u.id));
  } catch {
    return new Set();
  }
}
