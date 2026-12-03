// Session 52b — entry windows must not lose typed data.
//
// One shared guard for every window that creates or edits data:
//   - the window does NOT close on a backdrop click (each window simply has no
//     backdrop onClick — this hook does not add one);
//   - X, Cancel and Escape go through `requestClose`: with something typed or
//     changed it asks "Discard unsaved changes?" (Keep editing / Discard),
//     with nothing changed it closes straight away.
//
// How "changed" is decided: the window's values are compared with a snapshot
// taken at the user's FIRST interaction inside the window (a key press, a
// pointer press or a file dragged in) — not at mount. Edit windows fill their
// fields from an effect after they open, so a snapshot taken at mount would
// call every edit window "changed". By the time a person touches the window
// the loaded values are on screen, so the first interaction is the honest
// starting point. Typing something and deleting it again therefore counts as
// "nothing changed".
//
// Usage:
//   const guard = useDiscardGuard({ open: isOpen, values: form, onClose });
//   <div {...guard.armProps}> … <button onClick={guard.requestClose}>X</button> … </div>
//   {guard.dialog}
// Save paths keep calling the real onClose — only abandoning goes through
// requestClose. A save that leaves the window open calls guard.markSaved().
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLanguage } from "../i18n";

const FALLBACK = {
  title: "Discard unsaved changes?",
  body: "What you typed or changed in this window has not been saved.",
  keep: "Keep editing",
  discard: "Discard",
};

// Open guards, oldest first. Escape only ever acts on the newest (topmost)
// window, so a confirm inside a deal window does not also close the deal.
const openGuards = [];

// For read-only sheets with their own Escape (DrillSheet): while an entry
// window is open on top of them, Escape belongs to that window.
export const discardGuardOpen = () => openGuards.length > 0;

// Files and Dates do not survive JSON.stringify in a comparable way; functions
// are dropped. A value that cannot be serialised (a cycle) is treated as
// changed, which can only ask too often, never lose data.
const replacer = (_k, v) => {
  if (typeof File !== "undefined" && v instanceof File) return { file: v.name, size: v.size, modified: v.lastModified };
  if (typeof v === "function") return undefined;
  if (typeof v === "bigint") return String(v);
  return v;
};
export const snapshotOf = (v) => {
  try { return JSON.stringify(v === undefined ? null : v, replacer); } catch (e) { return `unserialisable:${Math.random()}`; }
};

function useWords() {
  // The guard must never crash a window rendered outside the provider (a test
  // or an isolated mount) — fall back to English there.
  try {
    const { t, language } = useLanguage();
    const pick = (k) => t(`unsaved.${k}`) || FALLBACK[k];
    return { words: { title: pick("title"), body: pick("body"), keep: pick("keep"), discard: pick("discard") }, rtl: language === "ar" };
  } catch (e) {
    return { words: FALLBACK, rtl: false };
  }
}

export function DiscardConfirm({ onKeep, onDiscard }) {
  const { words, rtl } = useWords();
  const keepRef = useRef(null);
  useEffect(() => { keepRef.current?.focus(); }, []);
  if (typeof document === "undefined") return null;
  // Every event stops here: the confirm is rendered from inside the window's
  // React tree, and a click on "Discard" must not bubble into the window's own
  // handlers (or into anything behind it).
  const stop = (e) => e.stopPropagation();
  return createPortal(
    <div
      className="fixed inset-0 z-[1100] flex items-center justify-center p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="discard-confirm-title"
      data-testid="discard-confirm"
      dir={rtl ? "rtl" : "ltr"}
      onClick={stop}
      onPointerDown={stop}
      onMouseDown={stop}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); onKeep(); } }}
    >
      {/* Clicking outside the question keeps editing — the safe answer. */}
      <div className="absolute inset-0 bg-black/40" onClick={onKeep} data-testid="discard-confirm-backdrop" />
      <div className="relative bg-white rounded-xl shadow-2xl w-full max-w-sm p-5 space-y-3 border border-gray-200">
        <h3 id="discard-confirm-title" className="text-base font-semibold text-gray-900">{words.title}</h3>
        <p className="text-sm text-gray-600">{words.body}</p>
        <div className="flex justify-end gap-2 pt-1">
          <button
            ref={keepRef}
            type="button"
            onClick={onKeep}
            data-testid="discard-keep"
            className="px-3 py-1.5 text-sm rounded-md border border-gray-300 text-gray-700 hover:bg-gray-50"
          >
            {words.keep}
          </button>
          <button
            type="button"
            onClick={onDiscard}
            data-testid="discard-confirm-discard"
            className="px-3 py-1.5 text-sm rounded-md bg-red-600 text-white hover:bg-red-700"
          >
            {words.discard}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * @param {object}   o
 * @param {boolean}  [o.open=true]   the window is showing (resets the snapshot when it closes)
 * @param {*}        o.values        everything the person can type or change in the window
 * @param {Function} o.onClose       the window's real close
 * @param {boolean}  [o.escape=true] Escape asks / closes (topmost window only)
 * @param {boolean}  [o.disabled]    while true (e.g. saving) X / Cancel / Escape do nothing
 * @param {boolean}  [o.saved]       true once what is on screen has been saved (a result
 *                                   panel): close straight away
 */
export default function useDiscardGuard({ open = true, values, onClose, escape = true, disabled = false, saved = false }) {
  const baseline = useRef(null);
  const latest = useRef({});
  latest.current = { values, onClose, disabled, escape, saved };
  const [asking, setAsking] = useState(false);
  const askingRef = useRef(false);
  askingRef.current = asking;

  useEffect(() => {
    if (!open) { baseline.current = null; setAsking(false); }
  }, [open]);

  const arm = useCallback(() => {
    if (baseline.current === null) baseline.current = snapshotOf(latest.current.values);
  }, []);

  const isDirty = useCallback(
    () => !latest.current.saved && baseline.current !== null && snapshotOf(latest.current.values) !== baseline.current,
    [],
  );

  const requestClose = useCallback(() => {
    if (latest.current.disabled) return;
    if (isDirty()) { setAsking(true); return; }
    baseline.current = null;
    latest.current.onClose?.();
  }, [isDirty]);

  const discard = useCallback(() => {
    setAsking(false);
    baseline.current = null;
    latest.current.onClose?.();
  }, []);
  const keep = useCallback(() => setAsking(false), []);
  // After a save that leaves the window open, what is on screen is the new
  // starting point.
  const markSaved = useCallback(() => { baseline.current = snapshotOf(latest.current.values); }, []);

  // Registered once per opening, so the stack order is the order windows
  // opened. `escape: false` (e.g. while an unguarded question sits on top of
  // this window) keeps the place in the stack but ignores the key — and,
  // being on top, also keeps windows underneath from reacting.
  useEffect(() => {
    if (!open) return undefined;
    const me = {};
    openGuards.push(me);
    const onKey = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (openGuards[openGuards.length - 1] !== me) return;
      if (latest.current.escape === false) return;
      e.preventDefault();
      if (askingRef.current) { setAsking(false); return; }
      requestClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      const i = openGuards.indexOf(me);
      if (i >= 0) openGuards.splice(i, 1);
    };
  }, [open, requestClose]);

  return {
    requestClose,
    isDirty,
    markSaved,
    asking,
    // Spread on the element that holds the window's fields.
    armProps: { onKeyDownCapture: arm, onPointerDownCapture: arm, onMouseDownCapture: arm, onDragEnterCapture: arm },
    dialog: open && asking ? <DiscardConfirm onKeep={keep} onDiscard={discard} /> : null,
  };
}
