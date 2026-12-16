import type { RateLimitState } from '../types'

/** Where a limit window stands, the first that holds: its reset gone by, used up, no reset known, too young to tell, on its way to fill before its reset, or not. */
export type WindowState = 'past' | 'reached' | 'unknown' | 'measuring' | 'fills' | 'resets first'

export type LimitWindow = {
  kind: 'five_hour' | 'seven_day'
  state: WindowState
  /** Its use, from 0 to 1. */
  usedShare: number
  /** The share of its time gone by; absent with no reset known. */
  goneShare?: number
  /** Until it is full at its average so far; only while it fills. */
  fullInMs?: number
  /** Until it resets; absent with no reset known. */
  resetsInMs?: number
}

export const WINDOW_MS = { five_hour: 5 * 3_600_000, seven_day: 7 * 86_400_000 } as const
// Before this much of a window is gone, its average says nothing yet.
export const MEASURING_MS = { five_hour: 15 * 60_000, seven_day: 86_400_000 } as const

/** A 5-hour or 7-day window at `now`; undefined for any other kind. Its start is taken as its reset less its length. */
export function limitWindow(limit: RateLimitState, now: number): LimitWindow | undefined {
  const kind = limit.kind === 'five_hour' || limit.kind === 'seven_day' ? limit.kind : undefined
  if (kind === undefined) return undefined
  const usedShare = limit.percentUsed / 100
  if (limit.resetsAt === undefined) return { kind, state: usedShare >= 1 ? 'reached' : 'unknown', usedShare }
  const resetsInMs = limit.resetsAt - now
  const goneMs = WINDOW_MS[kind] - resetsInMs
  const goneShare = goneMs / WINDOW_MS[kind]
  const known: Omit<LimitWindow, 'state'> = { kind, usedShare, goneShare, resetsInMs }
  if (resetsInMs <= 0) return { ...known, state: 'past' }
  if (usedShare >= 1) return { ...known, state: 'reached' }
  if (goneMs < MEASURING_MS[kind]) return { ...known, state: 'measuring' }
  if (usedShare > goneShare) return { ...known, state: 'fills', fullInMs: ((1 - usedShare) * goneMs) / usedShare }
  return { ...known, state: 'resets first' }
}

/** A window's use in whole percent, wherever it is drawn: one not yet full never reads 100. */
export const wholePercent = (percentUsed: number) => (percentUsed < 100 ? Math.min(99, Math.round(percentUsed)) : Math.round(percentUsed))

/**
 * A window's bar of `width` cells: how many are filled and, while it fills or resets first, the cell of the time gone
 * by. That mark is never the last cell, and the fill passes it exactly when the window fills: rounding may not draw
 * one thing while the words say another.
 */
export function limitBarCells(w: Pick<LimitWindow, 'state' | 'usedShare' | 'goneShare'>, width: number): { filled: number; mark?: number } {
  const filled = Math.round(Math.min(1, Math.max(0, w.usedShare)) * width)
  if ((w.state !== 'fills' && w.state !== 'resets first') || w.goneShare === undefined) return { filled }
  const mark = Math.max(0, Math.min(Math.floor(w.goneShare * width), width - 2))
  return { filled: w.state === 'fills' ? Math.max(filled, mark + 2) : Math.min(filled, mark), mark }
}
