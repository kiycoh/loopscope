# loopscope: limit windows with their pace, bars in Turns, Files and Now

Status: owner's decisions of 2026-12-16, taken in conversation on the samples of the
[research](../../research/2026-12-16-kozmos-and-kilimcinin.md). Released in 0.10.0 (see As built). First of three: then
[failures by kind and stations](2026-12-16-loopscope-failures-and-stations-design.md), then
[lanes](2026-12-16-loopscope-turn-lanes-design.md).

## Decisions (owner, 2026-12-16)

1. **A Limits box**: each window's use, the time gone by in it, and whether it fills before it resets.
2. **A turn's time as a bar**, in place of its two lines of text.
3. **Files: a bar per file and the branch** in the header.
4. **Now: the last calls of each station**, the model's speed, and its effort beside its name.
5. **Context: where compaction comes**, marked on the curve.
6. **A turn's cache share** on its `requests` row.
7. Bars are drawn with the line, `━` and `╌`, as the footer's gauges. Offered beside it: blocks, `█` and `░`.

Not changed: visibility only, no new hook, no network, no history, theme keys only, text only.

What follows is the builder's side, proposed here; what the owner has not seen is marked *(call)*.

## Limits

```text
╭─ Limits ─────────────── 5h fills 1h18m before its reset ──
  5h ━━━━━━━━━━━┃━━━━╌╌╌╌  78%  full in ~48m   resets 2h7m
  7d ━━━━━━━╌┃╌╌╌╌╌╌╌╌╌╌╌  34%  resets first     resets 4d
╰───────────────────────────────────────────────────────────
╭─ Limits ──────────────────────────
  5h ━━━━━┃━━╌╌  78%  ~48m    2h7m
  7d ━━━╌┃╌╌╌╌╌  34%  ok        4d
╰───────────────────────────────────
```

**Figures.** From `RateLimitState` alone, nothing new stored. A window is 5 h (`five_hour`) or 7 days (`seven_day`);
other kinds have no row, as in Turns' header today. With `goneShare` the share of the window's time gone by at `now`
(its start is `resetsAt` less its length) and `usedShare` the share used:

| State | When, the first that holds | Says | Color of the bar |
| --- | --- | --- | --- |
| past | `resetsAt` is not after `now` | `reset passed`, dim; no mark | dim |
| reached | `usedShare` ≥ 1 | `reached`; no mark | `error` |
| unknown | no `resetsAt` | nothing; no mark | `success` |
| measuring | less than 15 min gone of the 5 h, 24 h of the 7 days | `measuring`, dim; no mark | `success` |
| fills | `usedShare` > `goneShare` | `full in ~48m` | `warning` |
| resets first | otherwise | `resets first`, dim | `success` |

`full in` is what is left at the window's average so far: `(1 − usedShare) / (usedShare / time gone)`. The average, and
not the last minutes' pace, for both windows: short samples gave `limit-watch` a week "full in 2d 8h" after 2.4 busy
hours. For the 5 hours it is a simplification, with a known limit (below).

**Bar.** 20 cells, or 10 under 56 columns. With *fills* and *resets first* `┃`, bold, stands on the cell of
`goneShare`, never the last one, so there is always a cell past it. The color goes past the mark when the state is
*fills*, and only then: rounding may not draw one thing while the words say another. Under 56 columns the words are
short: `~48m`, `ok`, `…` for measuring, and the reset has no `resets` (`passed` for a past one). The short words also
serve a wider pane where any row's long ones would not fit beside its reset: none is cut with an ellipsis. Where the
short ones do not fit either (a 7 d window in its last day, at 36 columns), the bars of both rows give up the cells
missing, down to 4. A window not yet full never reads `100%`: 99.6% is `99%`, wherever it is drawn. *Past* and
*unknown* have no reset at the right.

**An idle pane** is redrawn once a minute while Limits is drawn and a reset is still to come, and once after the last:
its times would stand still otherwise.

**Header.** While a window fills early, `<window> fills <time> before its reset`, in `warning`: the one that fills
first, if both do. Otherwise nothing.

**Where and when** *(call)*. After Sessions, before Context.

- Footer off, a roomy pane: always, on a plan. Where it does not fit, it is the first thing to go: the same roomy pane
  is tried with the rule below before the layout steps down.
- Footer off, a tighter pane: only while a window fills early or is reached. Five rows would cost it its frames.
- Footer on: the windows are the footer's, so the same rule as a tighter pane.
- In the last layout, with title rules, Limits goes too where it does not fit: the pane is never taller than its
  height for it, and Turns' header (or the footer) has the windows. (After the review of 2026-12-16.)

One home per fact: while the box is drawn, Turns' header says `7 turns`; while it is not, the header has the windows as
now. That header becomes the common one, so it gets its singular (`1 turn`) and the known issue goes.

The footer's gauges keep their own colors (by use: 60%, 80%).

## A turn's time

```text
    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    wait 14s  think 52s  write 32s  tools 1m41s  you 48s
    requests (9)  91% cached
```

- Parts in this order, with the state line's colors: `wait` (the model's time less the next two; dim), `think`
  `claude`, `write` `success`, `tools` `suggestion`, `you` `warning`, `hooks` `merged`.
- The bar fills the row. Cells by largest remainder; a part that is not zero has at least one.
- `hooks` is in the bar and the names from 5% of the sum up; below that its own row says it already.
- A part of zero is not named. Names in their color, figures dim, packed over as many lines as they need (`packed`
  does it for strings; this needs it for segments). With long times that is two lines at 60 columns, and always at 36.
- All zero, as in a turn just begun: neither bar nor names.
- Shares of the sum, not of the clock: tools that ran side by side each count, as today.
- `91% cached`: `TurnRow.cacheReadTokens`, a new counter beside `tokensIn` and fed where it is, over `tokensIn`. Only
  the latest 40 requests are kept, so it cannot be added up from them. Left out while `tokensIn` is 0.

## Files

```text
╭─ Files ─────────────────── main ↑2 · 4 files · +283 −54 ──
  M hooks/register.tsx              +128 −14  ━━━━━━━━━━━━
  A hooks/limits.ts                  +96      ━━━━━━━━
  M tests/loopscope.test.tsx         +42  −9  ━━━━━
  M docs/reference.md                +17 −31  ━━━━
╰───────────────────────────────────────────────────────────
```

- 12 cells from 56 columns up; narrower, the row is today's. Scaled on the largest change among the rows drawn;
  added `success`, removed `error`, at least a cell for what is not zero, 12 in all at most. `+` and `−` in columns as
  wide as their widest. A dim row has a dim bar; a file with no figures, none.
- **Branch**: `--branch` on the `git status` already run, so no further process. `RepositoryFiles.branch`:
  `{ name, ahead, behind }`, from `# branch.head` and `# branch.ab` (absent with no upstream). `↑2 ↓1`, a zero left out.
  `(detached)` is said as git says it. The name goes through `printable`, as paths do.
- With one repository listed it is in the header, cut to 24 cells. `titleLine` drops the whole right part when it is
  too wide, so where the branch does not fit the header goes without the branch, not without its figures. With more
  than one, each repository's name line has its own.

## Now

```text
  · model   opus-5-5 xhigh  900 out        ▃▅▂▆   4   1.5s
  · files   Read auth/session.ts              ▪   1   0.8s
  ✗ shell   Bash npm test -- auth         ⊘⊘✗✗✗   5   0.8s
```

- From 50 columns, where the count is drawn: the main thread's last five ended calls of the station, the latest at the
  right: `▪` `success`, `✗` and `⊘` `error`. From the 120 calls kept. Five cells, flush right, blank where fewer.
- Where the model's row would be cut, the effort goes first, then the name: the phase says more.
- `model`: the output speed (`tokensPerSecond`) of the main thread's last five requests that have one, `▁` to `█` on
  the fastest of the five, `success`. `you` and `hooks`: blank.
- Effort after the model's name, on the `model` row only, wherever the name is drawn and from 50 columns.

## Context

```text
  ⇣167k ┤╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌▃╌╌╌╌╌╌╌╌╌╌╌▃╌╌╌╌╌╌╌╌╌╌╌╌
   150k ┤                 ▁▃▅▇██     ▁▂▃▆▇██        ▁▁▂▄
```

The row of the curve that `compactAt` falls in has it for a label, `⇣167k` in `suggestion`, and dim `╌` in its empty
cells up to the row's end, so the line shows with few requests too. The scale stays the window's. With auto-compaction
off the curve is today's.

## State

`TurnRow.cacheReadTokens`, `RepositoryFiles.branch`. The shape's tag moves on (`activity-15`).

## Accepted limits, for `known-issues.md`

- A burst after an idle stretch reads as `resets first` until the average catches up.
- A session's figures are as old as its last response; another session may have used more since.
- `resetsAt` less 5 h or 7 days as a window's start is an assumption: the engine gives no start.

- The branch is as of the last read: a push or a commit made outside the session shows at the next one.

## Not built

Samples of the last minutes; another session's fresher reading; a notification when a window fills early; the curve on
a scale of its own in a 1M window.

## Checks

Tests first, each failing before its code. At least:

- each state of the table, on both sides of each border, and 0%;
- for every `usedShare` and `goneShare` in steps of 1% that give *fills* or *resets first*, at both widths: color past
  the mark if and only if *fills*; no mark in any other state;
- on a plan with the footer off, the windows are in Limits or in Turns' header, never in both, never in neither, roomy
  and tight; with the footer on or a key, never in Turns' header;
- the bar's cells add up to its width for parts of very different sizes; two lines of names at 60 and at 36 columns;
- `changedFilesOf` and the branch on git's real output: an upstream, none, detached, no commit yet;
- Files' header at 36 columns with a long branch keeps its figures;
- every row exactly as wide as the pane at 36, 50, 56 and 60 columns (a Button's one less at its left).

Then live, in tmux at 60 and 36 columns: Limits on a plan with the footer off and on, an open turn, Files in a
repository with an upstream, the curve after a compaction or with its mark alone.

## As built

2026-12-16, in a detached worktree at de42b01 (`../loopscope-limits-and-bars`). `claude plugin test .`: 149 pass (111 before); `claude plugin validate . --profile directory` passes with no
warning. The coordinator's answers (Q1–Q11) are built as given.

- **Limits**: `hooks/limits.ts` (`limitWindow`, `limitBarCells`) and `limitsSection`. The layouts are tried in this
  order: roomy with Limits always (footer off), roomy, framed, unframed, unframed without Limits (`limitsWhen`:
  `always`, `filling`, `never`; the last added after the review of specs 1 and 2). In the test's seeded state the roomy pane holds
  Limits from 37 rows and stays roomy without it from 32: that state's heights, not a rule. A window with no `resetsAt`
  at 100% reads `reached`. Its short word is `full`: `reached` was cut to `reach…` at 36 columns beside a reset
  of five cells (found by the final review); the word is the owner's to choose. Where even the short words do not fit, both bars give up the
  cells missing, down to 4 (after the review): framed, a row may still be cut under 32 columns; from 32 (unframed,
  from 30, the narrowest pane) none is. The redraw: each drawing notes the last reset still to come among the windows it drew; the
  1 s timer clears it and writes its tick every 60 ticks while it is set, so the next drawing sets it again while a
  reset is to come, and with the pane closed the timer rests after one write (the coordinator's review).
- **A turn's time**: one departure. A part that would read `0.0s` (under 50 ms) counts as none: it is not named and
  has no cell. Seen live, auto mode's answers made `you 0.0s` and a request's few milliseconds of thinking made
  `think 0.0s`. The cells left over go to the parts furthest below their exact share, the earlier first.
- **Files**: `branchOf` in `files.ts`, with `--branch` on the `status` already run. The columns and the scale are
  shared by every row drawn, in all repositories. A file with no figures has no right part, as before. With no `+`
  drawn there is no `+` column, as for `−`. With several repositories a name row has its branch only where the name
  stays whole beside it (the header's rule); the spec says nothing of it.
- **Now**: a station's last calls in the order they are kept (by their start). The effort is the drawn step's own. The
  name still needs 40 columns and the footer off; the effort needs 50 as well.
- **Context**: as specified.
- Tests changed besides the new ones: the rows of a turn's time split (5 tests), of the stations (2) and of Files (3);
  the shape tag; the tool-row test counts a line of one run once, as the Files test already did.

Live in Claude Code 2.1.348 on the owner's plan, the pane at 61 columns and at 36 (its border dragged). Seen:
- Limits with the footer off and on, from real windows. The 5h window was at 89% and reset in under a minute
  (`resets first`, `┃` on the next-to-last cell); the idle pane redrew it as `reset passed` within the minute, then
  `0%` `measuring` (`…` at 36). The 7d window was at 45% and filling (`full in ~1d`, header `7d fills 3d before its
  reset`, dropped at 36). With the footer on, Limits stayed because 7d fills early. Turns' header read `0 turns`, then
  `1 turn`.
- An open turn: the bar and its names over two lines at 61 and three at 36, `84% cached`, `hooks 1.2s` at 15%. The
  `0.0s` names above were seen here, then were gone after the fix.
- Files: `main ↑1 · 2 files · +2`, a 12-cell bar on `calc.py`, none on an untracked file, the branch kept at 36.
- The curve's mark `⇣367k ┤` in a 1M window, `╌` to the row's end.
- Now: `opus-5-5 xhigh`, a speed strip of four requests, `▪` strips; none of them at 36.
- Colors, by `capture-pane -e`: the Limits bars (`success`, `warning`), `┃` bold with no color, `╌` dim; the turn's
  bar part by part; `▪` and the speed strip `success`.

Not seen live: a window `reached`; the footer on with no window filling; the short words in a wide pane; Limits giving
way in a full roomy pane; a branch behind, detached or with no upstream; the colors of Files' bar.

After the coordinator's review: `<1m` takes no `~` (`full in <1m`); `branchOf` stops at the first entry that is not a
header line, so a renamed file's old name cannot set the branch; the README says where the windows are when Limits is
not drawn; known-issues gains the cost of `--branch` in a far-diverged repository (from reading, not measured).

After the review of specs 1 and 2 (loopscope-reviewer-agent, the coordinator's rulings): Limits goes from the last
layout where it does not fit, that is where Turns would keep fewer than three rows (in the review's state at 17 rows
and under, where at 16 and 17 it would still have fitted the pane), so at 14 to 17 rows the pane is no longer taller
than its height for it; the bars give
up cells where the short words do not fit (a 7 d window in its last day, at 36 columns); a window not yet full reads
`99%` at most, through one helper (`wholePercent` in `limits.ts`) in Limits, Turns' header and the footer, so the
earlier test of `full in <1m` now reads `99%`. Tests of colors were added: Limits' bar in each state and past `┃` only while
it fills, a turn's bar part by part, `▪` `✗` `⊘`, Files' added and removed, the curve's `⇣`; each was seen to fail
with its color swapped (eleven mutants, one at a time, in a scratch copy), and the test of where Limits goes with the
layout without it removed, and with Limits always gone under title rules. Not fixed, in known-issues: the header and a
row can differ by a minute. `claude plugin test .` with both specs: 191 pass.

## Changed in 0.10.1 (owner, 2026-12-16 and 17)

- **Limits leaves the pane.** What it said that the footer did not, when a window will be full, is in the footer's
  window, only where that comes before its reset: `5h ━━━━┃━╌╌ 78% used · full in ~48m · resets 2h7m`. The bar keeps
  `┃` on the time gone by (2026-12-17). `resets first` is said nowhere. With the footer off, Turns' header has the windows' use, as in 0.9.1.
- **`tt · ttu · ot` leaves the footer** for the session's time, `session 1h12m`, from `$.session.usage().startedAt`.
  Nothing new is kept; the main thread's three totals are no longer (`activity-18`).
- An idle footer is redrawn once a minute, in place of the idle pane.
- **Now begins with the session's tokens by kind of work** (owner, 2026-12-17): a bar with the total over all requests,
  the rows beneath as its legend. Each request is split among what its prompt carries (`hooks/spend.ts`), so the kinds add up
  to the total. In every framed pane; the idle stations give way before it.
