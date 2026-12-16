# loopscope features and their decisions

One entry per product function: what it is in a line, then the owner's decisions on it, newest first, each with
where it was taken. Behaviour in full is in [reference.md](reference.md); the reasoning is in the linked specs. A
decision that replaces another says so and the old one is struck through.

Specs: [0.2](loopscope-0.2-design.md) · [0.4](superpowers/specs/2026-12-09-loopscope-0.4-design.md) ·
[0.5](superpowers/specs/2026-12-09-loopscope-think-write-time-design.md) ·
[0.7](superpowers/specs/2026-12-11-loopscope-0.7-design.md) ·
[0.8](superpowers/specs/2026-12-12-loopscope-files-design.md) ·
[0.8, Sessions by folder](superpowers/specs/2026-12-13-loopscope-sessions-by-folder-design.md) ·
[0.8, agent row](superpowers/specs/2026-12-12-loopscope-agent-row-design.md) ·
[0.9, Files by git](superpowers/specs/2026-12-14-loopscope-files-by-git-design.md) ·
[0.9, boxes and curve](superpowers/specs/2026-12-14-loopscope-boxes-and-curve-design.md) ·
[limits and bars](superpowers/specs/2026-12-16-loopscope-limits-and-bars-design.md) ·
[failures and stations](superpowers/specs/2026-12-16-loopscope-failures-and-stations-design.md) ·
[turn lanes](superpowers/specs/2026-12-16-loopscope-turn-lanes-design.md). 0.6 has no spec: its decisions come from the owner's
review of a mockup (2026-12-10) and are recorded here.

## Whole product

- Visibility only: no side effects on Claude Code. Never hook `tool.call`, `tool.run` (documented effects);
  `classic.PreToolUse` avoided as a precaution. Every hook returns what `next(e)` answered. (2026-12-09)
  Yielded for Files: the mod runs git itself, only to read. (2026-12-14) ~~It has Claude Code run its own read-only
  `git diff` and `git status` (0.8).~~
- Introduced by what it shows (what Claude Code is doing, what it costs, when it is stuck), not as "an oscilloscope
  for the agent loop": the first line must explain itself. (2026-12-14)
- Live only: no history; `/usage`, `session-report`, ccusage cover that. (0.4) Exception: the shared session store
  (0.7), which keeps nothing once the sessions are gone.
- A box closes with a full line, or with what it has to say and no line after it (`╰─ you answered in 24s`).
  (2026-12-15) ~~Only the last box has the full line (2026-12-14)~~: built, then put back.
- Bars are drawn with the line, `━` filled and `╌` empty, as the footer's gauges; blocks (`█` `░`) offered and not
  taken. (2026-12-16)
- Units follow billing: plan in tokens and windows, dollars only as `≈$ … not billed` in details; API key `~$`. (0.4)
- One home per fact; other surfaces alert or point. (0.4) Yielded for Permissions listing every call. (0.7)
- Engines `>=2.1.346`, the version of 0.8's checks; Files by git was checked on 2.1.347. (0.8, the builder's call, for
  the owner to confirm) ~~`>=2.1.335` (0.4).~~

## State line

The pane's first line: IDLE, AGENTS ×N, WAITING, THINKING, WRITING, CALLING ×N, STUCK ×N, WAITING ON YOU; the later wins.
- `AGENTS ×N` when no main turn runs and N subagents work, instead of IDLE. (0.7)
- Every wait on the person shows WAITING ON YOU (permission, question, dialog), not only permission prompts. (0.7)
- No text in the middle; time only while the model streams. (0.6, departure from the mockup kept)

## Now

What runs now and what needs you, by station (you, model, files, shell, browser, web, mcp, agents, skills, other,
hooks), anomalies indented under their station.
- By station, replacing the per-agent live rows and the one-row `stations` in Context. (0.6) ~~A wait on you is said
  on the asking agent's own row (0.4)~~: now Now's `you` row. (0.6)
- Every station only in a roomy pane; hooks row has no time. (0.6) ~~Rows not pressable (0.6).~~
- A press on a station (files to other) opens it: the session's failures and run in all, the typical run of its calls
  kept (from three), the three slowest (from two), each opening as a call does; `you`, `model`, `hooks` do not open.
  The open station stays listed in a tighter pane; its rows take what Turns can spare, the pressed call never cut,
  and kept in the third's place when slower calls end.
  (2026-12-16)
- The last five calls of each station, `model` its last requests' output speed, and the effort beside the model's
  name. (2026-12-16) Where the `model` row would be cut, the effort goes first, then the name; the fastest request is
  `█`. (2026-12-16, the coordinator's answers)

## Sessions (0.7)

The interactive sessions on this machine by folder, their state, the ones waiting on you first.
- This session is one of them. (2026-12-14) ~~The others only (0.7).~~ The box still needs another one to show, and
  this one's row has `(this)`. (the builder's calls, for the owner to confirm)
- One row per folder; a press lists its sessions by the name you gave them. (0.8)
  ~~One row per session with its folder's name, not pressable (0.7).~~
- The folder's row says what its most pressing session does; order: waiting on you, stuck, at work, idle; a session
  with no name shows its last turn's title. (0.8, the builder's calls, for the owner to confirm)
  ~~At work and idle alike (0.7).~~
- In the pane, not in Claude Code's agent list; subagents stay on their own rows. (0.7)
- Shared through `$.store`, one key per session, active = beat within 30 s. (0.7)
- Store cleared before the last active session closes, or at a start with no other active. (0.7)
- The row also carries the context's fill and the limit windows, for a reader with no pane (an agent coordinating
  sessions reads the store's file); not drawn. ([agent row](superpowers/specs/2026-12-12-loopscope-agent-row-design.md), 0.8)

## Limits (gone)

~~A box of its own in the pane with each window's use, the time gone by in it and whether it fills before it resets
(0.10).~~ The owner had it out of the pane the same day: when a window fills is the footer's. (2026-12-16) A window not
yet full never reads `100%`, in the footer or in Turns' header. (0.10)

## Session tokens, in Now

The whole session's tokens by kind of work, as a bar at the top of Now. (2026-12-17, asked for by the owner: to see at
once what the session consumes, where Turns says it turn by turn)
- Counted as consumed, not as added: what a call left in the prompt counts again at each request that carries it, so
  the kinds add up to the session's total. The builder's reading of "in total"; counting each result once was the other.
- `base` for what every request carries anyway; `agents` for subagents' requests, whole.
- In a framed pane. The idle stations give way before it: in a busy session it is drawn from 30 rows, where it would
  else need 39. No kind has the color of an alarm.
- The rows are the bar's legend, a name in its segment's color with its tokens; no line of names beneath, but for the
  kinds with no row drawn. (2026-12-17, the owner: it saves a line and keeps the list)

## Context

Fill over time, `fixed` sources, results that grew the prompt, compactions and the forecast.
- A curve of the fill, request by request, chosen over a bar by source (as `/usage`) and a grid (as `/context`); the
  compactions stay listed beneath, as they were; a press opens the sources, as a string. (2026-12-14)
- The results and the compactions stand one blank line apart from the curve, in a roomy pane only: in a shorter one
  the line would cost the frames. Offered and dropped the same day: listing them only once the curve is pressed.
  (2026-12-15)
  ~~A bar on the box's bottom line (0.4), the sources in a row of their own.~~
- Compaction forecast counted in requests, from 50 requests away. (0.3)
- Where compaction comes, marked on the curve: `⇣167k` for the row's label, `╌` to its end. (2026-12-16)

## Files (0.8)

The files changed since the session began, in every repository it worked in, the latest change first: a letter, the
path, the lines added and removed.
- Every repository the session works in, linked worktrees included, found from its calls. (2026-12-14)
  ~~The repository of the folder it started in (0.8).~~
- git run by loopscope, read-only. (2026-12-14) ~~Through `$.vcs.diff` (0.8)~~, which refuses any other repository.
- git asked only when needed: after a batch that may have written, in the repositories it names. (2026-12-14)
- The pane's last box. (2026-12-14)
- A press opens that file's diff, read by loopscope's git and drawn by Claude Code's diff component, in a pane of its
  own; chosen over running `/diff`, which takes no file and reads only the start repository. (2026-12-14)
- Source: git, not the session's Edit and Write calls: a shell command's changes count. (0.8)
  The calls as source were proposed first and dropped: blind to the shell, and their figures a sum of edits.
- Session scope by a snapshot: what git lists at the start is the baseline; a file enters once it differs from it and
  stays, a commit included. (0.8)
- Figures are git's net ones against HEAD. (0.8)
- Interactive sessions only; read at the start, after a batch of calls and at a turn's end, never awaited. (0.8)
- Not built: who changed a file, files in no repository. (0.8)
- A bar per file from 56 columns, and the branch in the header, from the `git status` already run. (2026-12-16)

## Permissions

- Grouped by outcome over every call, each group opens (0.7): success, failed, refused, waiting. (0.8; `ok` renamed
  `success`, 2026-12-14)
  ~~Waiting, refused, failed, ok (0.7).~~
  ~~Only calls that were decided, the latest four (0.4).~~
- Who decided each: `your rule`, `auto`, `hook`, `you`, `host`. Suggests an allow rule after 3 approvals; never writes
  settings. (0.4)
- The failed calls by kind of error: the tool and the error's line that says what went wrong, what changes from call
  to call masked; the most frequent first, with how many and when the last ended; a kind opens to its calls. An error
  on a call's input (an Edit whose text is not found), heard only in the batch's end, is a failure; before, the call
  was not listed. An open group keeps the call pressed and marks its cut. (2026-12-16) An open group, an open
  station and an open turn are never taller than their room: where a row or two is all of it, the mark goes first,
  then the rows above the call; the call stays, its details cut. (2026-12-16, the review)

## Turns

Each main-thread turn, newest first, with its spend, its time split and its requests, calls, agents and hooks.
- In a turn with subagents, a lane per agent inside the open turn: `main`'s lane stands in for the bar, the agents'
  lanes for the `agents` group, the bar's names stay under them. A turn with no subagent has the bar. (2026-12-16,
  turn lanes) Offered beside it: a pane of their own, as the diff's, with longer lanes and whole names, for one more
  press (not built).
  ~~Its agents as a group, each with spend, status and handoff (0.4).~~
- Subagents the costliest first, each under the one that started it, with the tokens of all their requests (with a
  key, the engine's dollars). (2026-12-16, turn lanes)
- A name never touches its lane: the last cell of its field stays blank. A lane with anything painted shows at least
  one cell. (2026-12-16, the owner's rulings on the plan)
- The builder's calls the owner accepted: lanes kept for the latest 10 turns; while a turn runs its agents in order of
  start, so rows do not trade places under a press; the scale's marks at 10 s, 30 s, 1 m, 2 m, 5 m, 10 m, 30 m, 1 h,
  2 h and on, six cells between two. (2026-12-16)
- The lanes run to the end of the turn's last agent, not cut at the turn's: most agents run in the background and
  outlive their turn. (2026-12-16, the owner's decision on the review's figures) ~~Cut at the turn's end.~~
- A subagent started by another is in that one's turn, under it, even when the next turn has begun. (2026-12-16, from
  the review, by the owner's "under the one that started them")
- The agents stay in order of start until the turn and all its agents have ended, since an agent in the background
  goes on after its turn. (2026-12-16, the builder's change after the final review)
- The time as a bar filling the row, its parts named beneath: wait, think, write, tools, you, hooks (from 5%), in
  place of its two lines of text. (2026-12-16) ~~Model, tools, you and hooks on one line, think and write on another
  (0.5, option a).~~
- The `requests` row says the share of the turn's prompts read from cache. (2026-12-16)
- 30 turns kept; `earlier` carries what is not listed so the column adds up. (0.4)

## Agent rows

loopscope's part on Claude Code's own row for each subagent: the call running, for how long, stuck, over limit,
spend with a key.
- Running subagents live there, not in a tree in the pane. (0.4) The owner calls this list "the drawer". (0.5)

## Band

One row above the prompt, only while a running loop is stuck, with a button to the pane. (0.2)

## Footer

Off by default (`footer = true`). Model, ctx, 5h, 7d, `~$` with a key, cache, the session's time, a stuck loop last.
- `┃` on a window's bar, where its use would be if it were even over its time. (2026-12-17, from Limits)
- When a window will be full, in its box, only where that comes before its reset. (2026-12-16, in place of Limits)
- The session's time, whole, from the engine's own start. (2026-12-16)
  ~~tt · ttu · ot: main thread's think, tool and output time since the session began (0.5).~~
- Each reset beside its window. (0.7) ~~Both resets in one box (0.4.1).~~
- The first four are always model, ctx, 5h, 7d; the stuck alert last. (0.4.2; 0.4.1's alerts-first rejected)

## Notifications

On by default: one when a loop gets stuck, one when an agent passes its limit. Not for waits: Claude Code notifies
its own prompts. (0.4)

## Stall and churn detection

- Stuck: the same call or error 3× in a row in one agent; Bash's description ignored; `sleep` is polling. (0.2/0.3)
- An Edit failing on its input three times in a row (the text not found) is stuck too, now that such a call is heard.
  (2026-12-16, the coordinator's call)
- `↻` re-read 3× with no edit between, or one file edited 5×; counted anew after a compaction. (0.3)
