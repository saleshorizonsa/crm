/**
 * REFRESH ONLY AFTER 15 MINUTES WITHOUT ACTIVITY, AND NEVER OVER A FORM
 * (27 Dec 2026).
 *
 * Coming back to the browser tab refreshes nothing by itself. When the person
 * returns after IDLE_MS without touching the CRM (tab hidden or just left
 * open), the pages that listen reload their data ONCE, in place. If an entry
 * window is open, or something is typed in a field outside one, the refresh
 * waits until that is saved or closed, however long that takes.
 */
import { discardGuardOpen } from "../hooks/useDiscardGuard";

export const IDLE_MS = 15 * 60 * 1000;
export const IDLE_REFRESH = "crm:idle-refresh";
// A click that ends the idle time may itself open a form: look again after this.
export const SETTLE_MS = 1500;
const RETRY_MS = 3000;

/**
 * The rule on its own, without the browser: `now`, `formOpen`, `fire` and
 * `later` are passed in so it can be tested.
 */
export function createIdleTracker({ now, formOpen, fire, later, idleMs = IDLE_MS }) {
  let last = now();
  let pending = false;
  const attempt = () => {
    if (!pending) return;
    if (formOpen()) { later(attempt, RETRY_MS); return; }
    pending = false;
    fire();
  };
  return {
    activity() {
      const t = now();
      const idle = t - last;
      last = t;
      if (idle < idleMs || pending) return;
      pending = true;
      later(attempt, SETTLE_MS);
    },
    isPending: () => pending,
  };
}

const TEXT_TYPES = ["", "text", "number", "email", "tel", "url"];
/** A field someone types data into, as opposed to a search box, filter or tick box. */
export function isEntryField(el) {
  if (!el || !el.tagName) return false;
  const tag = el.tagName.toLowerCase();
  if (tag !== "textarea" && !(tag === "input" && TEXT_TYPES.includes(String(el.type || "").toLowerCase()))) return false;
  return !/search|بحث|ابحث/i.test(`${el.placeholder || ""} ${el.getAttribute?.("aria-label") || ""}`);
}

const typed = new Set();
/** true while an entry window is open or typed text is still sitting in a field. */
export function entryInProgress() {
  if (discardGuardOpen()) return true;
  typed.forEach((el) => { if (!el.isConnected || !String(el.value || "").trim()) typed.delete(el); });
  return typed.size > 0;
}

let started = false;
/** Starts the one tracker for the whole app. Safe to call more than once. */
export function startIdleRefresh() {
  if (started || typeof window === "undefined") return;
  started = true;
  const tracker = createIdleTracker({
    now: () => Date.now(),
    formOpen: entryInProgress,
    fire: () => window.dispatchEvent(new Event(IDLE_REFRESH)),
    later: (fn, ms) => window.setTimeout(fn, ms),
  });
  const active = () => { if (document.visibilityState !== "hidden") tracker.activity(); };
  ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"].forEach((e) =>
    window.addEventListener(e, active, { passive: true, capture: true }));
  window.addEventListener("focus", active);
  document.addEventListener("visibilitychange", active);
  document.addEventListener("input", (e) => { if (isEntryField(e.target)) typed.add(e.target); }, true);
}
