import type { Branch, FileRow } from '../types'

export type { FileRow }

/** One file git lists as changed, as one read found it. */
export type ChangedFile = Pick<FileRow, 'path' | 'letter' | 'added' | 'removed' | 'renamedFrom'>

// Of the files git no longer lists (committed, or put back), the latest this many are kept.
export const MAX_FILES_NO_LONGER_LISTED = 200

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g
const CONTROL_BUT_TAB = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/g
/** Text safe to draw: the engine refuses a whole pane for one control character, and a file's name may hold any. */
export const printable = (text: string) => text.replace(CONTROL_CHARACTERS, '?')

// Past this many changed files a repository is not listed: what fills it is a build's output, not the session's work.
export const MAX_CHANGED_FILES = 500

/** The branch from the header lines `git status --branch` puts before the files; undefined with none. */
export function branchOf(status: string): Branch | undefined {
  let name: string | undefined
  let counts: { ahead: number; behind: number } | undefined
  for (const entry of status.split('\0')) {
    // The header lines come first: past them a name is a file's, whatever it says.
    if (!entry.startsWith('# ')) break
    if (entry.startsWith('# branch.head ')) name = printable(entry.slice('# branch.head '.length))
    const ab = /^# branch\.ab \+(\d+) -(\d+)$/.exec(entry)
    if (ab !== null) counts = { ahead: Number(ab[1]), behind: Number(ab[2]) }
  }
  return name === undefined ? undefined : { name, ...counts }
}

/**
 * What git lists as changed, from the two commands' own output: `status --porcelain=v2 -z` has each file and its state,
 * `diff --numstat -z -M HEAD` the lines. No lines for an untracked or a binary file, nor, `numstat` being empty, for any
 * file of a repository with no commit.
 */
export function changedFilesOf(status: string, numstat: string): ChangedFile[] {
  const linesOf = new Map<string, { added: number; removed: number }>()
  const counts = numstat.split('\0')
  for (let i = 0; i < counts.length; i += 1) {
    const [, added, removed, path] = /^(\d+|-)\t(\d+|-)\t([^]*)$/.exec(counts[i]!) ?? []
    if (path === undefined) continue
    // A rename has no path here: the old one and the new one follow, each an entry of its own.
    linesOf.set(path === '' ? counts[(i += 2)] ?? '' : path, { added: Number(added) || 0, removed: Number(removed) || 0 })
  }
  const files = new Map<string, ChangedFile>()
  const entries = status.split('\0')
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!
    const fieldsBeforePath = { '1': 8, '2': 9, u: 10, '?': 1 }[entry[0] ?? '']
    if (fieldsBeforePath === undefined) continue
    const path = entry.split(' ').slice(fieldsBeforePath).join(' ')
    const renamedFrom = entry[0] === '2' ? entries[(i += 1)] : undefined
    // Taken out of the index and still on disk, a file is listed twice: deleted, then untracked.
    if (files.has(path)) continue
    files.set(path, {
      path: printable(path), ...(linesOf.get(path) ?? { added: 0, removed: 0 }),
      ...(renamedFrom === undefined ? {} : { renamedFrom: printable(renamedFrom) }),
      letter: entry[0] === '2' ? 'R' : entry[0] === 'u' ? 'U' : entry[0] === '?' ? 'A'
        : entry.slice(2, 4).includes('D') ? 'D' : entry.slice(2, 4).includes('A') ? 'A' : 'M',
    })
  }
  return [...files.values()]
}

/** The hunks of one file's `git diff`, as the engine's diff component takes them; empty when git shows no text. */
export function hunksOf(diff: string): string {
  const lines = diff.replace(/\n$/, '').split('\n')
  const first = lines.findIndex(line => line.startsWith('@@ '))
  if (first < 0) return ''
  return lines.slice(first)
    .map(line => line.replace(/\r$/, '').replace(CONTROL_BUT_TAB, '?'))
    // An empty context line has lost its space where `diff.suppressBlankEmpty` is on. What starts otherwise is a header.
    .map(line => (line === '' ? ' ' : line))
    .filter(line => /^[ +\-\\@]/.test(line))
    .join('\n')
}

const QUOTED_OR_PLAIN = String.raw`(?:"([^"\x60]+)"|'([^']+)'|([^\s;&|"'\x60()<>]+))`
const FOLDER_NAMED = new RegExp(String.raw`(?:^|[;&|(\n])\s*cd\s+${QUOTED_OR_PLAIN}|\bgit\s+(?:-c\s+\S+\s+)*-C\s+${QUOTED_OR_PLAIN}`, 'g')
const IS_ABSOLUTE = /^(?:[A-Za-z]:)?[\\/]/

/**
 * The folders a call may have written in, from its input: where a shell command moves to (`cd`) or sends git (`git -C`),
 * else `cwd`, and any of `roots`, the repositories already met, that it names; for a file tool, the file's own folder.
 * A folder held in a variable is not followed. Empty for a call that names neither a command nor a file.
 */
export function foldersWritten(input: unknown, cwd: string, home: string | undefined, roots: Iterable<string>): string[] {
  const { command, file_path, notebook_path } = (input ?? {}) as { command?: unknown; file_path?: unknown; notebook_path?: unknown }
  const file = file_path ?? notebook_path
  if (typeof file === 'string' && IS_ABSOLUTE.test(file)) return [file.replace(/[\\/][^\\/]*$/, '') || '/']
  if (typeof command !== 'string') return []
  const folders: string[] = []
  let at = cwd
  for (const match of command.matchAll(FOLDER_NAMED)) {
    const movesTo = match[1] ?? match[2] ?? match[3]
    const named = (movesTo ?? match[4] ?? match[5] ?? match[6] ?? '').replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, home ?? '~')
    if (named.includes('$')) continue
    const folder = IS_ABSOLUTE.test(named) ? named : `${at}/${named}`
    folders.push(folder)
    if (movesTo !== undefined) at = folder
  }
  if (folders.length === 0) folders.push(cwd)
  return [...folders, ...[...roots].filter(root => command.includes(`${root}/`))]
}

const renameOf = (f: ChangedFile) => (f.renamedFrom === undefined ? {} : { renamedFrom: f.renamedFrom })
const signatureOf = (f: Pick<FileRow, 'letter' | 'added' | 'removed'>) => `${f.letter}${f.added}:${f.removed}`

/** What some changed files looked like, by path: the snapshot later reads are held against. */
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
      path: row.path, ...renameOf(f), letter: f.letter, added: f.added, removed: f.removed, isInDiff: true,
      changedAt: signatureOf(f) === signatureOf(row) ? row.changedAt : now,
    }
  })
  const listed = new Set(kept.map(row => row.path))
  const entered = read
    .filter(f => !listed.has(f.path) && baseline[f.path] !== signatureOf(f))
    .map((f): FileRow => ({ path: f.path, ...renameOf(f), letter: f.letter, added: f.added, removed: f.removed, changedAt: now, isInDiff: true }))
  const sorted = [...entered, ...kept].sort((x, y) => y.changedAt - x.changedAt)
  // A row git still lists is never cut (the engine gives no list past 500 files): cut, it would enter again at the
  // next read as if it had just changed.
  const dropped = new Set(sorted.filter(row => !row.isInDiff).slice(MAX_FILES_NO_LONGER_LISTED))
  return dropped.size === 0 ? sorted : sorted.filter(row => !dropped.has(row))
}
