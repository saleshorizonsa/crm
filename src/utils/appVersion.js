/**
 * NEW VERSION NOTICE (24 Dec 2026). Menu clicks no longer reload the app, so a tab
 * opened before an update keeps running the old code. Each build gives the main
 * script a new hashed name (assets/index-XXXX.js); comparing the one this tab runs
 * with the one the server's index.html names tells us a new version is out.
 */

/** The main script's path named in an index.html text, or null (dev server, odd page). */
export function mainScriptOf(html) {
  const m = String(html || "").match(/\/assets\/index-[\w-]+\.js/);
  return m ? m[0] : null;
}

/** The main script this tab is running, or null when not a built app (dev). */
export function runningScript(doc = typeof document !== "undefined" ? document : null) {
  if (!doc) return null;
  const s = [...doc.querySelectorAll("script[src]")].map((x) => x.getAttribute("src")).find((src) => /\/assets\/index-[\w-]+\.js/.test(src || ""));
  return s ? mainScriptOf(s) : null;
}

/** true when the server names a different main script than the one running. */
export function isNewVersion(running, latest) {
  return !!(running && latest && running !== latest);
}

/** Read the server's index.html (never from cache) and return its main script, or null. */
export async function latestScript() {
  try {
    const r = await fetch(`/index.html?v=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) return null;
    return mainScriptOf(await r.text());
  } catch (e) {
    return null;
  }
}
