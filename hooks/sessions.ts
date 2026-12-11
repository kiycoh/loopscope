import type { EngineInterface } from 'claude-code'

/** One running session's row in the plugin's store, shared by every session on this machine. */
export type PeerRow = {
  sessionId: string
  /** The last part of the folder the session runs in. */
  project: string
  /** The running or last turn's title. */
  title: string
  /** What its own state line says, and in which color. */
  state: string
  color: string
  /** What it waits on, in the engine's words, while it waits on the person. */
  waitingFor?: string
  /** When its state last changed. */
  since: number
  /** Its last write: a row not written for PEER_STALE_MS belongs to a session that is gone. */
  beatAt: number
}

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

const URGENCY = (state: string) => (state === 'WAITING ON YOU' ? 0 : state.startsWith('STUCK') ? 1 : 2)

/** Waiting on you first, then stuck, then the rest; within each, the longest in its state first. */
export const byUrgency = (rows: readonly PeerRow[]): PeerRow[] =>
  [...rows].sort((x, y) => URGENCY(x.state) - URGENCY(y.state) || x.since - y.since)

/** Every session row in the store, by key. A plain read: a versioned one may write. */
export async function readRows($: EngineInterface): Promise<Record<string, PeerRow>> {
  const keys = (await $.store.keys()).filter(key => key.startsWith(PEER_PREFIX))
  const values = await Promise.all(keys.map(key => $.store.get(key)))
  return Object.fromEntries(keys.flatMap((key, i) => (values[i] === undefined ? [] : [[key, values[i] as PeerRow]])))
}

export async function deleteKeys($: EngineInterface, keys: readonly string[]): Promise<void> {
  for (const key of keys) if (key.startsWith(PEER_PREFIX)) await $.store.delete(key)
}
