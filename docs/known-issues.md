# Known issues

Misbehaviours known and not fixed, and limits accepted on purpose. Each entry: what happens, where it came from,
and its status. Fix one → delete its entry in the same change.

## Reported at the 0.4 final review, not re-verified against 0.6

From the owner's notes of 2026-12-09; the code has changed since (0.5, 0.6), so some may be gone.

- A request's cost detail shows `~$` while billing is still unknown.
- Now says `idle` while main streams if the turn's start was not seen. (0.6 replaced Now's live rows: check the state
  line instead.)
- A new agent shows in Now up to 5 s before `hasRow` arrives.
- A stuck or over-limit row of an agent with no transcript keeps a stale `chat` detail.
- State is written when nothing changed (`notifyNew`, `turn.start`).
- The 50-key notified list could send a notification again once a key falls out.
- Duplicate helpers: `tokensIn` / `promptOf`, two `nameOf`.
- Two comments sit above the wrong code.
- `1 turns` (no singular).
- A refusal with no rule is labelled `auto`.
- On a plan, `earlier` undercounts after 40+ subagents.
- The README footer lines come from a throwaway test, not a kept one.
- The band shows the whole call summary, uncut.
- The stuck count caps at ×120 (the calls kept).

## Not verified live

- `AGENTS ×N` and its color (`merged`); a crashed session's row going stale; `/clear` moving a session's key.
- `rateLimits` with an API key (billing read as `api` from the types alone).
- `classic.Interrupt` on a rewind or a denied permission (only Esc seen).
- A desktop notification (tmux shows none).
- The footer's row count when its boxes wrap on a narrow terminal (`shortcut:` in `register.tsx`).

- Files (0.8): a repository past 500 changed files (the `not read:` row was drawn in tests only); a folder with no
  repository; a subagent's batch setting off a read; a resume; an engine older than 2.1.346.

- Agent row (0.8): `limits` with an API key; `compactAt` with auto-compaction off.

## Not in Anthropic's plugin directory

What the directory's validation refuses (2026-12-14), once what the code could change was changed:

- It takes mods, `.ts` files and the `engines` field only from a Verified organization: a domain proven by DNS, then a
  person at Anthropic who checks the legal name against it.
- `$.vcs.detect`, `$.vcs.diff` and `$.vcs.status` (Files) are not on its list of Claude Code's calls. Running git
  ourselves would pass that check and break "starts no process of its own".
- The `tool.check` hook reads the verdict before it returns it, unchanged; the check wants `return next(e)`, unread.
  Permissions says who decided each call from that verdict, and no other event carries the rule, hook or setting.

## Accepted limits (0.8, agent row)

- An idle session's `limits` are as old as its last response; nothing in the row says when they were heard.
- A session whose last prompt came from another agent has the title `[agent message]`.
- A session waiting on a background shell is `IDLE` in its row.

## Accepted limits (0.8)

- Files lists a file changed by the person or by another session in the same folder: git cannot say who wrote.
- A file already changed before the session and changed again shows its whole figures against HEAD.
- An untracked file has no line count, and one that was already there when the session began is not seen changing.
- A change that leaves a file's letter and counts as they were at the start is not seen.
- A file changed before the session and put back or committed during it is not listed.
- A change made before the session whose figures move when HEAD moves (a partial commit, a branch switch) is listed.
- A change made and committed inside one batch of calls is never seen.
- A subagent's work in its own worktree, a file outside the repository and a file git ignores are not listed.
- Of the files git no longer lists (committed, or put back) the latest 200 stay; a file git still lists always does.
- Files reads the folder the session started in: after a `/cd` or a move to a worktree it still lists the first
  folder's changes. What should happen to the snapshot and the rows on a move is not decided.
- A pane just tall enough for its frames loses them once a file is listed: Files takes rows like any section.
- When the first read fails (or the one after a `/clear`), the snapshot is taken at the next one: what changed in
  between is not listed.
- A file renamed twice after it was listed (`a` → `b` → `c`) leaves a dim `R b` row beside `R c`.
- When git's status answers at one read and not at another, a file's letter changes with nothing changed on disk,
  and a file changed before the session can enter the list (the letter is part of what is compared).
- A read writes the state even when nothing changed; what a settings hook on `PostToolBatch` writes is seen at the
  next read.
- A control character in a file's name or in git's reason is drawn as `?`.
- Sessions: a session Claude Code named itself shows its last turn's title, not that name; a `/rename` reaches the
  others at that session's next prompt; after the mod is reloaded in place a name is unknown until the next prompt.
- Sessions: two folders of one name at different paths are one row, and sessions in a worktree are under its folder.

## Accepted limits (0.7)

- Without frames (a pane under ~20 rows, or one too full for them) Permissions leaves out the `ok` group, so an open call keeps its rows.
- Another session's new STUCK reaches this pane at its next beat, up to 5 s late; a wait reaches it at once.
- One session resumed in two terminals at once: both write one key and overwrite each other.
- Sessions on another machine, in the cloud or under Remote Control are not seen: the store is local.
- A marketplace copy and a `--plugin-dir` copy keep separate stores (the file is named by the plugin id) and do not see each other's sessions.
- A crashed session's row stays in the store until it is 30 s stale and the next session starts.
- The turn title, an excerpt of a prompt, is written to the plugin's store file under `~/.claude`.
