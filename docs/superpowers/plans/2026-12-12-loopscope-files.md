# loopscope 0.8 Files box Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `Files` box in the pane listing the files git says changed since the session began, with a letter and the
lines added and removed.

**Architecture:** The pure part (what a read's files are, which enter the list) lives in a new `hooks/files.ts`, as
`hooks/sessions.ts` does for Sessions. `hooks/register.tsx` asks the engine (`$.vcs.detect`, `$.vcs.diff`,
`$.vcs.status`), keeps the rows in `Activity.files` and draws the section. The snapshot (the baseline) is a module
variable: a reload or a new process takes it anew, the rows stay in `$.state`.

**Tech Stack:** TypeScript, Claude Code function hooks (`claude-code` 2.1.346 types), `claude plugin test`.

**Spec:** `docs/superpowers/specs/2026-12-12-loopscope-files-design.md`

## Global Constraints

- No hook on `tool.call`, `tool.run`, `classic.PreToolUse`; no new hook at all: the reads ride `session.start`,
  `session.end`, `turn.complete` and `classic.PostToolBatch`, already hooked. Every hook still returns what
  `next(e)` answered.
- Every git read is fire-and-forget (`void quiet(...)`): no hook awaits it.
- Interactive sessions only: a `-p` run or an SDK script asks git nothing.
- State shape tag `activity-12` → `activity-13`.
- Version `0.7.1` → `0.8.0` in `.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`.
- Docs rule (CONTRIBUTING.md): spec "As built", `docs/features.md`, `docs/known-issues.md`, `docs/ideas/README.md`,
  plus `docs/reference.md` and `README.md`.
- Checks: `claude plugin test .` and `claude plugin validate . --profile directory`.

## Review Focus

- A `/clear` while a read is in flight: the cleared list must not fill again with what changed before the clear
  (Task 2 test: clear, then a batch with the same diff lists nothing).
- git gives no list (`{ unknown: reason }`, past 500 files): the rows stay and the reason shows (Task 2 and 3 tests).
- No repository (`detect` answers null) or a `$.vcs` call that throws: no box, nothing breaks (Task 2 test).
- A long path in a narrow pane: every line stays inside the width, the path cut from the left (Task 3 test).
- A file renamed after it was listed: one row, `R`, not two (Task 1 test).

---

### Task 1: What a read's files are and which enter the list

**Files:**
- Create: `hooks/files.ts`
- Modify: `types/index.d.ts` (new `FileRow`, `Activity.files`)
- Test: `tests/loopscope.test.tsx`

**Interfaces:**
- Produces, in `types/index.d.ts`:
  - `type FileRow = { path: string; letter: 'M' | 'A' | 'D' | 'R' | 'U'; added: number; removed: number; changedAt: number; isInDiff: boolean }`
  - `Activity.files: { rows: FileRow[]; unknown?: string }`
- Produces, in `hooks/files.ts`:
  - `type ChangedFile = Pick<FileRow, 'path' | 'letter' | 'added' | 'removed'> & { renamedFrom?: string }`
  - `changedFilesOf(files: readonly VcsDiffFile[], changes?: readonly VcsChange[]): ChangedFile[]`
  - `signaturesOf(read: readonly ChangedFile[]): Record<string, string>` (path → letter and both counts)
  - `trackFiles(rows: readonly FileRow[], baseline: Readonly<Record<string, string>>, read: readonly ChangedFile[], now: number): FileRow[]`
  - `MAX_FILES = 200`

- [ ] **Step 1: Write the failing test** `pure helpers: a read's letters, and which files enter the list`:
  - `changedFilesOf`: status `deleted` → `D`; `added` → `A`; `isUntracked` → `A` with no status; `renamedFrom` → `R`
    and carried; `conflict` → `U`; no status at all → `M`.
  - `trackFiles([], baseline, read, 10)`: a file whose signature equals the baseline's does not enter; one whose
    counts moved enters; one absent from the baseline enters; all with `changedAt: 10`, `isInDiff: true`.
  - a row absent from the next read keeps its figures with `isInDiff: false`.
  - a row whose figures did not move keeps its `changedAt`; one whose figures moved gets `now` and comes first.
  - a row whose path is a read file's `renamedFrom` leaves; the new path is listed `R`.
- [ ] **Step 2: Run** `claude plugin test .` — expected: fails, `../hooks/files` not found.
- [ ] **Step 3: Implement** the three functions and the types. Letter of a file: `R` when `renamedFrom`, else `A`
  when untracked, else by status (`modified` M, `added` A, `untracked` A, `deleted` D, `conflict` U), else `M`.
  Rows: newest `changedAt` first, `MAX_FILES` kept.
- [ ] **Step 4: Run** `claude plugin test .` — expected: the new test passes; the rest unchanged.
- [ ] **Step 5: Commit** `files: what a read lists and which files enter`.

### Task 2: Reading git and keeping the rows

**Files:**
- Modify: `hooks/register.tsx` (EMPTY, shape tag, `oneAtATime`, `readFilesOnce`, the four triggers)
- Test: `tests/loopscope.test.tsx` (`storedActivity`, `seed`'s tag, new tests)

**Interfaces:**
- Consumes: Task 1's `changedFilesOf`, `signaturesOf`, `trackFiles`, `Activity.files`.
- Produces: `Activity.files` kept current; module variables `repoFolder: string | undefined` (the interactive
  session's folder while it runs) and `filesBaseline: Record<string, string> | undefined`.

- [ ] **Step 1: Write the failing tests**, the engine's answers given by test hooks on `vcs.detect`, `vcs.diff`,
  `vcs.status`, the state read with `watchState`:
  - `files changed since the session began are kept, what was changed before is not`: start with a diff holding
    `old.ts` (+5 −2); after `classic.PostToolBatch` with the diff now `old.ts` (+5 −2), `new.ts` (+3 −1, modified) →
    rows are `new.ts` only. Then the diff empties (a commit) and another batch → `new.ts` stays, `isInDiff: false`.
  - `a /clear takes the snapshot anew`: after the above, `session.end` with `reason: 'clear'`, then a batch with the
    same diff → no rows.
  - `a -p run asks git nothing`: `isInteractive: false`, a batch → `vcs.diff` hook never called.
  - `no repository, or a list git refuses`: `detect` → null → no rows, `diff` not asked; `diff` →
    `{ unknown: 'too many files' }` after rows exist → rows kept, `files.unknown` is the reason.
- [ ] **Step 2: Run** `claude plugin test .` — expected: the new tests fail (no `files` in the state).
- [ ] **Step 3: Implement.**
  - `EMPTY.files = { rows: [] }`; tag `activity-13`; the tests' `storedActivity` and `seed` follow.
  - `oneAtATime(work)`: `beat`'s one-run-at-a-time loop extracted; `beat = oneAtATime(beatOnce)`,
    `readFiles = oneAtATime(readFilesOnce)`.
  - `readFilesOnce($)`: nothing without `repoFolder`; `detect` null → nothing; `diff` (stat only, base `head`) and
    `status` (its failure or `unknown` leaves the letters to the diff) together; `unknown: null` → nothing;
    `unknown: reason` → `files.unknown`; else, inside the `update`, `filesBaseline ??= signaturesOf(read)` then
    `trackFiles`.
  - Triggers: `session.start` (interactive: set `repoFolder`, read); `session.end` (clear or resume: drop
    `filesBaseline` before the reset to EMPTY, read after it; any other reason: drop `repoFolder`);
    `turn.complete` of the main thread; `watchHooks` on `PostToolBatch`.
- [ ] **Step 4: Run** `claude plugin test .` — expected: all pass.
- [ ] **Step 5: Commit** `files: read git at the start, after each batch and at a turn's end`.

### Task 3: The box, the docs and the version

**Files:**
- Modify: `hooks/register.tsx` (`filesSection`, its place in the Pane's `above`)
- Modify: `README.md`, `docs/reference.md`, `docs/features.md`, `docs/known-issues.md`, `docs/ideas/README.md`,
  the spec's "As built", `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`
- Test: `tests/loopscope.test.tsx`

**Interfaces:**
- Consumes: `Activity.files`.
- Produces: `filesSection(v: View): Section | undefined`, placed after `contextSection(v)`.

- [ ] **Step 1: Write the failing tests**, seeded with `storedActivity` plus `files`:
  - `Files lists what changed with git's letters and figures, the newest first`: header
    `╭─ Files ─…─ 3 files · +101 −32 ──`; rows `M hooks/register.tsx … +96 −31`, `A docs/new.md` (no figures),
    `D hooks/old.ts … −1`; with 8 rows in a 40-row pane, six then `… 2 more`; a reason draws `not read: too many
    files`; no rows and no reason → no `Files` line.
  - extend `a narrow, short pane keeps every line inside its width…` with a row whose path is 80 characters: every
    line inside the width, the row ends with the file's name, begins `M …`.
- [ ] **Step 2: Run** `claude plugin test .` — expected: the new tests fail (no `Files` line).
- [ ] **Step 3: Implement `filesSection`.** Rows shown: 6 roomy, 4 framed, 2 without frames, then `… N more`. Letter
  colors: `M` and `R` warning, `A` success, `D` and `U` error; `+N` success, `−N` error, a zero left out; a row not
  in the diff all dim. The path is cut from the left (`…` first) to the room the row leaves it. Header: `N file(s) ·
  +X −Y` over every row.
- [ ] **Step 4: Run** `claude plugin test .` and `claude plugin validate . --profile directory` — expected: all
  pass, no type warning.
- [ ] **Step 5: Docs and version**, as Global Constraints list them.
- [ ] **Step 6: Live check** in tmux with `--plugin-dir .` and the marketplace copy off, in a scratch repository
  with one file changed beforehand: the box is absent at the start; a Bash `sed -i` on another file lists it; the
  file changed beforehand is not listed; `.git/index` is not rewritten by a read.
- [ ] **Step 7: Commit** `0.8.0: a Files box, what changed in the repository since the session began`.
