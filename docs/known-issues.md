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
- A press on a pane row from tmux (no pane focus).
- The footer's row count when its boxes wrap on a narrow terminal (`shortcut:` in `register.tsx`).

## Reported at the 0.7 final review, deferred

- A session's `since` restarts when its label's count changes (`CALLING ×1` → `×2`, `STUCK ×3` → `×4`), which skews its time and order in other panes.
- Past 120 calls the Permissions header's `N refused` (kept calls) and the `refused (N)` group (session counter) can disagree.
- While this session's store writes keep failing, it stops reading the others, and the pane keeps listing them with growing times.
- A malformed `session:*` value in the store makes every beat's read of the others fail silently.
- `session.end` reads every row before deleting its own, inside the engine's 1.5 s bound.
- A session's folder name is the whole path on Windows (`cwd` split on `/` only).
- The allow suggestion hides while a permission prompt is open, not while a question or a dialog is.
- A call dropped from the 120 kept while still running never reaches the Permissions counts.

## Accepted limits (0.7)

- Without frames (a pane under ~20 rows) Permissions leaves out the `ok` group, so an open call keeps its rows.
- A Sessions row cuts or pads a folder name by characters: a name with wide characters shifts its row (`shortcut:` in `register.tsx`).
- Another session's new STUCK reaches this pane at its next beat, up to 5 s late; a wait reaches it at once.
- One session resumed in two terminals at once: both write one key and overwrite each other.
- Sessions on another machine, in the cloud or under Remote Control are not seen: the store is local.
- A marketplace copy and a `--plugin-dir` copy keep separate stores (the file is named by the plugin id) and do not see each other's sessions.
- A crashed session's row stays in the store until it is 30 s stale and the next session starts.
- The turn title, an excerpt of a prompt, is written to the plugin's store file under `~/.claude`.
