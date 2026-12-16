# loopscope: a turn's agents as lanes, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In an open turn that had subagents, a lane per agent over the turn's time (`main` in place of the time
bar), each agent with the tokens of all its requests, the costliest first, under the agent that started it.

**Architecture:** The record (`TurnRow.lanes`: a step and a string of samples per lane), the painting of a span and
the halving are pure, in a new `hooks/lanes.ts`, as `limits.ts` and `failures.ts` are. The record is painted inside
the writes the mod already makes: at a request's end (`turn.step`, from the phases `closePhase` closes) and at a
call's end (`endTool`). While the turn runs, what has not ended is painted on a copy at each drawing, never written.
`turnChildren` draws the lanes in place of the bar and of the `agents` group.

**Tech Stack:** TypeScript hooks module (`hooks/register.tsx`), the `claude-code/testing` kit, `claude plugin test`.

**Spec:** `docs/superpowers/specs/2026-12-16-loopscope-turn-lanes-design.md`, with the owner's rulings of 2026-12-16.

**Where:** the worktree `../loopscope-limits-and-bars`, on top of spec 2 as built and its fixes, not committed. The
worktree is moving, so this plan names functions and tests, not lines. **[spec 2]** marks a step whose code spec 2
also changed. Of what spec 2 changed, this plan touches `endTool`, the shape tag, `MAX_LIVE` and `groupItems`'
callers. It leaves `toolEndOf`, `addCall`, `fitRows` (its new callers in Stations and Permissions too) and the View's
limits field as they are.

## Global Constraints

- Visibility only: no new hook, no hook on `tool.call`, `tool.run` or `classic.PreToolUse`; every hook returns what
  `next(e)` answered. No network, no transcript file, no history, no program run, no dependency.
- Theme keys only (`claude`, `success`, `warning`, `error`, `suggestion`, dim), text only. A lane's cells are `━` in
  the bar's colours (`TIME_PARTS`), a failure `✗` in `error`.
- No new write: lanes ride the writes of `recordStep` and `endTool`; the running copy is never written.
- State shape tag moves once, from what spec 2 left: `activity-16` → `activity-17` (Task 2); the tests' `seed` follows.
- No commit, tag, version bump or release. The owner's uncommitted files in the main copy are never stashed, cleaned,
  reset or checked out.
- Docs rule: `docs/features.md`, `docs/known-issues.md`, `docs/reference.md`, the README's Turns bullet, the spec's
  "As built".
- Checks: `claude plugin test .` (all pass) and `claude plugin validate . --profile directory`.

## What the code already gives

- **A request's phases.** `turn.step` reads the clock at its start (`live.startedAt`), before each chunk of a new
  phase and at the stream's end; `closePhase` sees each phase's start (`phaseSince`) and end. Missing: a list of them
  until the request ends. A request stopped early (Esc, an error) leaves through `finally` and never reaches
  `recordStep`: it is in neither the bar nor a lane, as today.
- **A call.** Every end goes through `endTool`:
  - the classic events (`toolEndOf`);
  - a refusal at `tool.check`;
  - an end unheard (`endOpenTools`);
  - since spec 2, an input error from `PostToolBatch` (`isInputError`, no run).
  `startedAt` is the check's start. `ranAt` is the allow at `tool.check` or `tool.judge`, else the end less the
  engine's `duration_ms`. A call a person approved has no `ranAt` until it ends; one ended unheard may have none.
- **An agent.** `agent.spawn` resolves once the subagent has started, so its `AgentRow` (turn, `toolUseId`,
  `parentAgentId`) is written before its requests and calls end. Its later requests carry the turn running then
  (`StepRow.turn`): the lane is found through the `AgentRow`, never through that.
- **`Activity.loops`** keeps 40 loops in order of first request, forked skills too (no `AgentRow`); `agents` keeps
  30 by spawn. So a recent turn's agents have their loop. One resumed long after loses its loop to 40 newer ones,
  and `withLoop` then counts it again from zero: an understated figure, not a missing one (as today).
- **`MAX_LIVE`, its readers.**
  - `sessionState` and Now's `model` row read the main thread's last live step.
  - Now's `agents` station lists live agents with no row of their own, at most `cap` rows.
  - The footer's model, and `ownRow` through `sessionState`.
  The cap is applied at a request's start in `turn.step`. A step it dropped is never put back, and its flushes write
  the state unchanged. At 16 nothing changes below 7 requests at once; past them, main's phase and the agents' rows
  stop vanishing. A live step is about 300 bytes: 16 of them 5 KB, only while 16 stream.
- **Size, measured** (node 24, a full state at every cap):
  - 110 KB with 80-character call summaries, 220 KB with 1000;
  - lanes for 10 turns of 13 rows of 120 samples add 23 KB, and 0.2 ms to a `JSON.stringify`; 30 turns would be 70 KB;
  - one turn of an hour with 12 agents: 2.2 KB.
  The engine's own cost per write was not measured (no live run).

## Review Focus

- A turn shorter than its lane's cells (under ~30 s): a failure shows `✗` once, and the cells beside it that share
  its sample draw its kind, no hole. (Task 1 test)
- A background agent whose request or call ends after its turn ended, or whose next request starts in a later turn:
  nothing is painted past the end, the record never grows past the turn's length, and the later turn has no lane
  for it. (Task 2 test)
- A pane too short for the open turn with an agent row open: that row and its details stay, the scale stays with
  `main`, the cut is marked `…`, no line past the pane. (Task 3 test)
- A name of wide characters three levels in, at 36 columns: cut by cells, its field's last cell blank, every row
  exactly the pane's width. (Task 3 test)
- A running turn just begun (0 ms long): the scale is `0`, no division by zero, the lanes blank. (Task 4 test)

---

### Task 1: The record, pure (`hooks/lanes.ts`)

**Files:**
- Create: `hooks/lanes.ts`
- Modify: `types/index.d.ts` (`TurnLanes`)
- Test: `tests/loopscope.test.tsx`

**Interfaces:**
- Produces, in `types/index.d.ts`: `export type TurnLanes = { stepMs: number; rows: { toolUseId?: string; samples: string }[] }`
  (row 0 is `main`, with no `toolUseId`; a sample a character, sample `i` the instant `startedAt + i × stepMs`).
- Produces, in `hooks/lanes.ts`:
  - `MAX_SAMPLES = 120`, `FIRST_STEP_MS = 1000`
  - `type LaneKind = 'w' | 't' | 'o' | 'c' | 'y'` (wait, think, write, calling, you)
  - `type TurnBounds = { startedAt: number; endsAt?: number }`
  - `paintSpan(lanes: TurnLanes, row: number, turn: TurnBounds, from: number, to: number, kind: LaneKind): TurnLanes`
  - `markFailure(lanes: TurnLanes, row: number, turn: TurnBounds, at: number): TurnLanes`
  - `laneCells(samples: string, stepMs: number, spanMs: number, width: number): string` (a character a cell: `' '`
    or a `LaneKind`, `'x'` for a failure)
  - `scaleMarks(spanMs: number, width: number): string` (exactly `width` characters)

**Decisions:**
- **A sample** is its kind in `' wtocy'` (nothing, then weakest to strongest), or the same kind in `'xWTOCY'` when a
  failure ended in it (`x`: a failure on nothing). A failure is a mark on its sample, not a kind. Stored as a kind it
  would erase the sample, and cells sharing the sample but not its instant would draw a hole (`━✗ ━`).
- **`paintSpan`:** cut to `[max(from, startedAt), min(to, endsAt))`; empty → unchanged. While
  `ceil((to − startedAt) / stepMs) > MAX_SAMPLES`, halve. The row is padded with `' '` to that length; each sample
  whose instant falls in the span takes the stronger of its kind and `kind`, and keeps its failure.
- **`markFailure`:** unchanged when `at < startedAt` or `at ≥ endsAt`. While `floor((at − startedAt) / stepMs) + 1 >
  MAX_SAMPLES`, halve. That sample keeps its kind and takes the failure.
- **Halving:** `stepMs × 2`; in every row, sample `j` is old `2j`, with a failure when old `2j` or `2j + 1` had one.
  So a failure lands in the sample whose span holds its instant, where a mark made after the halving would land.
- **`laneCells`**, with `span = max(1, spanMs)`. Cell `c` covers `[c × span / width, (c + 1) × span / width)` from
  the turn's start.
  - It is `x` when a sample whose instant falls in it has a failure.
  - Else it is the kind of the sample at its start instant (`floor(cellStart / stepMs)`), `' '` past the row's end.
  - **At least one cell:** when every cell is `' '` and a sample is painted, the first painted sample `i` draws its
    kind in the cell its instant falls in, `min(width − 1, floor(i × stepMs × width / span))`. The `✗` rule and the
    other cells are unchanged.
- **`scaleMarks`:** with `span = max(1, spanMs)`, the interval is the first of 10 s, 30 s, 1 m, 2 m, 5 m, 10 m, 30 m,
  1 h, 2 h, then doubling (4 h, 8 h, …), with `interval × width / span ≥ 7`. Marks at each multiple of it, at cell
  `floor(multiple × width / span)`, while that cell is inside. Label `0`, else its hours, minutes and seconds, each
  when not zero (`4m`, `1m30s`, `1h30m`). A label that would pass `width` is left out.

- [ ] **Step 1: Write the failing tests** (`T = { startedAt: 0 }`, `one = { stepMs: 1000, rows: [{ samples: '' }] }`).
  - `pure: a span paints the samples whose instant falls in it`: on `one`, `[999, 1000)` → `' '`,
    `[1000, 1001)` → `' c'`, `[1001, 2000)` → `'  '`, `[1001, 2001)` → `'  c'`; `markFailure` at 999 → `'x'`,
    at 1000 → `' x'`.
  - `pure: where spans overlap the stronger stays, and a failure is marked on top`: `c [0, 5000)`, `o [2000, 4000)`,
    `y [1000, 3000)`, in that order and reversed → `'cyycc'`; two calls `c [0, 5000)`, `c [2000, 8000)` and a failure
    at 5000 → `'cccccCcc'`.
  - `pure: past 120 samples the step doubles, and a failure moves to the sample kept before it`:
    - rows main and `tu-a`; `tu-a` gets `c [0, 10_000)` and a failure at 7500 → `'cccccccCcc'`;
    - then main gets `o` on the second before each of 120_000, 121_000, 241_000 and 481_000. That gives:

      | step | `tu-a` | main |
      |---|---|---|
      | 1000 | `'cccccccCcc'` | 120 samples |
      | 2000 | `'cccCc'` | 61 |
      | 4000 | `'cCc'` | 61 |
      | 8000 | `'Cc'` | 61 |

    - at each step, the failure's index is `floor(7500 / stepMs)`.
  - `pure: painting after a halving lands where painting before it would`: `w [0, 30_500)`, `t [30_500, 61_000)`,
    `o [61_000, 119_000)`, a failure at 45_300, then `c [119_000, 200_000)`; and the same with `c` painted first. Both
    give step 2000 and the same samples.
  - `pure: what goes on after the turn's end is cut`: `{ startedAt: 0, endsAt: 1500 }`, rows `['w', tu-bg '']`;
    `w [0, 1500)`, `t [1500, 3500)` and a failure at 4000 on `tu-bg` → rows `['w', 'ww']`, step 1000.
  - `pure: a cell is the sample at its start, and a failure shows once with no hole`:
    - `laneCells('cccccCcccc', 1000, 10_000, 30)` → 15 `c`, `x`, 14 `c`;
    - `laneCells(' '.repeat(13) + 'c'.repeat(8) + 'C' + 'c', 4000, 252_000, 30)` → 7 spaces, `ccc`, `x`, 19 spaces.
  - `pure: a lane with something painted shows at least one cell`:
    - `laneCells(' '.repeat(19) + 'c', 4000, 252_000, 21)` → 6 spaces, `c`, 14 spaces (sampling alone gives 21
      spaces);
    - the same at 30 → 9 spaces, `c`, 20 spaces;
    - `laneCells(' '.repeat(18) + 'cc', 4000, 252_000, 21)` → 6 spaces, `c`, 14 spaces, by sampling alone;
    - `laneCells('', 4000, 252_000, 21)` and `laneCells('   ', 4000, 252_000, 21)` → 21 spaces.
  - `pure: the scale's marks`:
    - `scaleMarks(252_000, 30)` → `'0      1m     2m     3m     4m'`;
    - `(252_000, 21)` → `'0         2m         '`;
    - `(252_000, 23)` → `'0         2m         4m'`;
    - `(128_000, 30)` → `'0      30s    1m     1m30s  2m'`;
    - `(43_000, 30)` → `'0' + 19 spaces + '30s' + 7 spaces`;
    - `(5_000, 30)` and `(0, 30)` → `'0'` and 29 spaces;
    - `(32_400_000, 30)` → `'0            4h           8h  '`.
  - `pure: an hour of thirteen lanes stays small`: 13 rows (12 with a 30-character `toolUseId`), each minute for an
    hour `w` 20 s, `t` 15 s, `c` 25 s, a failure in some → step 32_000, no row past 120 samples,
    `JSON.stringify(lanes).length` ≤ 2_300 (2229 measured).
- [ ] **Step 2: Run** `claude plugin test .`. Expected: cannot import `../hooks/lanes`.
- [ ] **Step 3: Implement** `hooks/lanes.ts`. **Step 4: Run.** Expected: all pass.

### Task 2: The record, fed from what is heard

**Files:**
- Modify: `types/index.d.ts` (`TurnRow.lanes?: TurnLanes`: the turn's lanes, kept for the latest 10 turns)
- Modify: `hooks/register.tsx`:
  - the shape tag **[spec 2: `activity-16`]** → `activity-17`;
  - `MAX_LANE_AGENTS = 12`, `MAX_LANE_TURNS = 10`;
  - `turn.start` **[spec 2]**: the new turn gets `lanes: { stepMs: FIRST_STEP_MS, rows: [{ samples: '' }] }`; every
    turn with `turn ≤ new − MAX_LANE_TURNS` loses its `lanes`;
  - `agent.spawn` **[spec 2]**, in the same `withTurn` that counts the agent, adds a row `{ toolUseId, samples: '' }`
    when:
    - the spawn was not refused (`row.agentId !== undefined`);
    - it has a tool call (`toolUseId !== ''`);
    - the turn's `lanes` has fewer than `1 + MAX_LANE_AGENTS` rows;
  - `closePhase` returns `PhaseSpan = { phase: Phase; from: number; to: number }`;
  - `turn.step` **[spec 2]**: `const spans: PhaseSpan[] = []`, pushed by both of its `closePhase` calls; its
    `recordStep` update becomes `a => paintRequest(recordStep(a, row, usage != null), row, spans)`;
  - `isPersonAsk(t)`: `isPersonApproval` without its `ranAt`; `isPersonApproval` becomes
    `t.ranAt !== undefined && isPersonAsk(t)`;
  - `endTool` **[spec 2]**: `ended` goes through `paintCall(ended, done, now)` before the early return for a
    subagent's call or one with no `ranAt`. Spec 2's `ran = withStation(ended, …)` then takes the painted value.
    Every call is painted, a subagent's, a refusal and an input error included.
- Test: `tests/loopscope.test.tsx` (the `seed` helper's tag **[spec 2: `activity-16`]**)

**Interfaces:**
- Consumes: Task 1's `paintSpan`, `markFailure`, `FIRST_STEP_MS`.
- Produces, in `hooks/register.tsx`:
  - `laneAt(a: Activity, agentId: string | undefined, turn: number): { turn: number; toolUseId?: string } | undefined`
    (main: `{ turn }`; an agent: its `AgentRow`'s `turn` and `toolUseId`; no row: undefined);
  - `onLane(a: Activity, agentId: string | undefined, turn: number, paint: (lanes: TurnLanes, row: number, bounds: TurnBounds) => TurnLanes): Activity`
    (`a` unchanged with no lane; bounds `{ startedAt, endsAt: startedAt + durationMs }`, no `endsAt` while it runs);
  - `paintRequest(a: Activity, row: StepRow, spans: readonly PhaseSpan[]): Activity` (waiting `w`, thinking `t`,
    writing and calling `o`);
  - `paintCall(a: Activity, t: ToolRow, endedAt: number): Activity`:
    - `y` over `[startedAt, ranAt ?? endedAt)` when `isPersonAsk(t)`;
    - `c` over `[ranAt, endedAt)` when it has a `ranAt`;
    - a failure at `endedAt` when `status` is `err`.

**Decisions:**
- **`you` is a person's ask, approved or refused,** from the call's start to its run, or to its end when it never
  ran. It is one predicate, and the lane agrees with the bar's `you`, which counts a refusal's wait too.
- **No tool call, no lane.** A spawn with an empty `tool_use_id` (a fork from `/fork`) gets no lane: two in one turn
  would share a key.

- [ ] **Step 1: Write the failing tests**, driven by events.
  - `a turn's lane is painted from what is heard: phases, your approval, the run, a failure`:
    - `turn.step` beneath: index 0 waits 1500, thinks 2000, writes 1000; index 1 waits 1000, writes 1000.
      `tool.check` beneath: `ask` for `rm -rf build`, `allow` otherwise.
    - Sequence: `turn.start`; step 0; `tool.check` of `rm -rf build`, `approver: 'person'`; 5 s later
      `PostToolUse` with `duration_ms: 2000`; `tool.check` of `npm test`; 1.2 s later `PostToolUseFailure` with
      `duration_ms: 1200`; step 1; `turn.complete`.
    - Expected: `turns[0].lanes` is `{ stepMs: 1000, rows: [{ samples: 'wwttoyyyccCwo' }] }`.
  - `a subagent's lane is in the turn that started it, cut at that turn's end`:
    - `turn.start` t1; spawn `tu-bg` (background) answering `agent-bg`.
    - At once a `tool.check` of the agent's `npm test` (`agentId: 'agent-bg'`), and 1.2 s later its
      `PostToolUseFailure` (`agent_id`, `duration_ms: 1200`).
    - Then the agent's request index 0: one `stream.next()` (its wait, 1.5 s), `turn.complete` t1, then the rest of
      its stream.
    - Then `turn.start` t2 and the agent's request index 1.
    - Expected:
      - turn 1 ends at 2.7 s;
      - its rows are `[{ samples: '' }, { toolUseId: 'tu-bg', samples: 'cCw' }]`: the call over 0 s and 1 s, its
        failure at 1.2 s, the wait at 2 s, and the think and write past the end cut;
      - turn 2's rows are `[{ samples: '' }]`.
  - `the first twelve agents of a turn have a lane, and only the latest ten turns keep theirs`:
    - 14 spawns in turn 1, `tu-1` … `tu-14`, then one refused (`deny`):
      13 rows, the last `tu-12`, neither `tu-13` nor the refused one.
    - Then ten more `turn.start`s: turn 1 has no `lanes`; turns 2–11 have them.
- [ ] **Step 2: Run.** Expected: `lanes` undefined.
- [ ] **Step 3: Implement**; `seed` to `activity-17`. **Step 4: Run.** Expected: all pass; the existing tests unchanged.

### Task 3: The lanes drawn

**Files:**
- Modify: `hooks/register.tsx`:
  - `turnChildren`;
  - `agentItem`;
  - new `turnAgents`, `laneRows`, `laneSegs`;
  - `LANE_NAME_CELLS = 11`, `LANE_NAME_CELLS_NARROW = 9`, `MIN_COLUMNS_FOR_LANE_FIGURES = 56`, `MAX_LANE_LEVELS = 3`.
- Test: `tests/loopscope.test.tsx` (new tests; four tests change)

**Interfaces:**
- Consumes: Task 1's `laneCells`, `scaleMarks`; `TurnRow.lanes`.
- Produces:
  - `turnAgents(v: View, t: TurnRow): { ag: AgentRow; level: number }[]`;
  - `laneRows(v: View, t: TurnRow, lanes: TurnLanes | undefined): { head?: Row; agents: Row[] }`:
    - `head` is the scale row, only with `lanes`;
    - `agents` has already been through `groupItems`;
    - `turnChildren` passes `liveLanes(v, t)` (Task 4) for a running turn, `t.lanes` otherwise;
    - widths come from `v.width` and `v.isFramed`.
  - `laneSegs(cells: string): Line`;
  - `agentItem(v: View, ag: AgentRow, key: string, line: Line, right: Line): Row` (its own line and right go: its
    one caller is `laneRows`).
  - `fitRows` and `groupItems` are not changed **[spec 2: `groupItems` takes `kept`; its default holds]**.

**Decisions:**
- **What a turn draws:**
  - with no agent (`t.agents === 0`): today's rows;
  - with agents and `t.lanes`: the scale row, the agent rows, then the bar's names, with no bar;
  - with agents and no `lanes` (past the latest 10, or a seeded state): the bar, its names, then the agent rows with
    a blank lane.

  The `agents (N)` group goes everywhere, so a turn's agents look the same with or without lanes. The other groups
  follow as today.
- **Widths:** `inner = width − (isFramed ? 4 : 2)`.
  - From 56 columns: a name field of `LANE_NAME_CELLS`, and figures.
  - Narrower: a field of `LANE_NAME_CELLS_NARROW`, and no figures.
  - The name is `fit` to the field less one cell, then padded: the field's last cell is always blank, and a name
    never touches its lane.
  - Figures: the agent's figure padded at its left to the widest among the turn's agent rows, two spaces, then its
    time padded the same way. The widest is taken over all of them, not only the eight drawn, so opening a row past
    eight does not move the lanes. No figure in any row → no figure column.
  - Lane cells: `inner − cells(GROUP) − field − (figures ? figuresWidth + 2 : 0)`, the same for every row of the turn.
- **The scale row:**
  - `line: [seg(GROUP + ' '.repeat(field)), dim(scaleMarks(span, lane))]`;
  - its one note is `main`'s lane, `[seg(GROUP), seg('main'.padEnd(field)), ...laneSegs(…)]`, so `fitRows` keeps or
    cuts the two together and never keeps the scale over no lane;
  - `span = max(1, durationMs ?? now − startedAt)`.
- **`laneSegs`:** runs of equal cells; `w t o c y` as `━` in `TIME_PARTS[0…4]`'s style, `x` as `✗` in `error`,
  `' '` plain.
- **An agent row:** key `turn:N/agents/<toolUseId>`.
  - Its line: `GROUP`, the name field, then its lane (blank with no lane row).
  - Its name: `'  '.repeat(level − 1) + '└ '` from level 1, the status icon and a space for `failed`, `stopped` and
    `deny`, then `ag.type`.
  - Its right side: the figure (dim), two spaces, then the time (`ag.durationMs ?? now − startedAt`), dim unless
    `run`.
- **The figure:** billed in dollars, `usd(ag.costUsd)`; otherwise `k(tokensIn(loop) + loop.output)` of the agent's
  loop. None with no loop kept, or no cost.
- **Order (`turnAgents`):** the turn's `AgentRow`s.
  - At the top: those with no `parentAgentId`, or one not among the turn's agents.
  - Each is followed by its own, in the same way. Level = depth, at most `MAX_LANE_LEVELS`.
  - Siblings, once the turn has ended: the larger figure drawn first (dollars billed in dollars, else tokens), no
    figure last, ties by start. While it runs: by start.
- **Rows:** `groupItems(agentRows, open, t.agents)`: eight, `… N more`, `… N not kept`.
- **Details** (`agentItem`):
  - `detail('task', ag.description)` first;
  - after `requests`, `detail('engine', `${k(ag.tokens)} tokens`)` when `ag.tokens` is known, the count the agent
    limit reads;
  - the rest as today.

- [ ] **Step 1: Write the failing tests.** The sample turn, seeded:
  - `timedTurn(1, { wait: 14, think: 52, write: 32, tools: 101, you: 48 })` with:
    - `startedAt: NOW − 252_000`, `durationMs: 252_000`, `requests: 9`, `calls: 14`, `agents: 3`;
    - `tokensIn: 412_000`, `tokensOut: 3_100`, `cacheReadTokens: 375_000`;
    - `lanes: { stepMs: 4000, rows: [main, tu-rev, tu-exc, tu-exp] }`, with samples:
      - `main`: `'www' + 't'×10 + 'o'×8 + 'c'×41 + 'o'`;
      - `tu-rev`: 13 spaces + `'o'×20`;
      - `tu-exc`: 18 spaces + `'cc'`;
      - `tu-exp`: 13 spaces + `'c'×8 + 'C' + 'c'`.
  - Agents, all `completed`, each with a loop whose `input` is its tokens and `tools: 0`:
    - `reviewer` (`tu-rev`, `a-rev`): from 50 s, 80 s long, 210_000 tokens;
    - `Explore` (`tu-exc`, `a-exc`, parent `a-rev`): from 70 s, 9 s long, 38_000 tokens;
    - `Explore` (`tu-exp`, `a-exp`): from 50 s, 42 s long, 96_000 tokens.
  - Billing `plan`. `SAMPLE_LANES` is this seed.
  - Test helper `laneRuns(ui)`: every `Text` whose text is only `━` or `✗`, in document order, as
    `[cells(f.text), f.props.color ?? (f.props.dimColor ? 'dim' : 'plain')]` (`FoundElement.props` carries them).
  - `a turn with subagents draws a lane per agent, as the spec draws it`, the lines after the turn's, exactly:
    - at `pane(60, 40)`, the spec's sample:
      `'               0      1m     2m     3m     4m               '`,
      `'    main       ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━               '`,
      `'   reviewer          ━━━━━━━━━                210k  1m20s  '`,
      `'   └ Explore           ━                       38k   9.0s  '`,
      `'   Explore           ━━━✗                      96k    42s  '`, then
      `wait 14s  think 52s  write 32s  tools 1m41s  you 48s`, `requests (9)  91% cached`, `calls (14)`;
      no `agents (` row and no line of 54 `━`;
    - at `pane(36, 40)` (lane 21; `4m` does not fit whole): `'             0         2m           '`,
      `'    main     ━━━━━━━━━━━━━━━━━━━━━  '`, `'   reviewer      ━━━━━━            '`,
      `'   └ Explo…       ━                '`, `'   Explore       ━━✗               '`. The 9 s agent shows by
      sampling alone: cell 6 starts at 72 s, inside its span;
    - at `pane(36, 16)` (no frames, lane 23): `'            0         2m         4m '`,
      `'   main     ━━━━━━━━━━━━━━━━━━━━━━━ '`, `'  reviewer      ━━━━━━━━           '`,
      `'  └ Explo…        ━                '`, `'  Explore       ━━✗━               '`;
    - colours at 60, the runs of `━`/`✗` in order (`f.props.color`, `dim` for `dimColor`):
      - main: 2 dim, 5 `claude`, 3 `success`, 20 `suggestion`;
      - the last `Explore`: 3 `suggestion`, 1 `✗` `error`.
  - `a lane with something painted shows at least one cell`: the sample with `tu-exc` from 76 s, 4 s long, its
    samples `' '×19 + 'c'`. No cell's start falls in its span at 30 or 21 cells, so only the rule draws it:
    - at `pane(60, 40)`: `'   └ Explore           ━                       38k   4.0s  '`;
    - at `pane(36, 40)`: `'   └ Explo…       ━                '`.
  - `a subagent's own follow it, two cells further in each level, three at most`: a chain `a → b → c → d → e` (levels
    0, 1, 2, 3, 3). Name fields:
    - at 60: `'Explore    '`, `'└ Explore  '`, `'  └ Explo… '`, `'    └ Exp… '`, `'    └ Exp… '`;
    - at 36: `'Explore  '`, `'└ Explo… '`, `'  └ Exp… '`, `'    └ E… '`, `'    └ E… '`;
    - with `b` `failed`: `'└ ✗ Explo… '` at 60 and `'└ ✗ Exp… '` at 36; with `stopped`, the same with `■`.
  - `the costliest first once the turn has ended, by start while it runs`: three top agents started in order with
    10k, 90k and no loop: ended → 90k, 10k, none; the same turn running → 10k, 90k, none.
  - `more than eight agents: eight rows, how many more, how many not kept`: `agents: 12`, 10 kept → 8 rows,
    `… 2 more`, `… 2 not kept`.
  - `a turn without its lanes has the bar, its names, then its agents`: the sample turn with no `lanes` → the bar
    (54 `━`), the names, three agent rows with blank lanes, no scale.
  - `in a tight pane the open agent row stays`: the sample at `pane(60, R)`, `turn:1/agents/tu-exc` open.
    - `R` is the tallest height at which `calls (14)` is not drawn; the first run finds it.
    - There the open path fits whole, so the test stays clear of `fitRows`' new rule (drop `…` first, then the
      path's rows above the pressed one). Cutting `calls` alone and adding `…` saves no line, so `requests` goes too.
    - Expected:
      - its details are whole (`├ task`, `├ model`, `├ requests`, `└ status`);
      - the scale and `main` are drawn, as one row of two lines;
      - `requests` and `calls` are cut, with `    …` after the names;
      - no more than `R` lines.
  - `every lane row is as wide as the pane`: the sample plus a three-level agent named `世界の検査員`, at 36, 50, 56
    and 60 columns, `pane(c, 40)` and `pane(c, 16)`. Expected:
    - no `Text` wider than the pane;
    - every line holding `━` is `c` or `c − 1` cells;
    - every name field's last cell blank.
  - Changes:
    - `agents spawned in a turn are listed in its details with their cost, status and handoff`:
      - no press of `turn:1/agents`;
      - in place of the two `find auth` / `read docs` row assertions, the rows match
        `/^ {3}Explore .*~\$0\.21 {2}\d/` and `/^ {3}└ Explore /`;
      - pressed `turn:1/agents/tu-find auth` shows first `├ task     find auth`, with its `requests` and `handoff`
        details as now.
    - `an agent row on mobile gets the same plain label`: pressed `turn:1/agents/tu-a1` shows
      `├ engine   34k tokens`; the row has no figure (no loop).
    - `pressing a stuck subagent opens its transcript, and a refusal is shown` and `an agent Claude Code draws no row
      for has no transcript to open`: only the press of `turn:1/agents` goes; their assertions stand.
    - Unchanged:
      - Now's agent rows;
      - `every new row is as wide as the pane at 36, 50, 56 and 60 columns` (its turn has no agent);
      - `the README sample: one script whose figures add up` (its open turn has no agent);
      - `a turn splits its model time into think and write`, which now has `lanes` and no agent, and keeps its bar.
- [ ] **Step 2: Run.** Expected: the new tests fail; the four changed ones fail on the gone row.
- [ ] **Step 3: Implement.** **Step 4: Run.** Expected: all pass.

### Task 4: While the turn runs

**Files:**
- Modify: `hooks/register.tsx`: `MAX_LIVE` **[spec 2]** 6 → 16; new `liveLanes`, used by `turnChildren` for a running
  turn.
- Test: `tests/loopscope.test.tsx`

**Interfaces:**
- Consumes: `laneAt`, `paintSpan`, `openAsks`.
- Produces: `liveLanes(v: View, t: TurnRow): TurnLanes | undefined`. For a turn with `lanes` and no `durationMs`, a
  copy with what has not ended painted to `now`, never written:
  - each live step whose lane (`laneAt(a, l.agentId, l.turn)`) is on this turn: `[phaseSince, now)` as its phase;
  - each running call whose lane is on this turn:
    - while `a.waiting`, an open ask (`openAsks`) as `y` from its start;
    - otherwise `c` from `ranAt ?? startedAt`.
  - A request's earlier phases, and a call's wait once you answered, come when it ends.

- [ ] **Step 1: Write the failing tests.**
  - `a running turn draws what has not ended, from its start to now`, seeded, `now = NOW`:
    - turn 1, from `NOW − 10_000`, no `durationMs`, `agents: 1`,
      `lanes: { stepMs: 1000, rows: [{ samples: 'ww' }, { toolUseId: 'tu-a', samples: '' }] }`;
    - its `Agent` call `tu-a` running since `NOW − 8000` (`ranAt` the same);
    - agent `a1` `Explore` from `NOW − 8000`, `run`;
    - a live step of `a1`, `thinking` since `NOW − 5000`.
    - Expected at 60: `'               0' + 44 spaces`, `'    main       ' + '━'×37 + 8 spaces`,
      `'   Explore' + 23 spaces + '━'×18 + '  8.0s  '`.
    - Expected at 36: `'             0' + 22 spaces`, `'    main     ' + '━'×21 + '  '`,
      `'   Explore' + 13 spaces + '━'×10 + '  '`.
  - `a call waiting on your answer is yours on its lane until you answer`: the same seed, plus:
    - `a1`'s call `tu-ask`, asked (`approver: 'person'`), since `NOW − 3000`;
    - `waiting: { since: NOW − 3000 }`.
    - Expected runs at 60: main 8 dim, 29 `suggestion`; `Explore` 7 `claude`, 11 `warning`.
  - `thirteen requests streaming at once each paint their lane`:
    - `turn.step` beneath yields one `thinking` chunk at once, then waits on a promise the test resolves at the end;
    - main and twelve spawned agents each start a request and take one chunk; the clock moves 2 s; `await settle()`.
    - Expected: `live` has 13 entries (6 before). In `main` and in each of the eight agent rows drawn, the lane's
      last cell (the one just left of the figures) is `━`.
  - `a turn just begun draws its scale and blank lanes`: the running seed with `startedAt: NOW`, its lanes' samples
    empty, no live step, no call → the scale `'0'`, `main` and `Explore` with no `━`.
- [ ] **Step 2: Run.** Expected: the new tests fail. **Step 3: Implement.** **Step 4: Run.** Expected: all pass.

### Task 5: Docs, checks, live

**Files:**
- `README.md`, the Turns bullet: the agents as lanes, the costliest first.
- `docs/reference.md`:
  - the Turns row: lanes in place of the bar with subagents, `main` and 12 agents, 10 turns, the scale, `└`, the
    figure and the order, the `engine` detail, the `agents` group gone;
  - glossary: `└`, `engine`, a lane's `✗`;
  - a sample pasted from Task 3's test output.
- `docs/features.md`, Turns:
  - the owner's rulings of 2026-12-16: a name never touches its lane; a lane with anything painted shows at least
    one cell;
  - the builder's calls the owner accepted: 10 turns kept, by start while it runs, the scale's marks;
  - ~~its agents (spend, status, …)~~ as a group.
- `docs/known-issues.md`, a section "Accepted limits (turn lanes)":
  - the spec's three limits;
  - only the first 12 agents of a turn, and the latest 10 turns, have lanes;
  - in a lane with other spans, what is shorter than a cell mostly does not show; a lane with nothing else shows it
    as one cell;
  - a failure is placed to a sample's step;
  - a request stopped early is in neither the bar nor its lane;
  - a call you approved draws as calling from its start until it ends;
  - a fork started with no tool call has no lane.
- The spec's "As built", in the main copy.
- Not `docs/ideas/README.md`: its lanes entry already points to the spec, and the file is the owner's, uncommitted.

- [ ] **Step 1:** `claude plugin test .` and `claude plugin validate . --profile directory`. Expected: all pass;
  validate as before.
- [ ] **Step 2: Live check.** One run, `--model haiku`, a few calls, since the owner's window fills early. In my own
  tmux session and scratch clone, the marketplace copy off for that process:
  - a prompt that starts two background subagents side by side, one running a command that fails;
  - the turn opened at 60 and at 36 columns while they run, and again after;
  - `capture-pane` before every Enter.

  Report what was seen and what was not. If the run cannot be made, write "not seen live" in the As built.
