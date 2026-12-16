import type { RateLimitState } from '../types'

const WINDOW_MS: Record<string, number | undefined> = { five_hour: 5 * 3_600_000, seven_day: 7 * 86_400_000 }
// Before this much of a window is gone, its average says nothing yet.
const MEASURING_MS: Record<string, number | undefined> = { five_hour: 15 * 60_000, seven_day: 86_400_000 }

/** How much of a 5-hour or 7-day window has gone by; undefined for another kind, with no reset known or past it. */
function goneMsOf(limit: RateLimitState, now: number): { goneMs: number; lengthMs: number } | undefined {
  const lengthMs = WINDOW_MS[limit.kind]
  // Its start is taken as its reset less its length.
  return lengthMs === undefined || limit.resetsAt === undefined || limit.resetsAt <= now ? undefined
    : { goneMs: lengthMs - (limit.resetsAt - now), lengthMs }
}

/**
 * Until a 5-hour or 7-day window is full at its average so far, only where that comes before its reset.
 */
export function fullInMs(limit: RateLimitState, now: number): number | undefined {
  const gone = goneMsOf(limit, now)
  if (gone === undefined || limit.percentUsed >= 100) return undefined
  const { goneMs, lengthMs } = gone
  const usedShare = limit.percentUsed / 100
  if (goneMs < MEASURING_MS[limit.kind]! || usedShare <= goneMs / lengthMs) return undefined
  return ((1 - usedShare) * goneMs) / usedShare
}

/**
 * A window's bar of `width` cells: how many are filled and, until it is full, the cell of the time gone by, where its
 * use would be if it were even. The fill passes that mark exactly when the use is ahead: rounding may not hide it.
 */
export function limitBarCells(limit: RateLimitState, now: number, width: number): { filled: number; mark?: number } {
  const usedShare = limit.percentUsed / 100
  const filled = Math.round(Math.min(1, usedShare) * width)
  const gone = goneMsOf(limit, now)
  if (gone === undefined || usedShare >= 1) return { filled }
  const goneShare = gone.goneMs / gone.lengthMs
  const mark = Math.max(0, Math.min(Math.floor(goneShare * width), width - 2))
  return { filled: usedShare > goneShare ? Math.max(filled, mark + 2) : Math.min(filled, mark), mark }
}

/** A window's use in whole percent, wherever it is drawn: one not yet full never reads 100. */
export const wholePercent = (percentUsed: number) => (percentUsed < 100 ? Math.min(99, Math.round(percentUsed)) : Math.round(percentUsed))
