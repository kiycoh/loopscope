# loopscope: Files reads every repository the session writes in

Status: owner's decisions of 2026-12-14, taken in conversation. Released in 0.9.0.

## Intent

The owner's sessions start in one repository and write in others: `silica-agent-public` is the start folder, the edits
land in worktrees of `silica-core` and in `silica-internal/docs`, all from Bash. Files (0.8) reads the start folder
alone, so it stayed absent while files were changing, and did not say why.

## Decisions (owner, 2026-12-14)

1. **loopscope runs git itself**, read-only, in the repositories the session works in. Replaces decision 2 of the
   [0.8 spec](2026-12-12-loopscope-files-design.md) ("through `$.vcs.diff`") and widens its decision 5. It also ends
   "runs no program of its own" in the README.
2. **git is asked only when it is needed** (the owner's note while this was built): after a batch holding a call that
   may have written, and only in the repositories that batch names.

Unchanged from 0.8: the letters, git's net figures against HEAD, a file once listed stays, interactive sessions only,
no hook waits for git.

## Approaches

- **`$.vcs`, more folders:** refused by the engine. From a session in `silica-agent-public`, `$.vcs.diff` gives a
  reason instead of a list for a linked worktree, of the same repository or another, and for `silica-internal`.
- **Claude Code's own hooks as the source**, each tried live (2.1.347):
  - `tool_response.bashEditDiff` on a Bash result: the files one command changed, in the session's folder only. In the
    owner's transcripts, 1769 files in it and 0 outside. Beta, and not for every command.
  - `classic.FileChanged`: sees any folder, commits included, but the folders are fixed when the session starts (a
    list returned later had no effect), `silica-wt` alone holds 201,457 of them against a system limit of 65,536, one
    commit raises ten events under `.git`, and every session watching a folder hears every other's changes.
  - `classic.CwdChanged`: silent for `cd ../other && …`, which Claude Code puts back.
- **Chosen: the hook says where, git says what.**

## Design

**Where.** `classic.PostToolBatch` carries the batch's calls and the folder they ran in, once however many ran side by
side (`PostToolUse` would ask once for each). Calls the engine marked read-only at their permission check
(`e.isReadOnly` on `tool.check`) are dropped: it marks `cd .. && grep … | wc -l`, and leaves out what it cannot vouch
for, such as `python3 -c …`. From the rest:

- a shell command: the folders it moves to (`cd`) or names to git (`git -C`), in turn, `~` and `$HOME` read as the home
  folder; the folder it ran in when it names none; and any repository already met whose path is in its text;
- `file_path` or `notebook_path`: the folder that holds it.

A turn's end reads every repository met so far: what a background command, a path in a variable or your editor changed.

**What.** For each folder `git rev-parse --show-toplevel`, kept once found. For each repository
`git status --porcelain=v2 -z --untracked-files=all` (the letters) and `git diff --numstat -z -M HEAD` (the lines),
with `--no-optional-locks` so that a session's own `git commit` never meets our lock, `core.fsmonitor` off, no external
diff, no text conversion, submodules not entered, 5 s at most.

**When a repository is first read after the command that gave it away**, a snapshot would hold that command's own
changes. So the first read looks at times: a file last touched before the conversation began is the snapshot's, the rest
are listed. A deletion or a rename leaves no time on the file: the folder that held it has it.

**State.** `Activity.files` becomes a list of repositories, `{ root, isStart, rows, unknown? }`; tag `activity-14`.

**Box.** One list when only the start repository has rows. Otherwise each repository has its name on a line of its own,
its files beneath, the one changed last first. A name takes one of the box's rows, and is never drawn without a file.

## What git may run

git can run programs a repository's own settings name: a clean filter (LFS), when it compares a changed file.
`$.vcs.diff` refuses such a repository; loopscope reads it, as your own `git status` there does.

## Known limits (go to `docs/known-issues.md`)

- A change made and committed before the next read is not seen.
- `cd "$VARIABLE"` is not followed: such a repository is met only if another call names it.
- Two sessions writing in one repository each list the other's changes: git cannot say who wrote.
- A file written with an old time (`cp -p`, an unpacked archive) counts as changed before the conversation when its
  repository is first read after that.

## As built (2026-12-14)

- The pure part is in `hooks/files.ts`: `foldersWritten` (where), `changedFilesOf` (what), `trackFiles` (since when).
  The reads are in `hooks/register.tsx`: `readFiles`, `findRepository`, `listChanged`, `touchedAt`, `readRepository`.
- **The owner's question, is `PostToolUse` the moment to ask git?** Measured on 6,249 batches of 40 sessions of theirs:
  81% hold a shell command that may write, 10% only read-only shell commands, 3.5% only reads and searches. So skipping
  what surely wrote nothing saves about one read in seven; what saves more is asking only the repositories a batch
  names instead of every one met. `PostToolBatch` and not `PostToolUse`: one question for calls that ran side by side.
- A name that still holds a `$` once the home folder is filled in names nothing: the first build read
  `cd "$TARGET"` as a folder called `$TARGET`.
- **Replayed** over the transcripts of three of the owner's sessions (5,757 calls, subagents' included) with the
  built `foldersWritten`: no command wrote to an absolute path in a repository not found by then. Writes a script makes
  by itself leave no path in the command, and this does not count them.

Checked live (Claude Code 2.1.347, tmux, two scratch repositories, the session started in one and writing in a linked
worktree of the other): the first command that wrote there listed its three files and not a fourth changed beforehand;
the worktree's index kept its time; a write in the start repository added its name and file above; a `cat` of a file in
the worktree set off no read, a write there read that worktree alone, and the turn's end read both (seen with a git on
the `PATH` that logged each call); a commit left the rows, dim; `/clear` emptied the box.

Not checked live: a resume, a clean filter, a repository past 500 changed files, Windows.
