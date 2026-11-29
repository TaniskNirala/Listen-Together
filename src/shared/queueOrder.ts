/**
 * Pure bounds-checked queue reordering helper.
 * Returns a new array with the item at `fromIndex` moved to `toIndex`,
 * or null if indices are out of bounds or identical.
 */
export function reorderArrayItem<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] | null {
  const len = items.length;
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    fromIndex >= len ||
    toIndex < 0 ||
    toIndex >= len ||
    fromIndex === toIndex
  ) {
    return null;
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Converts a 1-based user-facing queue position (e.g. #1..#N) into a clamped 0-based index.
 */
export function parseOneBasedQueuePosition(position: number, queueLength: number): number | null {
  if (!Number.isInteger(position) || queueLength <= 0) return null;
  if (position < 1 || position > queueLength) return null;
  return position - 1;
}

/**
 * Pure helper to remove a single history entry by id.
 */
export function removeHistoryById<T extends { id: number }>(
  history: readonly T[],
  historyId: number
): { nextHistory: T[]; removed: boolean } {
  const nextHistory = history.filter((item) => item.id !== historyId);
  return {
    nextHistory,
    removed: nextHistory.length !== history.length,
  };
}
