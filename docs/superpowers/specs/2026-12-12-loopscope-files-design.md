# loopscope 0.8 — a Files box: what changed in the repository since the session began

Decisions 2 and 5 (git through `$.vcs`, the start folder's repository only) are replaced by
[Files by git](2026-12-14-loopscope-files-by-git-design.md).

Status: owner's decisions of 2026-12-12, approved in conversation. Engine facts read from Claude Code's declarations
in `.claude-plugin/types/claude-code/index.d.ts` and from a live probe (Claude Code 2.1.346, a throwaway mod calling
`$.vcs.*` in a scratch repository).

## Intent

The owner wants the pane to hold a `Files` box that collects every file touched during the session, read like a git
diff list: a letter, the path, the lines added and removed. "Every" includes what a shell command changed (`sed -i`,
a formatter, `git mv`, `rm`), which is why the source is git and not the session's own Edit and Write calls.

## Decisions (owner, 2026-12-12)

1. **A `Files` box in the pane** (the owner's "drawer" here is the pane, as in 0.7's "right drawer").
2. **Source: git, through `$.vcs.diff`**, not the tool calls. A Bash call says only its command and its output, so the
   calls cannot tell what a shell command wrote; git compares the disk with HEAD, whoever wrote.
3. **Session scope by a snapshot at the start.** The files already changed when the session begins are the baseline.
   A file whose figures differ from the baseline enters the list and stays, a commit included.
4. **Figures are git's net ones** against HEAD, not a sum of edits.
5. **loopscope starts a process for it**: the engine's own read-only `git diff` and `git status`. The first process the
   mod causes. It changes nothing in Claude Code's behaviour; the owner accepted it against "no side effects".

## Approaches

- **Chosen: git with a snapshot.** Sees every writer; needs a repository; cannot say who wrote.
- The session's Edit, Write and NotebookEdit calls, from `classic.PostToolUse`: no process, works outside a
  repository, knows the agent. Rejected: blind to shell changes, and its figures are a sum of edits (`+10 −10` for
  ten lines added then removed). First proposed, then dropped on the owner's "git le cattura".
- Both together: covers files outside the repository too, at about twice the code. Not built; in `docs/ideas/`.
- Plain `git diff` with no snapshot: rejected, it lists what was changed before the session.

## Engine facts (probe, 2026-12-12)

- `$.vcs.detect({ path })` → `{ vcs: 'git', root, revision, … }` or null; ~1 ms.
- `$.vcs.diff({ path, vcs, base: 'head', isStatOnly: true })` → `{ base: 'HEAD', files }`, ~30–45 ms on a small
  repository, also inside `session.start` and in a headless run. Each file: `path` from the copy's root,
  `renamedFrom`, `added`, `removed`, `isUntracked`. A deleted file is `added 0, removed N` with no flag. An untracked
  file is listed with `added 0, removed 0`: its lines are not counted. An ignored file is not listed. A file added to
  the index is not `isUntracked`.
- `$.vcs.status({ path })` → `{ changes: [{ path, state }] }`, state `modified | added | deleted | untracked |
  conflict`; ~20 ms. A rename is the old path `deleted` and the new one `added`.
- Core answers `{ unknown: reason }` past 500 files, and for folders outside the session's own trusted checkout in
  some cases; `{ unknown: null }` where the copy is not git and no hook answers.

## Design

**Reading.** For an interactive session only (as Sessions): at `session.start`, after a `/clear` or a resume starts the
pane over, after every `classic.PostToolBatch` (any loop's) and at `turn.complete`. One read at a time; one asked
while another runs follows it. Each read: `detect` on the session's folder; none → nothing. Then `diff` (stat only,
base `head`) and `status` together. `status` only names the letter: without it a file is `A` when untracked, else `M`.
Every call is fire-and-forget and its failure is dropped: no hook waits for git.

**State.** `Activity.files`: `{ baseline?, rows, unknown? }`, shape tag `activity-13`.
- A read with no `baseline` yet sets it (path → signature, the letter and both counts) and lists nothing.
- Otherwise a file in the diff enters `rows` when its signature differs from the baseline's, or it has no baseline.
- A row's letter and figures follow git at each read. A row no longer in the diff (committed, or put back) keeps its
  last figures and is drawn dim.
- A row whose path is another file's `renamedFrom` leaves: the file is listed once, as `R`.
- Rows are ordered by when their figures last changed, the newest first; 200 are kept.
- `diff` answering `{ unknown: reason }` keeps the rows and stores the reason.

**Drawing.** Between Context and Permissions. Absent with no row and no reason.

```
╭ Files ─────────────── 5 files · +124 −37 ╮
│ M hooks/register.tsx             +96 −31 │
│ A docs/…/2026-12-12-files.md             │
│ D hooks/old.ts                       −58 │
│ … 2 more                                 │
╰──────────────────────────────────────────╯
```

Letters: `M`, `A` (added or untracked), `D`, `R`, `U` (conflict). A path too long for its row is cut from the left.
Six rows in a roomy pane, four in a framed one, two without frames, then `… N more`. A reason reads `not read:
<reason>` on a row of its own. Rows are not pressable.

## Non-goals

- Who changed a file (Claude, a subagent, the person's editor, another session): git cannot say.
- The patch, or a press that opens it.
- Files outside the repository, or ignored by it. No repository, no box.
- A list that survives the session.

## Known limits (go to `docs/known-issues.md`)

- A file changed by the person or by another session in the same folder is listed.
- A file already changed before the session and changed again shows its whole figures against HEAD.
- An untracked file has no line count, and one that existed before the session is not seen changing.
- A change that leaves a file's letter and counts as the baseline had them is not seen.
- A change made before the session whose figures move when HEAD moves (a partial commit, a branch switch) is listed.
- A change made and committed inside one batch of calls is never seen.
- A subagent's work in its own worktree is outside the session's folder.
- Past 500 changed files the engine gives a reason and no list.

## Left to the builder

Names, the row caps' constants, colors, the exact wording of the reason row.

## As built

- **The baseline is a module variable**, not part of `Activity.files` (which is `{ rows, unknown? }`): a reload or a
  new process takes the snapshot anew and the rows already listed stay; a `/clear` or a resume drops it before the
  pane starts over, so a read that began before the clear and lands after it becomes the new snapshot.
- **`oneAtATime(run, work)`** carries Sessions' one-beat-at-a-time loop for the reads too. The engine refuses a module
  that hands `$` to anything but a top-level function, so it takes the run's state and a closure.
- **Engines `>=2.1.346`** (was `>=2.1.335`): the version the `$.vcs` calls were checked on. The builder's call; an
  older engine was not tried.
- **An untracked file draws no figures** (the sketch showed `+58` on a new file): the engine counts no lines for it.
- **One more known limit** than listed above: a file changed before the session and put back or committed during it
  is not listed.
- **The pure part** is `hooks/files.ts` (`changedFilesOf`, `signaturesOf`, `trackFiles`); the read and the box are in
  `hooks/register.tsx` (`readFilesOnce`, `filesSection`).

### After the branch review (2026-12-12)

- **No cap on the files git still lists.** The first build kept 200 rows in all: past that a row git still listed
  fell out, entered again at the next read as just changed, and the list turned over at every read. Now only the rows
  git no longer lists are capped, at the latest 200.
- **The reason takes one of the box's rows**, so the box is no taller for it (a 12-row pane drew 13 lines).
- **A control character** in a path or in git's reason is replaced by `?` where it enters: the engine refuses a whole
  pane for one.
- **Checked by a probe:** a session started in a sub-folder of the repository gets the whole copy from both `diff` and
  `status`, paths from the root.
- **Accepted, in `docs/known-issues.md`:** the folder read is the one the session started in; a pane just tall
  enough for frames loses them once a file is listed; a late snapshot when the first read fails; a second rename
  leaves two rows; the letter is part of the signature.

### Live check (2026-12-12, Claude Code 2.1.346, tmux, `--plugin-dir`, the marketplace copy off)

In a scratch repository with seven files changed beforehand: no Files box at the start. One Bash call (`sed -i` on a
file changed beforehand, a new file by redirection, an `rm`) → `3 files · +3 −3`: `D sub/inner.txt −1`, `M tracked.txt
+3 −2`, `A shell-made.txt`; none of the other files changed beforehand. `.git/index` kept its time across the reads.
After a commit of two of them, their rows stayed, dim. After `/clear` the box was gone.

Second run, on the review fixes (same setup):

- **The list moves inside a turn.** Two calls in separate steps, `touch mid-turn-3.txt` then a checksum that ran for
  ten seconds: the file was listed 3 s into the turn, while the turn ended at 17 s. `classic.PostToolBatch` reaches
  the mod in a real session.
- **The snapshot is taken anew at a `/clear`.** After the clear, a line appended to a tracked file from another shell,
  then one `echo hi` call: `1 file · +1`, `M tracked.txt +1`, and none of the three files made before the clear. The
  read asked from `session.end` was not cut off; it also shows a change made outside Claude being listed.
- Not drawn live: the `not read:` row, more files than the box's rows, a control character in a name.
