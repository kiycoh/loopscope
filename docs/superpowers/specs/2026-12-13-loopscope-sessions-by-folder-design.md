# loopscope 0.8 — Sessions by folder, each session by its name; Permissions from ok down

Status: the owner's request of 2026-12-13, built the same day. Engine facts from Claude Code's declarations and a live
probe (2.1.346, a throwaway mod logging `session_title`).

## Intent

The owner runs several named sessions in one folder (`orders-coordinator`, `orders-improver-agent`, …) and calls them
agents. The Sessions box drew one row each with the folder's name, so four rows read the same. The owner wants to press
the folder and see its agents by name.

## Decisions (owner, 2026-12-13)

1. **One row per folder; a press lists its sessions by name.** Replaces 0.7's one row per session, and its "rows are
   not pressable": the press opens rows in the pane, no API reaches the other terminal still.
2. **Permissions' order is ok, failed, refused, then waiting.** Replaces 0.7's waiting, refused, failed, ok. `waiting`
   last is read from "and so on": a wait is also on the state line and in Now.

## The builder's calls, for the owner to confirm

- **"Agents" are the sessions, not their subagents.** Other sessions' subagents stay out, as 0.7 decided.
- **A folder's row speaks for its most pressing session** (state, time), with how many it holds: a wait must be seen
  with the folder closed. A roomy pane adds that session's name beneath when it waits on you or is stuck.
- **Idle after at work** in the order; 0.7 had them equal. Else a folder with one session idle for hours and three
  working would read `IDLE`.
- **A session without a name shows its last turn's title**, else its id's first eight characters.
- **Every session that fits is listed, then `… N more`**: not the eight of a Permissions or Turns group.
- A folder with one session is a group too.

## Where the name comes from

- **Chosen: `session_title`** on `classic.SessionStart` and `classic.UserPromptSubmit`, which the mod hears already. It
  is the name given with `/rename` or `--name`, and it survives `--resume` and `/clear`; a prompt that is another
  session's message carries it too. It is not the one Claude Code
  makes up, and a rename is heard at the next prompt.
- `~/.claude/sessions/<pid>.json`: has made-up names too, at once. Rejected: an internal file with no documented form.
- `$.session.info()`: has no name.

`PeerRow` gains an optional `name`; a row written by an older loopscope has none.

## Live check, 2026-12-13 (three tmux sessions, `--plugin-dir`, Haiku, a pane of 50 columns)

Two named sessions in one folder, seen from a third (the sessions renamed here):

```
╭─ Sessions ────────────────────────── 2 active ──
│  title-cwd (2)  WAITING ON YOU · input nee… 18s
│      orders-knowledge-tes…  WAITING ON YOU… 18s
│        └ Usa AskUserQuestion per chiedermi: ro…
│      orders-coordinator     IDLE            35s
```

- Closed, the folder's row said the wait, with the waiting session's name beneath; a mouse press opened it, another
  closed it.
- The first check cut the state itself (`WAITING ON YO…`): the names now leave it room, checked again as above.
- A `/rename` showed in the other session's pane after the renamed one's next prompt.
- Not seen live: a session whose row was written by an older loopscope.
