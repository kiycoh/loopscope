import type { VcsChange, VcsDiffFile } from 'claude-code'

import type { FileRow } from '../types'

export type { FileRow }

/** One file git lists as changed, as one read found it. */
export type ChangedFile = Pick<FileRow, 'path' | 'letter' | 'added' | 'removed'> & { renamedFrom?: string }

// Of the files git no longer lists (committed, or put back), the latest this many are kept.
export const MAX_FILES_NO_LONGER_LISTED = 200

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g
/** Text safe to draw: the engine refuses a whole pane for one control character, and a file's name may hold any. */
export const printable = (text: string) => text.replace(CONTROL_CHARACTERS, '?')

const LETTER_OF = { modified: 'M', added: 'A', untracked: 'A', deleted: 'D', conflict: 'U' } as const

/**
 * A diff's files, each with its letter. The diff knows a rename and an untracked file; the rest (deleted, added to
 * the index, in conflict) is the status's to say, and without it such a file reads as modified.
 */
export function changedFilesOf(files: readonly VcsDiffFile[], changes: readonly VcsChange[] = []): ChangedFile[] {
  const stateOf = new Map(changes.map(change => [change.path, change.state]))
  return files.map(f => ({
    path: printable(f.path), added: f.added, removed: f.removed,
    ...(f.renamedFrom === null ? {} : { renamedFrom: printable(f.renamedFrom) }),
    letter: f.renamedFrom !== null ? 'R' : f.isUntracked ? 'A' : LETTER_OF[stateOf.get(f.path) ?? 'modified'],
  }))
}

const signatureOf = (f: Pick<FileRow, 'letter' | 'added' | 'removed'>) => `${f.letter}${f.added}:${f.removed}`

/** What a read looked like, by path: the snapshot later reads are held against. */
export const signaturesOf = (read: readonly ChangedFile[]): Record<string, string> =>
  Object.fromEntries(read.map(f => [f.path, signatureOf(f)]))

/**
 * The list after a read. A file enters once it differs from the snapshot, and stays: one git no longer lists
 * (committed, or put back) keeps its last figures. The file whose figures moved last comes first.
 */
export function trackFiles(rows: readonly FileRow[], baseline: Readonly<Record<string, string>>, read: readonly ChangedFile[], now: number): FileRow[] {
  const found = new Map(read.map(f => [f.path, f]))
  // A file renamed after it was listed goes on under its new name alone.
  const renamedAway = new Set(read.flatMap(f => f.renamedFrom ?? []))
  const kept = rows.filter(row => !renamedAway.has(row.path)).map((row): FileRow => {
    const f = found.get(row.path)
    if (f === undefined) return { ...row, isInDiff: false }
    return {
      path: row.path, letter: f.letter, added: f.added, removed: f.removed, isInDiff: true,
      changedAt: signatureOf(f) === signatureOf(row) ? row.changedAt : now,
    }
  })
  const listed = new Set(kept.map(row => row.path))
  const entered = read
    .filter(f => !listed.has(f.path) && baseline[f.path] !== signatureOf(f))
    .map((f): FileRow => ({ path: f.path, letter: f.letter, added: f.added, removed: f.removed, changedAt: now, isInDiff: true }))
  const sorted = [...entered, ...kept].sort((x, y) => y.changedAt - x.changedAt)
  // A row git still lists is never cut (the engine gives no list past 500 files): cut, it would enter again at the
  // next read as if it had just changed.
  const dropped = new Set(sorted.filter(row => !row.isInDiff).slice(MAX_FILES_NO_LONGER_LISTED))
  return dropped.size === 0 ? sorted : sorted.filter(row => !dropped.has(row))
}
