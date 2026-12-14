import type { PeerRow } from '../types'

export type { PeerRow }

export const PEER_PREFIX = 'session:'
export const PEER_STALE_MS = 30_000

export const isActive = (row: PeerRow, now: number) => now - row.beatAt <= PEER_STALE_MS

/**
 * The rows to remove: every one when no session but this is active (the store is cleared by the last to end, or the
 * first to start); otherwise the stale ones, and this session's own when it ends.
 */
export function keysToDelete(rows: Record<string, PeerRow>, ownKey: string, now: number, isEnding: boolean): string[] {
  const keys = Object.keys(rows)
  const hasOther = keys.some(key => key !== ownKey && isActive(rows[key]!, now))
  if (!hasOther) return keys
  return keys.filter(key => (key === ownKey ? isEnding : !isActive(rows[key]!, now)))
}

const URGENCY = (state: string) => (state === 'WAITING ON YOU' ? 0 : state.startsWith('STUCK') ? 1 : state === 'IDLE' ? 3 : 2)

/** Waiting on you first, then stuck, then at work, then idle; within each, the longest in its state first. */
export const byUrgency = (rows: readonly PeerRow[]): PeerRow[] =>
  [...rows].sort((x, y) => URGENCY(x.state) - URGENCY(y.state) || x.since - y.since)

/** A state without its count: `CALLING ×2` is still the state `CALLING` began. */
export const stateKind = (label: string) => label.replace(/ ×\d+$/, '')

/** The last part of the session's folder, on any platform. */
export const projectOf = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd

export const isRow = (value: unknown): value is PeerRow =>
  typeof value === 'object' && value !== null && typeof (value as PeerRow).beatAt === 'number'
  && typeof (value as PeerRow).state === 'string' && typeof (value as PeerRow).since === 'number'
