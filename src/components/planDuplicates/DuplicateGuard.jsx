import React, { useCallback, useRef, useState } from "react";
import {
  findPlannedItems, findPendingOrders, alreadyPlannedMessage, alreadyPendingMessage, monthLabelOf,
} from "utils/planDuplicates";
import useDiscardGuard from "../../hooks/useDiscardGuard";

/**
 * THE DUPLICATE QUESTION (session 52a). Every path that creates a plan item
 * or a pending future order calls this before it inserts:
 *
 *   const guard = useDuplicateGuard();
 *   const g = await guard.askPlanItem({ companyId, ownerId, contactId, customerName, month });
 *   if (g.action === 'cancel') return;          // nothing written
 *   // g.reason is set when the person chose "Add anyway"
 *   ...
 *   return <>{...}{guard.dialog}</>;
 *
 * action: 'none'   no duplicate (or the read failed — never block on that)
 *         'add'    Add anyway; reason is the text they typed (required)
 *         'keep'   only when `keepLabel` was passed: keep the existing item
 *         'cancel' nothing to do
 */
export function useDuplicateGuard() {
  const [ask, setAsk] = useState(null);
  const resolver = useRef(null);

  const open = useCallback((spec) => new Promise((resolve) => {
    resolver.current = resolve;
    setAsk(spec);
  }), []);

  const finish = useCallback((result) => {
    const r = resolver.current;
    resolver.current = null;
    setAsk(null);
    r?.(result);
  }, []);

  const askPlanItem = useCallback(async ({ companyId, ownerId, contactId, customerName, month, keepLabel = null, title = null }) => {
    const { items, error } = await findPlannedItems({ companyId, ownerId, contactId, customerName, month });
    if (error) { console.warn("duplicate guard: plan items not readable, not asking:", error.message || error); return { action: "none", reason: null, items: [] }; }
    if (!items.length) return { action: "none", reason: null, items: [] };
    const res = await open({
      kind: "plan",
      title: title || `${customerName || "This customer"} · ${monthLabelOf(month)}`,
      message: alreadyPlannedMessage(items),
      keepLabel,
    });
    return { ...res, items };
  }, [open]);

  const askPendingOrder = useCallback(async ({ companyId, ownerId, contactId, customerName, month }) => {
    const { orders, error } = await findPendingOrders({ companyId, ownerId, contactId, customerName, month });
    if (error) { console.warn("duplicate guard: future orders not readable, not asking:", error.message || error); return { action: "none", reason: null, orders: [] }; }
    if (!orders.length) return { action: "none", reason: null, orders: [] };
    const res = await open({
      kind: "order",
      title: `${customerName || "This customer"} · ${monthLabelOf(month)}`,
      message: alreadyPendingMessage(orders, month),
      keepLabel: null,
    });
    return { ...res, orders };
  }, [open]);

  const dialog = ask ? <DuplicateDialog spec={ask} onDone={finish} /> : null;
  return { askPlanItem, askPendingOrder, dialog, asking: !!ask };
}

function DuplicateDialog({ spec, onDone }) {
  const [adding, setAdding] = useState(false);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState("");
  // Session 52b: an outside click no longer answers Cancel; Cancel / Escape ask
  // first once a reason has been typed.
  const guard = useDiscardGuard({ values: reason, onClose: () => onDone({ action: "cancel", reason: null }) });
  const confirmAdd = () => {
    if (!reason.trim()) { setErr("Say why it is added again."); return; }
    onDone({ action: "add", reason: reason.trim() });
  };
  return (
    <>
      <div className="fixed inset-0 z-[900] bg-black/40" data-testid="modal-backdrop" />
      <div className="fixed inset-0 z-[900] flex items-center justify-center p-4 pointer-events-none">
        <div role="dialog" aria-label="Already planned" data-testid="duplicate-dialog" data-kind={spec.kind} {...guard.armProps}
          className="pointer-events-auto bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-amber-200">
          <div className="px-5 py-3 border-b border-amber-100 bg-amber-50">
            <h2 className="text-sm font-semibold text-amber-900">{spec.title}</h2>
          </div>
          <div className="px-5 py-4 space-y-3">
            <p className="text-sm text-gray-800" data-testid="duplicate-message">{spec.message}</p>
            {adding && (
              <div>
                <label htmlFor="duplicate-reason" className="text-xs font-medium text-gray-600 block mb-1">Why add it again? (recorded on the new {spec.kind === "order" ? "order" : "item"})</label>
                <textarea id="duplicate-reason" data-testid="duplicate-reason" rows={2} value={reason} autoFocus
                  onChange={(e) => { setReason(e.target.value); setErr(""); }}
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm" />
                {err && <p className="text-xs text-red-600 mt-1" data-testid="duplicate-reason-error">{err}</p>}
              </div>
            )}
          </div>
          <div className="px-5 py-3 border-t border-gray-100 flex flex-wrap gap-2 justify-end">
            <button type="button" data-testid="duplicate-cancel" onClick={guard.requestClose}
              className="px-3 py-1.5 text-sm rounded-lg border border-gray-200 text-gray-700">Cancel</button>
            {!adding ? (
              <>
                <button type="button" data-testid="duplicate-add-anyway" onClick={() => setAdding(true)}
                  className={`px-3 py-1.5 text-sm rounded-lg ${spec.keepLabel ? "border border-gray-300 text-gray-700" : "bg-amber-500 text-white"}`}>Add anyway</button>
                {spec.keepLabel && (
                  <button type="button" data-testid="duplicate-keep" autoFocus onClick={() => onDone({ action: "keep", reason: null })}
                    className="px-3 py-1.5 text-sm rounded-lg bg-blue-600 text-white font-medium">{spec.keepLabel}</button>
                )}
              </>
            ) : (
              <button type="button" data-testid="duplicate-add-confirm" onClick={confirmAdd}
                className="px-3 py-1.5 text-sm rounded-lg bg-amber-500 text-white font-medium">Add anyway</button>
            )}
          </div>
        </div>
      </div>
      {guard.dialog}
    </>
  );
}
