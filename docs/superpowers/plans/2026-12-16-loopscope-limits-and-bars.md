# loopscope: limits and bars, Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Limits box with each window's pace; a turn's time as a bar with its cache share; Files with a bar per file
and the branch; Now with each station's last calls, the model's speed and its effort; the compaction mark on the curve.

**Architecture:** The windows' maths (state, shares, the bar's cells) is pure, in a new `hooks/limits.ts`, as
`files.ts` and `sessions.ts` are. The branch is read from the `git status` already run (`--branch`) by a pure
`branchOf` in `hooks/files.ts`. Everything drawn stays in `hooks/register.tsx`, beside the sections it changes. One
new counter (`TurnRow.cacheReadTokens`) and one new field (`RepositoryFiles.branch`); the shape tag moves once.

**Tech Stack:** TypeScript, Claude Code function hooks (2.1.346 types), `claude plugin test`.

**Spec:** `docs/superpowers/specs/2026-12-16-loopscope-limits-and-bars-design.md`

## Global Constraints

- Visibility only: no new hook, no hook on `tool.call`, `tool.run` or `classic.PreToolUse`; every hook returns what
  `next(e)` answered. No network; no program but git, read-only, never awaited by a hook; no new git process (the
  branch rides the `status` already run). No new dependency.
- Theme keys only (`claude`, `success`, `warning`, `error`, `suggestion`, `merged`, dim), text only.
- Bars are `━` (filled) and `╌` (empty, dim), as the footer's `gaugeSegs`.
- State shape tag `activity-14` → `activity-15`, once (Task 2); tests' `seed` follows.
- No commit, tag, version bump or release: each task ends with the tests green in the working tree. The owner's
  uncommitted files (`docs/ideas/README.md`, `docs/research/…`, the three specs) are never stashed, cleaned, reset or
  checked out.
- Docs rule (CONTRIBUTING.md): `docs/features.md`, `docs/known-issues.md`, `docs/reference.md`, the README's samples,
  the spec's "As built".
- Checks: `claude plugin test .` (111 pass on de42b01) and `claude plugin validate . --profile directory`.

## Review Focus

- A window read before its reset and drawn after it (an idle pane): `reset passed`, dim, never a negative time or a
  `full in` past the reset. (Task 1 test: `resetsAt` 1 ms before `now`.)
- The worst-case times in a Limits row (`full in ~4h59m` beside `resets 4h59m`) at 56 and 60 columns: no `…` in the
  words. (Task 1 test; depends on the answer to Q2.)
- A turn whose model time is less than its think and write (a request cut short): `wait` is 0, never negative, and
  the bar still fills its row. (Task 2 test.)
- Files where every listed file has no figures (untracked, binary): no bar and no division by zero; beside a file with
  figures, only that one has a bar. (Task 3 test.)
- A branch name with a control character or wide characters: drawn through `printable`, cut by cells. (Task 3 test.)

## Answers (coordinator, 2026-12-16)

- **Q1** Built in a detached worktree, `../loopscope-limits-and-bars` at de42b01 (no branch): code, types, tests,
  README.md, reference.md, features.md, known-issues.md there; the spec's "As built" in the main copy. Nothing is
  copied back until the coordinator has reviewed the worktree.
- **Q2** Short words for every row when any long one does not fit. **Q3** An idle pane redraws once a minute while
  Limits is drawn and a reset is still to come, and once after the last; then the timer rests, as for the cache.
- **Q4** One layout more: roomy with Limits always, then roomy with Limits only while a window fills or is reached,
  then the rest as now. **Q5** Effort first, then name; a number as it is. **Q6** The space stays. **Q8** The rule.
  **Q9, Q10, Q11** As proposed; the branch's limit goes in known-issues.md.

---

### Task 1: The Limits box, and Turns' header as its other home

**Files:**
- Create: `hooks/limits.ts`
- Modify: `hooks/register.tsx` (`limitsShown`, `limitsSection`, `turnsSection`'s head, the Pane's `sectionsOf`, the
  1 s timer if Q3 says so)
- Test: `tests/loopscope.test.tsx` (new tests; `planSession` takes its windows; the test at line 1296 changes)

**Interfaces:**
- Produces, in `hooks/limits.ts`:
  - `type WindowState = 'past' | 'reached' | 'unknown' | 'measuring' | 'fills' | 'resets first'`
  - `type LimitWindow = { kind: 'five_hour' | 'seven_day'; state: WindowState; usedShare: number; goneShare?: number; fullInMs?: number; resetsInMs?: number }`
  - `WINDOW_MS = { five_hour: 18_000_000, seven_day: 604_800_000 }`, `MEASURING_MS = { five_hour: 900_000, seven_day: 86_400_000 }`
  - `limitWindow(limit: RateLimitState, now: number): LimitWindow | undefined` (undefined for any other kind)
  - `limitBarCells(w: Pick<LimitWindow, 'state' | 'usedShare' | 'goneShare'>, width: number): { filled: number; mark?: number }`
- Produces, in `hooks/register.tsx`: `limitsShown(v: View): LimitWindow[]` (empty: no box), `limitsSection(v: View): Section | undefined`.

**The maths** (`usedShare = percentUsed / 100`; with `resetsAt`, `goneMs = now − (resetsAt − WINDOW_MS)`,
`goneShare = goneMs / WINDOW_MS`, `resetsInMs = resetsAt − now`). The first that holds: `resetsAt ≤ now` past;
`usedShare ≥ 1` reached; no `resetsAt` unknown; `goneMs < MEASURING_MS` measuring; `usedShare > goneShare` fills, with
`fullInMs = (1 − usedShare) × goneMs / usedShare`; else resets first.
Bar: `f = round(clamp(usedShare, 0, 1) × width)`. Fills and resets first only: `mark = min(floor(goneShare × width), width − 2)`;
fills `filled = max(f, mark + 2)` (a coloured cell past the mark), resets first `filled = min(f, mark)` (none past it).
Every other state: `filled = f`, no mark.

**The box** (`LIMIT_BAR_CELLS = 20`, `10` under `MIN_COLUMNS_FOR_LONG_LIMITS = 56`):
- `limitsShown`: on a plan only, `limitWindow` of each reading, five_hour then seven_day. Drawn always where the
  view says so (`View.isLimitsAlways`: the first roomy layout, footer off); otherwise only while one is *fills* or
  *reached*. No window: `[]`.
- Layouts (Q4): roomy with `isLimitsAlways`, roomy without, framed, unframed; the first that fits.
- Idle redraw (Q3): the Pane sets a module variable `limitsLastResetAt`, the latest `resetsAt` still to come among the
  windows drawn (else undefined); the 1 s timer, idle, writes `tick` every 60 ticks while it is set, and drops it on
  the first redraw past it, as `cacheExpiresAt`.
- Row: `[seg('5h '), …bar, seg(' ' + pct.padStart(3) + '%'), seg('  ' + words)]`, right `[dim('resets ' + span(resetsInMs))]`
  (short: `[dim(span(…))]`); no right part for past and unknown.
- Bar segments: cells `< filled` `━` in the state's colour, the rest `╌` dim; at `mark`, `┃` bold, no colour (Q10).
  Colours: past dim, reached `error`, unknown and measuring and resets first `success`, fills `warning`.
- Words, long / short: past `reset passed` / `passed` (dim); reached `reached` / `reached` (`error`); unknown none;
  measuring `measuring` / `…` (dim); fills `full in ~<span>` / `~<span>` (`warning`); resets first `resets first` /
  `ok` (dim). Long only from 56 columns *and* when every row's long form fits beside its reset (Q2), else short.
- Header: while a window fills, the one with the least `fullInMs`: `<5h|7d> fills <span(resetsInMs − fullInMs)> before its reset`, `warning`; else none.
- Place: `sectionsOf` = Now, Sessions, **Limits**, Context, Permissions (so it counts in the layout with every row closed).
- `turnsSection` head: footer on, or `limitsShown(v)` not empty → `` `${a.turn} ${a.turn === 1 ? 'turn' : 'turns'}` ``;
  else as today (windows on a plan, the session's dollars with a key).

- [ ] **Step 1: Write the failing tests.**
  - `pure helpers: a limit window's state, on both sides of each border` (`now = Date.parse('2026-12-16T10:00:00Z')`, `H = 3_600_000`):
    5h 40% `resetsAt` now → past, now + 1 → not past; 100% → reached, 99.9% with 4 h gone → fills; no `resetsAt` →
    unknown; 5h gone 15 min − 1 ms → measuring, 15 min → fills at 50%; 7d gone 24 h − 1 ms → measuring, 24 h → resets
    first at 1%; 2 h gone of 5 h: 40% → resets first, 40.1% → fills, 0% → resets first with `limitBarCells` `{ filled: 0, mark: 8 }` at 20;
    `spend_limit` → undefined. The spec's sample: 5h 78% resetting in 2h7m → fills, `span(fullInMs)` `48m`,
    `span(resetsInMs − fullInMs)` `1h18m`.
  - `pure helpers: the limit bar is coloured past its mark only when the window fills`: for every `used`, `gone` in
    0…99 step 1 (gone ≥ 1) and widths 20 and 10, with the state `used > gone ? 'fills' : 'resets first'`:
    `mark ≤ width − 2`, `filled ≤ width`, and `filled > mark + 1` exactly when fills; for each other state `mark` is undefined.
  - `Limits: each window with its pace, as the spec draws it` (planSession with 5h 78% resetting in 2h7m, 7d 34% in 4d):
    at 60×40 the lines `  5h ━━━━━━━━━━━┃━━━━╌╌╌╌  78%  full in ~48m   resets 2h7m  `,
    `  7d ━━━━━━━╌┃╌╌╌╌╌╌╌╌╌╌╌  34%  resets first     resets 4d  ` and the header ending
    ` 5h fills 1h18m before its reset ──`; at 36×40 `  5h ━━━━━┃━━╌╌  78%  ~48m    2h7m  ` and `  7d ━━━╌┃╌╌╌╌╌  34%  ok        4d  `;
    `╭─ Limits` comes after `╭─ Now` and before `╭─ Context`.
  - `Limits: the windows are in Limits or in Turns' header, never both, never neither`: on a plan, footer off:
    60×40 → Limits drawn, Turns' head `2 turns`; 60×24 with PLAN_WINDOWS (both resets first) → no Limits, head
    ` 5h 34% · 7d 61% `; 60×24 with 5h filling → Limits, head `2 turns`. Footer on: 60×40 resets first → no Limits,
    head `2 turns`; filling → Limits. With a key: no Limits, no window in the head. One turn → `1 turn`.
  - `Limits: a roomy pane where Limits does not fit stays roomy, the windows in Turns' header` (Q4): a roomy pane
    filled so that only Limits is too much → no Limits, roomy (the 5 compactions of a roomy Context drawn), head
    ` 5h 34% · 7d 61% `.
  - `while idle, Limits is redrawn each minute until its last reset, then rests` (Q3): the pane's `resets` moves after
    60 s; after the last reset one more `tick` write, then none over five minutes.
  - `Limits: the worst times stay whole` (Q2): 5h at 5.1% resetting in 4h45m (15 min gone: fills, `full in ~4h39m`,
    57 cells long) at 56, 57 and 60 columns: no line of the box holds `…`, each is the pane's width.
  - Change the test at line 1296: a roomy pane now has Limits and `2 turns`; its windows assertion moves to a 60×24 pane.
- [ ] **Step 2: Run** `claude plugin test .` — expected: the new tests fail (`../hooks/limits` not found, no Limits box).
- [ ] **Step 3: Implement** `hooks/limits.ts`, then `limitsShown`, `limitsSection`, the head and the place.
- [ ] **Step 4: Run** `claude plugin test .` — expected: all pass.

### Task 2: A turn's time as a bar, and its cache share

**Files:**
- Modify: `types/index.d.ts` (`TurnRow.cacheReadTokens: number`: cache read over every request begun in the turn, any agent's, part of `tokensIn`)
- Modify: `hooks/register.tsx` (shape tag, `turn.start`, `recordStep`, `splitCells`, `packedLines` in place of `packed`, `turnChildren`)
- Test: `tests/loopscope.test.tsx` (`seed`'s tag; tests at lines 187, 1834, 1887 and 1914 change)

**Interfaces:**
- Produces: `export function splitCells(parts: readonly number[], width: number): number[]`;
  `function packedLines(parts: readonly Line[], max: number, separator: string): Line[]` (the one caller of `packed`,
  `contextSection`, moves to it with `' · '`, same output).

**Decisions:**
- Parts, in order and colour: `wait` = `max(0, modelMs − thinkMs − writeMs)` dim, `think` `claude`, `write` `success`,
  `tools` `suggestion`, `you` `warning`, `hooks` `merged`. `hooks` is left out of both bar and names below 5% of the
  six's sum; shares are then of the rest.
- `splitCells`: `floor(share × width)`, at least 1 for a part not zero; cells left go one each to the largest remainders
  (a tie to the earlier part); cells over are taken one at a time from the part with the most (a tie to the later
  part), never below 1. All zero → all zero.
- Bar: one row, `GROUP` then `width = inner − cells(GROUP)` cells (54 at 60 columns), each part's cells `━` in its
  colour. Names: `[seg(name, colour), dim(' ' + secs(ms))]` for each part not zero, two spaces between, packed in
  `width`. All parts zero: neither row. They replace the rows `model … · tools …` and `model: think …`.
- `requests (9)` gains `dim('  91% cached')`, `pct(cacheReadTokens, tokensIn)`, left out while `tokensIn` is 0.

- [ ] **Step 1: Write the failing tests.**
  - `pure helpers: a bar's cells add up to its width, and a part not zero has one`: `splitCells([1, 1_000_000, 0, 3], 54)`
    → `[1, 52, 0, 1]`; `splitCells([1, 1, 1], 10)` → `[4, 3, 3]`; `splitCells([0, 0], 10)` → `[0, 0]`; for
    `[14, 52, 32, 101, 48]` at 54 and 30 the sum is the width and no part is 0.
  - The test at line 187: the open turn has a row of 54 `━` under `GROUP` and the names `wait 1.5s  think 2.0s  write 4.5s`.
  - `an open turn's names take two lines at 60 columns with long times, and the spec's take two at 36`: seeded turn
    wait 1m14s, think 12m52s, write 3m32s, tools 11m41s, you 4m48s, hooks 2m0s (5.5%) → two name rows at 60; the spec's
    14s/52s/32s/1m41s/48s → one at 60, two at 36 (`wait 14s  think 52s  write 32s`, `tools 1m41s  you 48s`).
  - `hooks below 5% of the turn are neither in its bar nor named`: 4% → no `hooks` name; 5% → named.
  - `a turn just begun has no bar`, and `a turn cut short has wait 0`: model 1s, think 0.8s, write 0.4s → no `wait`, the bar 54 cells.
  - `requests show the share read from cache`: two requests with `cacheRead` 9_100 of `tokensIn` 10_000 → `requests (2)  91% cached`; with no usage → `requests (1)` alone.
  - Tests at 1834, 1887 (`you 14s`), 1914 (`you 3.0s`): assert on the names row.
- [ ] **Step 2: Run** `claude plugin test .` — expected: the new tests fail.
- [ ] **Step 3: Implement**; tag `activity-15`; `seed` in the tests to `activity-15`; seeded turns with `tokensIn > 0` get `cacheReadTokens`.
- [ ] **Step 4: Run** `claude plugin test .` — expected: all pass.

### Task 3: Files — a bar per file and the branch

**Files:**
- Modify: `types/index.d.ts` (`type Branch = { name: string; ahead?: number; behind?: number }`, `RepositoryFiles.branch?: Branch`: as the last read found it)
- Modify: `hooks/files.ts` (`branchOf`), `hooks/register.tsx` (`listChanged`, `readRepository`, `fitsTitle`, `filesSection`)
- Test: `tests/loopscope.test.tsx` (new tests; tests at lines 2643 and 2679 change)

**Interfaces:**
- Produces: `branchOf(status: string): Branch | undefined` in `hooks/files.ts`: `# branch.head <name>` through
  `printable`; `# branch.ab +A -B` gives `ahead`, `behind` (both absent with no upstream); no head line → undefined.
- `listChanged` adds `--branch` to its `status` argv and returns `{ files, branch }`; `readRepository` stores
  `branch` (a refused read keeps the last one).
- `fitsTitle(title: string, right: Line, width: number, isFramed: boolean): boolean`, the test `titleLine` already
  makes for its right part, used by both.

**Decisions:**
- Branch text: `name`, then ` ↑A` and ` ↓B` where not 0; in the header cut to 24 cells, the name cut so the arrows stay.
- One repository listed: head `[seg(branch), dim(' · '), …today's head]` when `fitsTitle`, else today's head.
  More than one: each name row has `right: [dim(branch)]`.
- From 56 columns (`MIN_COLUMNS_FOR_FILE_BAR`): the right part is `+n` padded to the widest `+` drawn, a space and `−n`
  padded to the widest `−` (no `−` column when none is drawn), two spaces, the bar padded to 12 cells. Each side
  `n === 0 ? 0 : max(1, round(n / largest × 12))`, `largest` the greatest `added + removed` among the rows drawn in all
  repositories; when the two pass 12 the larger loses the excess. Added `success`, removed `error`; a row git no
  longer lists has its figures and bar dim. A file with no figures: blank columns, no bar. Narrower: today's row.

- [ ] **Step 1: Write the failing tests.**
  - `pure helpers: the branch from git's own header lines`, on git 2.53's output (`|` is `\0`):
    `# branch.oid 08cb…|# branch.head main|# branch.upstream origin/main|# branch.ab +2 -0|? b.txt|` → `{ name: 'main', ahead: 2, behind: 0 }`
    and `changedFilesOf` of it lists `b.txt` `A` alone; `+2 -1` → behind 1; `# branch.head local-only` (no upstream) →
    `{ name: 'local-only' }`; `# branch.head (detached)` → `{ name: '(detached)' }`;
    `# branch.oid (initial)|# branch.head main|? a.txt|` → `{ name: 'main' }`; a head with `\u001b` → `?`.
  - In `fakeGit`'s files tests: the status argv holds `--branch`, and `asked` has no verb but `rev-parse`, `status`, `diff`.
  - `Files draws a bar per file and the branch, as the spec draws it` (seeded): the spec's four rows and branch
    `main ↑2` at 60×40 → header ending ` main ↑2 · 4 files · +283 −54 ──` and rows ending
    `+128 −14  ━━━━━━━━━━━━  `, ` +96      ━━━━━━━━      `, ` +42  −9  ━━━━━         `, ` +17 −31  ━━━━          `.
    At 50 columns: today's rows (`+128 −14` flush right, no `━`).
  - `Files' header drops the branch, never its figures`: a 46-character branch at 36 columns → header ends
    ` 4 files · +283 −54 ──`.
  - `every file without figures draws no bar` (two untracked files), and beside one with figures only it has one.
  - Two repositories: each name row has its branch at its right.
  - Tests at 2643 and 2679: their rows' new right parts.
- [ ] **Step 2: Run** `claude plugin test .` — expected: the new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `claude plugin test .` — expected: all pass.

### Task 4: Now — each station's last calls, the model's speed and effort

**Files:**
- Modify: `hooks/register.tsx` (`nowSection`: `stationRow`, `modelName`)
- Test: `tests/loopscope.test.tsx` (new test; the test at line 727 changes)

**Decisions:**
- From `MIN_COLUMNS_FOR_COUNT` (50): `stationRow` takes a `strip: Line` drawn before the count, padded at its left to 5 cells.
  Stations files…other: the main thread's last five ended calls of the station among those kept, oldest at the left:
  `▪` `success` (ok), `✗` `error` (err), `⊘` `error` (deny). `model`: the main thread's last five `StepRow`s with a
  `tokensPerSecond`, each `EIGHTHS[max(1, round(rate / fastest × 8))]` in `success` (the fastest is `█`; the spec's
  sample has none, Q8). `you`, `hooks`: 5 blank cells.
- Effort on the model row only, after the name (`opus-5-5 xhigh`), from the live step or the last one, where the name
  is drawn and from 50 columns. Where the row's text would be cut, the effort goes first, then the name (Q5).

- [ ] **Step 1: Write the failing tests.**
  - `Now shows each station's last five calls and the model's speed and effort`: seven Bash calls ending ok, ok, err,
    deny, deny, err, err → shell's strip `✗⊘⊘✗✗`; one Read → `    ▪`; four requests at 40, 60, 20, 80 t/s with effort
    `xhigh` → the strip ` ▄▆▂█` and the row starting `  · model   opus-5-5 xhigh  `; at 49 columns no strip, no
    count, no effort.
  - `the phase stays whole beside the strip` (Q5): a live step `thinking 12k` at 50 columns: `thinking 12k` whole.
  - The test at line 727: each row with its strip (`Grep x` → `▪▪`, the shell row `✗`, the running web call's strip blank).
- [ ] **Step 2: Run** `claude plugin test .` — expected: the new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `claude plugin test .` — expected: all pass.

### Task 5: Context — where compaction comes, on the curve

**Files:**
- Modify: `hooks/register.tsx` (`contextCurve(fills, window, width, height, compactAt?)`, its caller)
- Test: `tests/loopscope.test.tsx`

**Decisions:** with `0 < compactAt ≤ window`, the row `height − ceil(compactAt / window × height)` (row 0 the top) has
the label `⇣${k(compactAt)}` in `suggestion`, ` ┤` dim as today (Q6), its blank cells `╌` dim and `╌` dim on to
`width − labelCells − 2` cells. Labels pad to the widest, the mark's included. No `compactAt`: today's curve.

- [ ] **Step 1: Write the failing tests.** `the curve marks the row compaction comes in, with few requests too`:
  `contextOf([60_000, 90_000, 120_000], { compactAt: 334_000 })` (window 400k, roomy): the top row is
  `⇣334k ┤` then `╌` to the row's end, the next ` 300k ┤`; `compactAt: 300_000` marks the second row; no `compactAt` →
  the rows of the test at line 2766 unchanged.
- [ ] **Step 2: Run** — expected: fails. **Step 3: Implement.** **Step 4: Run** — expected: all pass.

### Task 6: Widths, docs, samples, live checks

**Files:**
- Test: `tests/loopscope.test.tsx` (one sweep test; the README sample test prints the new samples)
- Modify: `README.md` (the pane sample), `docs/reference.md` (Sections table: Limits, Turns, Files, Now, Context; the
  glossary row `model: think …`; the open-turn sample), `docs/features.md`, `docs/known-issues.md` (the spec's
  accepted limits, `the branch is as of the last read`, and Q3's if accepted; `1 turns` deleted), the spec's "As built".

- [ ] **Step 1: Write the sweep test** `every new row is as wide as the pane at 36, 50, 56 and 60 columns`: one seeded
  state with a filling 5h, an open turn with every part, Files with a branch and three files, Now's strips, the curve's
  mark; at each width every `Text` ≤ the width, and a full-width line (`linesOf`) holds each of `┃`, the bar row,
  `wait `, the Files bar, `▪`, `⇣`.
- [ ] **Step 2: Run** `claude plugin test .` and `claude plugin validate . --profile directory` — expected: all pass;
  validate as on de42b01.
- [ ] **Step 3: Docs and samples**: the README and reference samples pasted from the README sample test's output
  (`README-SAMPLE`, `README-OPEN`).
- [ ] **Step 4: Live, in tmux at 60 and 36 columns** (`claude --plugin-dir <this copy>` with the marketplace copy
  off, a scratch repository cloned from a scratch bare one, so it has an upstream): Limits on a plan with the footer
  off and on; an open turn; Files with its branch `↑1`; the curve with its mark. `capture-pane` before every Enter.
  Report what was seen and what was not.
