# loopscope: a turn's agents as lanes, with what each spent

Status: owner's decisions of 2026-12-16, taken in conversation on the samples of the
[research](../../research/2026-12-16-kozmos-and-kilimcinin.md). Built, not released. Last of three, after
[failures and stations](2026-12-16-loopscope-failures-and-stations-design.md).

## Decisions (owner, 2026-12-16)

1. **Lanes per agent inside the open turn**, only in a turn with subagents. Offered beside it: a pane of their own, as
   the diff's, with longer lanes and whole names, for one more press.
2. **Subagents the costliest first, under the one that started them**, with the tokens of all their requests.

Running subagents stay on Claude Code's own rows, as decided in 0.4: this is the record of a turn, opened by a press,
not a tree of what runs now.

What follows is the builder's side, proposed here; what the owner has not seen is marked *(call)*.

## Design

```text
  ▶ 7  fix the auth tests        4m12s  412k in · 3.1k out
               0      1m     2m     3m     4m
    main       ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    reviewer          ━━━━━━━━━                210k  1m20s
    └ Explore           ━                       38k   9.0s
    Explore           ━━━✗                      96k    42s
    wait 14s  think 52s  write 32s  tools 1m41s  you 48s
    requests (9)  91% cached
    calls (14)
```

In a turn with subagents `main`'s lane stands in for the time bar, and the lanes for the `agents` group. The names of
the parts stay under them, as the lanes' legend. A turn with no subagent has the bar.

### What a lane is

A cell is **what the agent was doing at that instant**: waiting for the model, thinking, writing, calling, waiting on
you, or nothing (blank). Colors as the bar's. Sampling, not the longest thing in the cell, so that each kind keeps its
share over a lane however long the turn; what is shorter than a cell mostly does not show. A failed call is the
exception: `✗`, in `error`, always shows in the cell it ended in. A lane on which something was painted shows at least
one cell: a 9 s agent in a long turn is not drawn as one that did nothing.

### The record

Only 40 requests and 120 calls are kept, so a long turn needs a record of its own, small, since every write of the state
carries all of it:

- `TurnRow.lanes`: `{ stepMs, rows: { agentId?, samples: string }[] }` (none for `main`), a character a sample, one
  sample each `stepMs` from the turn's start. It begins at 1 s. Past 120 samples every other one is dropped and
  `stepMs` doubles; a `✗` in a dropped one moves to the one kept before it. A failure is a mark on its sample, which
  keeps its kind, so the cells beside the `✗` have no hole. So 120 characters a lane at most, whatever the turn lasts.
- `main` and the first 12 agents of the turn. One past them has its row with its figures and no lane.
- Kept for the latest 10 turns *(call)*: every write would carry 30 turns of them otherwise. An older turn with
  subagents has the bar, and its agents as rows with their figures and no lane.
- One pure function paints a span on a lane: the samples whose instant falls in it. Where two overlap, the stronger
  stays: you, calling, then the model's.

**Fed from what is already heard**. A subagent's lane is in the turn that started it, whatever turn its later requests
begin in; one resumed starts over in its new turn, as its row does:

- A request, when it ends: its phases with their real times. `closePhase` sees each begin and end; the hook keeps them
  in a local list until then. Writing a tool call counts as writing, as in the bar.
- A call, when it ends: its run as calling; the wait for a person's answer, approved or refused, as you; `✗` at its end
  if it failed.
- Time in hooks is left blank.
- What an agent does after the turn's end (one in the background) is painted too; `main`'s lane stops at the turn's end.

**While the turn runs**, what has not ended is painted on a copy at each drawing: a running call from its start, a
request as the phase it is in (`MAX_LIVE` goes from 6 to 16, or a lane of many side by side would miss its own). The
request's earlier phases come when it ends.

### Rows

- From 56 columns: the name in 11 cells, the lane, then tokens and time. Narrower: the name in 9, and the lane alone.
  Names are cut at their end, and the last cell of their field stays blank: none touches its lane.
- **Tokens** are all the requests' input, cache and output (`Activity.loops`), the measure the turn's own row has.
  Today's row has the engine's count, the latest request's input and all its output, which understates a long run.
  With a key, the engine's dollars, as now. The details keep the engine's count,
  the one the agent limit reads. An agent whose loop is no longer kept has no figure and comes last.
- **Order** *(call)*: the costliest first once the turn has ended; while it runs, by start, or rows would trade places
  under a press. A subagent started by another one of the same turn (`parentAgentId`) follows it, `└` before its name,
  two cells further in for each level, three levels at most.
- A press opens what an agent's row opens today, its description first, as the lane leaves no room for it; the path stays
  `turn:7/agents/<agent's id>`.
- A still running agent has its time not dim; one that failed, was stopped or refused has its icon before its name.
- Eight rows, then `… N more`, as any group. The session keeps 30 agents: one past them is counted in `… N not kept`,
  as now, and its lane goes with it. A refused one has its row and no lane.
- **Scale**: from the turn's start to its end, or its last agent's when later; to `now` while either runs. Marks at the smallest of 10 s, 30 s, 1 m, 2 m, 5 m, 10 m, 30 m,
  1 h, 2 h, and on, that leaves six cells between two. A mark that does not fit whole is left out.

## State

`TurnRow.lanes`. The shape's tag moves on.

## Accepted limits, for `known-issues.md`

- An agent's tokens are its whole life's: one that goes on into the next turn, or is resumed, shows more than it spent
  in this turn.
- After 30 minutes a lane's cell at 60 columns is about a minute.
- What a request did before its present phase shows only once it ends.

## Checks

Tests first. At least: painting a span on each side of a sample's instant; a record past 120, 240 and 480 samples,
with a `✗` in a dropped one; overlapping calls; a turn of the sample above drawn at 60 and 36 columns, every row
exactly as wide as the pane; a running turn with a running subagent; a subagent of a subagent; more than 8 and more
than 12; a turn past the latest 10; a turn with none, which has the bar; an agent going on after the turn; the state's
size after a turn of an hour with 12 agents.

Then live in tmux: a turn with two subagents side by side, one with a failing call, seen while it runs and after.

## Agents in the background (review, 2026-12-16)

"Cut at the turn's end", as The record first had it, was the builder's proposal, written as if agents mostly end inside their
turn. On this machine's sessions since 2026-12-01 they mostly do not: of 475 Agent calls that did not say how to run and
did not fail, 367 ran in the background (the share varies by version; 2.1.347 and 2.1.348 ran most in the foreground).
Of 358 background agents measured, 311 were still at work when their turn ended, a median of 20 s after they started.
So most lanes would be a sliver. The owner decided: a turn's lanes run to its last agent's end.

## As built

2026-12-16, in the worktree `../loopscope-limits-and-bars` on top of failures and stations and the review of specs 1
and 2, not committed. `claude plugin test .`: 220 pass (191 before; 218 before the final review); `claude plugin validate . --profile
directory`: passed, its output as before.

**The record** (`hooks/lanes.ts`, pure, as `limits.ts` and `failures.ts` are):
- A sample is a character: ` wtocy` for nothing, wait, think, write, calling, you; upper case (`x` on nothing) for a
  failure that ended in it.
- `paintSpan` paints the samples whose instant (the turn's start plus `i` steps) falls in the span, cut to the turn.
  It halves first when the span's end needs more than 120 samples.
- `markFailure` marks the sample whose span holds the failure's end; one outside the turn marks nothing.
- `laneCells`: a cell is the sample at its start; a failure shows in the cell its sample's instant falls in; a painted
  lane shows at least one cell.
- `scaleMarks` as specified.
- A record with a step not above zero, or not finite, is left as it is: no write could have made it.

**Fed** (`hooks/register.tsx`), in writes already made:
- `turn.start` gives the new turn its lanes, step 1 s, `main`'s row. A turn ten back loses its lanes at the next start.
- `agent.spawn` adds an agent's lane, the first 12 of a turn. A fork started with no tool call (`toolUseId` empty) has
  none.
- A request: `turn.step` keeps the spans `closePhase` returns, and paints them in the update that records the request.
- A call: `endTool` paints it in the update that ends it. `you` from its start to `ranAt` when a person was asked (to
  its end if refused), calling from `ranAt` to its end, `✗` at its end when it failed. The time a call waits on auto
  mode or on a hook is blank: it is neither its run nor a person's answer.
- **No new write.** A test pins a turn's writes at 20, with lanes as without (measured before building); mounting and
  remounting a running turn writes nothing.
- **If painting threw**, `onLane` returns the state unpainted, so the request's or call's count stands. Test: a
  `state.set` hook corrupts every write's lanes as it passes; the call still ends `ok`, its turn's requests and tool
  time counted. It fails without the catch.

**While the turn runs** (`liveLanes`), on a copy at each drawing, never written: each live request from its phase's
start, in its phase; each running call from `ranAt` (else its start) as calling, or as you while a prompt waits on it.
`MAX_LIVE` is 16.

**Rows** (`laneRows`, `turnAgents`):
- As specified. The scale and `main`'s lane are one row of two lines, so they are kept or cut together.
- The figure and time columns are as wide as every agent of the turn needs, the rows not drawn too: opening a ninth
  moves no lane.
- The agents' `└` level is three at most; a deeper one is drawn at the third.
- Details: `task` first, then as before, with `engine` after `requests` when the engine's count is known.
- The `agents (N)` group is gone; its path `turn:N/agents/<toolUseId>` stays.

**Departures:**
- **Pressing an open agent closes it and leaves the turn open.** Without a group, the press went to the agent's
  parent path, `turn:N/agents`, which no row has. The turn stayed open, but the next press on it set `turn:N`, which
  draws the same: a dead press. `Row.closedTo` names where a press of an open row goes back to; an agent's is its
  turn. Found while building, test first.
- **The painting guard** above, so a throw costs no count.
- **Test time:** the suite went from 105.8 s to 95.3 s. The height sweeps take 36 columns at even heights, 56 at odd
  and 60 at every one (20.2 s to 14.3 s); they still catch a `fitRows` mutant. Stubs wait by the mock clock's `sleep`
  and the test advances it from outside. One sweep was added: a turn's lanes open, an agent pressed, 14 to 40 rows
  (1.7 s).
- **Colours** are tested run by run. Six mutants fail the tests: think and write swapped, calling and you swapped,
  wait and think swapped, `✗` not in `error`, an ask painted as calling, a failure not drawn.
- **The reference's sample** is the tests' output with the pressable rows one cell to the right, as the terminal
  draws them.
- Every row the plan wrote matched the code's rule while building. The final review showed two of the plan's pure
  rows wrong against the owner's "at least one cell": see below.

**Seen live** (haiku, Claude Code 2.1.350, a scratch folder, the pane at 60 and 36 columns by dragging its edge):
- The prompt asked for two subagents side by side, one to edit with a text not in the file and run a failing test.
  Claude Code ran both in the background (`Async agent launched`), though the calls did not ask for it. The turn ended
  at 8.0 s, 3 s after they started.
- At 60, one agent still running: the scale `0` (no mark under 10 s), `main`'s lane in the bar's colours, two
  `general-p…` rows with lanes in `main`'s column, the costliest first, `138k  8.6s` dim, ` 37k` dim and ` 16s` plain
  while it ran. After: both `138k`, `8.6s` and `29s`. This run came before the final review's fixes: with them, the
  rows stay in order of start while an agent runs.
- At 36, after: `general…`, the lane alone, the bar's names over two lines.
- The lanes against the session's transcript, sample by sample at 1 s. `main`: blank at 0 s (its request began at
  0.27 s), wait, wait, think, write, then blank at 5 s, between its requests, while auto mode checked its two Agent
  calls, then wait, wait. The agents: wait and think at 6 and 7 s, cut at 8.0. All agree.
- Permissions: `✗ failed (2)  2 kinds`, `✗ Edit  String to replace not found in fi… ×1`, which opened to
  `✗ general-purpose: Edit lanes-live/calc.py  auto`: a subagent's input error, drawn as failed and as the subagent's.

**Not seen live:** a `✗` on a lane (both failures came after the turn's end); a running turn's lanes; 36 columns
while an agent runs; `you` on a lane; a subagent of a subagent; more than 8 agents; the two fixes below (rows by start
in an ended turn while an agent runs; a short agent keeping its one cell).

**After the final review** (a fresh reviewer, read-only; nothing Critical):
- **A short agent's lane went blank.** A span that holds no sample's instant painted nothing. So did a halving that
  dropped every painted sample: a 9 s agent painted at 1 s was blank once its turn reached 20 minutes. That broke the
  owner's "at least one cell". Now, on a lane with nothing else, such a span takes the sample it falls in, and a
  halving that would blank a painted lane keeps its first painted sample. A lane with anything else keeps the
  sampling. The plan's pure expectations for a span between two instants were on a blank lane, where they drew
  nothing (`' '` and `'  '`); against the owner's ruling, the spec wins: there they are now `'c'` and `' c'`, and the
  plan's values hold on a lane with something else. Narrower than the reviewer's proposal, which would fill any
  blank sample a short span falls in.
- **Rows traded places in an ended turn whose agents still ran**, the state the live run met. The
  costliest first now waits until the turn and all its agents have ended; until then, by start. This widens the
  builder's call the owner accepted ("by start while it runs"), for the spec's own reason.
- Deferred, minor: while a second prompt waits, an approved call still running draws as `you` from its start
  (known-issues says so); `main`'s first sample is always blank, since its first request starts after the turn does;
  the figure and time columns widen with their values, shortening the lanes by a cell while agents run; a test's regex
  accepts a negative time.

**After the coordinator's review** (2026-12-16, the owner's decision above; built by the coordinator):
- `onLane` gives the turn's end as a bound to `main`'s row alone. `liveLanes` paints an ended turn's agents that still
  run. `laneRows` takes the latest of the turn's end and its agents' ends as the span. No new write.
- A wait that begins in the turn's first second counts from its start, so `main`'s first cell is no longer always
  blank (the minor deferred above).
- Seen live (haiku, 60 columns): a 7.1 s turn with two agents in the background, one whose `ls` failed. While one ran
  and after both ended: the lanes past the turn's end, `✗` in its place in `error`, `main` from the first cell, the
  scale to the last agent's end, the costliest first once both had ended.
- The statements above on lanes cut at the turn's end describe the build before this.

**After the independent review** (2026-12-16; its five probes are in the tests, 227 pass):
- A lane and its row are known by the agent's id, not by its tool call's. A workflow's agents share one call, so one's
  work was painted on another's lane, and their rows, as two forks', were two buttons with one key. A fork started
  with no tool call now has a lane like the others.
- A subagent started by one in the background once the next turn had begun went to that turn, at the top level. It is
  now in its parent's turn, under it.
- Two guards that had no test have one: `main` is not painted past its turn's end, as recorded or as drawn.
