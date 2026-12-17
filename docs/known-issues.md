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
- The desktop app, checked only as the test kit hands it the tree: the pane in the app's monospaced cell (and whether
  that font has the `▁…█` the Context curve draws), a pressable row as wide as the frame, the minimized pane showing
  the state alone, the pane opening by itself, the notification.
- The footer's row count when its boxes wrap on a narrow terminal (`shortcut:` in `register.tsx`).

- Files: a repository past 500 changed files (the `not read:` row was drawn in tests only); a folder with no
  repository; a subagent's batch setting off a read; a resume; an engine older than 2.1.346; Windows; a repository with
  a clean filter.
- The Context curve over a long session: live it was seen with a few requests only.

- Agent row (0.8): `limits` with an API key; `compactAt` with auto-compaction off.

- Session tokens in Now (2026-12-17): after a compaction; a subagent's, as `agents`; the colors of all ten kinds; a narrow pane, or one too full for the idle stations.
- Limits and bars (2026-12-16): a window used up, or past its reset, in the footer; a branch behind its upstream, detached, or with none; the colors of Files' bar.

- Failures and stations (2026-12-16): the conversation moving to a call pressed under a kind or among the slowest; an
  open station in a pane under 30 rows as its call ends; an MCP tool's failure in the pane. Seen since, in the turn
  lanes' live run: a subagent's Edit whose text was not found, in Permissions as `✗ Edit  String to replace not found
  in fi… ×1`, its call `✗ general-purpose: Edit …/calc.py`, the subagent's.

- Turn lanes (2026-12-16): a running turn's lanes, painted at each drawing (an ended turn's with an agent still at
  work were seen); a turn's lanes at 36 columns while a subagent runs; `you` on a lane; a subagent of a subagent; more than 8 agents in
  a turn; the rows in order of start in an ended turn while an agent runs; a short agent keeping its one cell in a
  long turn.

## Not in Anthropic's plugin directory

What the directory's validation refuses (2026-12-14), once what the code could change was changed:

- It takes mods, `.ts` files and the `engines` field only from a Verified organization: a domain proven by DNS, then a
  person at Anthropic who checks the legal name against it.
- 0.8.1's `$.vcs` calls, which are not on its list. Files no longer makes them; the portal has not checked the code
  since.
- The `tool.check` hook reads the verdict before it returns it, unchanged; the check wants `return next(e)`, unread.
  Permissions says who decided each call from that verdict, and no other event carries the rule, hook or setting.

## Accepted limits (turn lanes, 2026-12-16)

- An agent's tokens are its whole life's: one that goes on into the next turn, or is resumed, shows more than it spent
  in this turn.
- Once the lanes cover 30 minutes, a cell at 60 columns is about a minute.
- What a request did before its present phase shows only once it ends.
- Only the first 12 agents of a turn, and the latest 10 turns, have lanes. A thirteenth agent has its row, with no
  lane; an older turn has its bar again.
- In a lane with other spans, what is shorter than a cell mostly does not show. A lane with nothing else shows it as
  one cell.
- A failure is placed to a sample's step: 1 s while the lanes cover under 2 minutes, 32 s when they cover an hour, the
  turn or its agents' time past it.
- A request stopped early (Esc, an error) is in neither the bar nor its lane.
- A call you approved draws as calling from its start until it ends: no event says when you answered. While another
  prompt waits, it draws as `you` from its start. Once it has ended, its wait for you is drawn as `you`.
- A subagent in the background goes on after the turn that started it, and the lanes with it: `main`'s is then short,
  one cell at least, and blank after the turn's end even while `main` works in a later turn.
- A subagent that never reports its end stretches the scale to now, as it does its own time.

## Accepted limits (failures and stations, 2026-12-16)

- Two errors that differ only in numbers or paths are one kind; one error worded two ways is two. A bare file or
  folder name (`missing.py`, `src/lib`) is not seen as a path: two such names are two kinds.
- The line that names the failure is picked by words in English.
- An error on a call's input is read from the batch's end only as a text that starts with `<tool_use_error>`, as
  Claude Code 2.1.348 gives it; one given as blocks of text would leave its call unlisted, as before. None was seen.
- At 36 columns a kind under a long tool name (an MCP tool's) has no room left: its calls, opened, say it.
- Sessions' open folder still cuts its rows unmarked when the pane is short; Permissions and an open station keep the
  row pressed and mark the cut.
- A pane too short for its sections even closed draws taller than its height: Turns keeps a row and an open group its
  first, and nothing else gives way. Measured in tests with Context, Permissions, Turns and Files drawn: a station
  open (its row is listed closed too), 16 lines at 14 and 15 rows; a call at work in Now, 15 lines at 14 rows, the
  same at 0.9.1 (measured on a copy of de42b01).
- Calls side by side in one batch that fail on their input with the same text count as a repeat: three parallel Edits
  whose text is not found read as `▲ stuck`, as three parallel failing commands already do. The same would hold for
  calls the engine cancels with one tagged text (not seen live).

## Accepted limits (limits and bars, 2026-12-16)

- A burst after an idle stretch has no forecast until the window's average catches up.
- A session's limit figures are as old as its last response; another session may have used more since.
- A window's start is taken as its reset less 5 h or 7 days: the engine gives no start.
- The branch is as of the last read: a push or a commit made outside the session shows at the next one.
- `--branch` makes git count the commits ahead and behind, which a plain porcelain status does not: in a very large,
  far-diverged repository the read is slower and may meet its 5 s timeout. From reading git's behaviour, not measured.
- A station's last calls are in the order they began: two of one station run side by side show in that order.
- A window of another kind than 5 h or 7 days has no forecast; the engine names no other on a plan.
- With the footer off nothing says when a window will be full: Turns' header has its use alone.

## Accepted limits (session tokens, 2026-12-17)

- The split is an estimate: the engine gives a request's tokens, never whose they are. The total is exact.
- What a resumed session carried before loopscope heard it is `base`.
- Old tool results the engine drops from the prompt are taken from every kind by its share, not from their own.

## Accepted limits (0.8, agent row)

- An idle session's `limits` are as old as its last response; nothing in the row says when they were heard.
- A session whose last prompt came from another agent has the title `[agent message]`.
- A session waiting on a background shell is `IDLE` in its row.

## Accepted limits (0.8)

- Files lists a file changed by the person or by another session in the same repository: git cannot say who wrote. Two
  sessions at work in one repository each list the other's changes.
- A file already changed before the session and changed again shows its whole figures against HEAD.
- An untracked file has no line count, and one that was already there when the session began is not seen changing.
- A change that leaves a file's letter and counts as they were at the start is not seen.
- A file changed before the session and put back or committed during it is not listed.
- A change made before the session whose figures move when HEAD moves (a partial commit, a branch switch) is listed.
- A change made and committed before the next read is never seen.
- A file in no repository and a file git ignores are not listed.
- Of the files git no longer lists (committed, or put back) the latest 200 stay; a file git still lists always does.
- A folder held in a variable (`cd "$TARGET"`), or built inside a script, is not followed: such a repository is met only
  if another call names it.
- A repository first read after the command that changed it is told apart by each file's time: one written with an old
  time (`cp -p`, an unpacked archive) counts as changed before the session.
- git may run a program a repository's settings name, a clean filter (Git LFS), when it compares a changed file.
- The diff pane shows the file as it was at the press (the time is on it); a press again reads it anew. Past 95,000
  characters it gives the number of lines instead.
- A pane just tall enough for its frames loses them once a file is listed: Files takes rows like any section.
- A file renamed twice after it was listed (`a` → `b` → `c`) leaves a dim `R b` row beside `R c`.
- A read writes the state even when nothing changed; what a settings hook on `PostToolBatch` writes is seen at the
  next read.
- A control character in a file's name or in git's reason is drawn as `?`.
- Sessions: while this is the only session there is no box, so this one is not listed either.
- The Context curve is on the window's scale: in a window of 1M tokens it stays in the bottom row for long.
- Sessions: a session Claude Code named itself shows its last turn's title, not that name; a `/rename` reaches the
  others at that session's next prompt; after the mod is reloaded in place a name is unknown until the next prompt.
- Sessions: two folders of one name at different paths are one row, and sessions in a worktree are under its folder.

## Accepted limits (0.7)

- Without frames (a pane under ~20 rows, or one too full for them) Permissions leaves out the `success` group, so an open call keeps its rows.
- Another session's new STUCK reaches this pane at its next beat, up to 5 s late; a wait reaches it at once.
- One session resumed in two terminals at once: both write one key and overwrite each other.
- Sessions on another machine, in the cloud or under Remote Control are not seen: the store is local.
- A marketplace copy and a `--plugin-dir` copy keep separate stores (the file is named by the plugin id) and do not see each other's sessions.
- A crashed session's row stays in the store until it is 30 s stale and the next session starts.
- The turn title, an excerpt of a prompt, is written to the plugin's store file under `~/.claude`.
