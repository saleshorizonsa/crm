/**
 * Whether a sales-returns read failed on the current page.
 *
 * fetchReturns (utils/planningCalculations.js) deliberately does not blank a
 * screen when deal_returns cannot be read: it hands back an empty list and the
 * screen shows Achieved before returns. That used to happen silently, so a
 * reader could not tell a gross figure from a net one. Now the failed list is
 * marked (returnsReadFailed) and the failure is announced here, and
 * components/ReturnsReadNotice.jsx tells the reader on whatever page it
 * happened. A LEAF module: nothing it imports can import it back.
 */

let failure = null;
const listeners = new Set();

/** Mark a result list as coming from a failed read (not enumerable, so it never shows up in a spread or a JSON dump). */
export function markReturnsFailed(rows, error) {
  Object.defineProperty(rows, 'failed', { value: true, enumerable: false });
  Object.defineProperty(rows, 'error', { value: error || null, enumerable: false });
  return rows;
}

/** True when this list came back from a failed returns read. */
export function returnsReadFailed(rows) {
  return !!(rows && rows.failed === true);
}

export function noteReturnsReadFailed(error) {
  failure = { message: error?.message || String(error || 'unknown error'), at: Date.now() };
  listeners.forEach((fn) => fn(failure));
}

export function clearReturnsReadFailure() {
  if (!failure) return;
  failure = null;
  listeners.forEach((fn) => fn(null));
}

export function getReturnsReadFailure() {
  return failure;
}

export function subscribeReturnsReadFailure(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
