/**
 * Pure domain helpers for song play milestones (1st, 10th, 25th, 50th, 100th, 250th, 500th, 1000th, ...).
 * Covers every power of 10 (1, 10, 100, 1000, 10000, ...) plus clean 2.5x and 5x decade checkpoints
 * (25, 50, 250, 500, 2500, 5000, ...).
 */

export const CORE_MILESTONE_NUMBERS = [
  1, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000,
] as const;

/**
 * Returns true if `playNumber` is a milestone song number:
 * 1, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, ...
 * Formula for n >= 10: after factoring out powers of 10, check against {1, 2.5, 5}
 * i.e. n === 1 || n === 10^k || n === 2.5 * 10^k (for k >= 1) || n === 5 * 10^k (for k >= 1).
 */
export function isSongMilestone(playNumber: number): boolean {
  if (!Number.isInteger(playNumber) || playNumber < 1) return false;
  if (playNumber === 1) return true;

  let base = 10;
  while (base <= playNumber) {
    if (playNumber === base) return true;
    if (playNumber === (base * 5) / 2) return true; // 25, 250, 2500, ...
    if (playNumber === base * 5) return true; // 50, 500, 5000, ...
    if (base > Number.MAX_SAFE_INTEGER / 10) break;
    base *= 10;
  }
  return false;
}

/**
 * Returns the next upcoming song milestone strictly greater than `currentCount`.
 */
export function getNextSongMilestone(currentCount: number): number {
  const safe = Number.isFinite(currentCount) ? Math.max(0, Math.floor(currentCount)) : 0;
  if (safe < 1) return 1;

  let base = 10;
  while (true) {
    const candidates = [base, (base * 5) / 2, base * 5];
    for (const c of candidates) {
      if (c > safe) return c;
    }
    if (base > Number.MAX_SAFE_INTEGER / 10) return safe + 1000;
    base *= 10;
  }
}

/**
 * Returns the previous milestone <= `currentCount`, or 0 if none reached yet.
 */
export function getPreviousSongMilestone(currentCount: number): number {
  const safe = Number.isFinite(currentCount) ? Math.max(0, Math.floor(currentCount)) : 0;
  if (safe < 1) return 0;

  let prev = 1;
  let base = 10;
  while (base <= safe) {
    for (const c of [base, (base * 5) / 2, base * 5]) {
      if (c <= safe) prev = c;
      else return prev;
    }
    if (base > Number.MAX_SAFE_INTEGER / 10) break;
    base *= 10;
  }
  return prev;
}

/**
 * Computes progress percentage (0..100) from the previous milestone toward the next milestone.
 */
export function computeMilestoneProgress(currentCount: number): {
  currentCount: number;
  previousMilestone: number;
  nextMilestone: number;
  remaining: number;
  progressPct: number;
} {
  const safe = Number.isFinite(currentCount) ? Math.max(0, Math.floor(currentCount)) : 0;
  const previousMilestone = getPreviousSongMilestone(safe);
  const nextMilestone = getNextSongMilestone(safe);
  const span = Math.max(1, nextMilestone - previousMilestone);
  const gained = Math.max(0, safe - previousMilestone);
  const progressPct = Math.max(0, Math.min(100, Math.round((gained / span) * 100)));
  return {
    currentCount: safe,
    previousMilestone,
    nextMilestone,
    remaining: Math.max(0, nextMilestone - safe),
    progressPct,
  };
}

/**
 * Formats an integer play number into an English ordinal string (e.g. 1 -> "1st", 10 -> "10th", 100 -> "100th").
 */
export function formatOrdinal(n: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(n) ? n : 0));
  const mod100 = safe % 100;
  if (mod100 >= 11 && mod100 <= 13) {
    return `${safe.toLocaleString()}th`;
  }
  const mod10 = safe % 10;
  const suffix = mod10 === 1 ? 'st' : mod10 === 2 ? 'nd' : mod10 === 3 ? 'rd' : 'th';
  return `${safe.toLocaleString()}${suffix}`;
}

/**
 * Escapes SQL LIKE / ILIKE wildcards (%, _, \) so user search queries match literally.
 */
export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
