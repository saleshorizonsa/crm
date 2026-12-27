/** Keeps the object already in state when the newly read one says the same, so nothing re-runs for no change. */
export function keepIfSame(prev, next) {
  if (!prev || !next) return next;
  try { return JSON.stringify(prev) === JSON.stringify(next) ? prev : next; } catch (e) { return next; }
}

/** Must this person's profile be read? Not when it is already loaded or on its way. */
export function needsProfile(userId, loadedFor, loadingFor) {
  return !!userId && loadedFor !== userId && loadingFor !== userId;
}
