# KOZMOS and four Kilimcinin plugins, read for loopscope

Date: 2026-12-16. Asked by the owner: read both backends and drawings, collect the product functions loopscope could
take and the restyling of the pane. Nothing here is built.

Owner, 2026-12-16: the functions and restylings below are approved, and so is a press on a station, which reverses
"rows not pressable" (0.6). Then, on the samples: bars with the line, and the lanes as A, inside the open turn. What is
built follows the specs, which differ from here in places:
[limits and bars](../superpowers/specs/2026-12-16-loopscope-limits-and-bars-design.md),
[failures and stations](../superpowers/specs/2026-12-16-loopscope-failures-and-stations-design.md),
[lanes](../superpowers/specs/2026-12-16-loopscope-turn-lanes-design.md).

Read: [ersinkoc/claude-mods](https://github.com/ersinkoc/claude-mods) at `6edc369` (KOZMOS, 49 mods, MIT) and
[KilimcininKorOglu/claude-code-mods](https://github.com/KilimcininKorOglu/claude-code-mods) at `a8f533e`
(`limit-watch`, `sidebar`, `subagent-ledger`, `session-watch`, MIT). In KOZMOS the mods nearest to loopscope were read
in part or whole (hourglass, hivemind, spectra, bridge, blackbox, faultline, verdict, gitscope, stamp, the shared kit);
the others from their README entry and the list of hooks and engine calls. No mod was installed or run.

## In short

1. KOZMOS is worth taking for its drawings, not for its sources: 35 of its 49 mods hook `tool.call`, which loopscope
   never does. Most of what those drawings show is already in loopscope's `Activity`.
2. The one function loopscope lacks and can have at no cost is the **pace of the limit windows**: whether a window
   fills before it resets. It needs no history, no network and no new hook.
3. Five restylings need only text and theme colors: the limit bars, a turn's time, the changed files, the last calls
   of a station, the compaction mark on the curve.

## Functions to take

Each from data loopscope has, or from a call it already makes.

### 1. Limits: will the window fill before it resets

From `hourglass` and `limit-watch`. Today loopscope shows `5h 78% · 7d 34%` in Turns' header, and no pace.

```text
╭─ Limits ─────────────── 5h fills 1h18m before its reset ──
  5h ━━━━━━━━━━━┃━━━━╌╌╌╌  78%  full in ~48m   resets 2h7m
  7d ━━━━━━━╌┃╌╌╌╌╌╌╌╌╌╌╌  34%  resets first     resets 4d
╰───────────────────────────────────────────────────────────
```

- The bar is the share used. The mark `┃` is the share of the window's time gone by. Color past the mark means the
  window is being used faster than it passes: at that average it fills before its reset. Nobody needs to read the
  words for it.
- The mark and the words cannot disagree: `used ÷ time gone > 1` and "fills before the reset" are one inequality.
- Source: `RateLimitState` (`percentUsed`, `resetsAt`) and the window's length, 5 h or 7 days. Nothing is stored.
- The average of the window so far, on both windows. For the weekly one that is `limit-watch`'s rule: it
  measured what a pace from a few busy hours does (4% after 2.4 of them read as full in 2d 8h). `hourglass` still takes
  the weekly pace from as little as ten minutes of samples.
- For the 5-hour one both projects use recent samples (the last 60 or 90 minutes); the average is a simplification
  proposed here. It misses a burst after an idle stretch, which reads as safe at first. Samples kept in the session, as
  `contextFills` is, would catch it.
- Nothing is forecast early in a window: `limit-watch` waits 24 h on the weekly one, `hourglass` 10 min on its average.
- Limits: an idle session's figures are as old as its last response. Another active session's row already carries
  fresher ones (`PeerRow.limits`). A spend limit has no known length, so no mark.
- One home per fact: the windows leave Turns' header. With the footer on they are the footer's, so the box would show
  only while a window is to fill early.
- Costs five rows with frames.

At 36 columns:

```text
╭─ Limits ──────────────────────────
  5h ━━━━━┃━━╌╌  78%  ~48m    2h7m
  7d ━━━╌┃╌╌╌╌╌  34%  ok        4d
╰───────────────────────────────────
```

### 2. Subagents: who spent what, and who started whom

From `hivemind` and `subagent-ledger`. The running ones stay on Claude Code's rows, as decided in 0.4; this is the
`agents` group of an open turn.

- The costliest first, each with its share of the costliest one's tokens.
- A subagent started by another sits under it. `parentAgentId` is already kept and never drawn.
- The tokens of all its requests (`loops`). Today the row has the engine's own count, its *latest* request's input and
  all its output, which understates a long run.

### 3. Failures by kind

From `faultline`. An open `failed` group lists every call, so seven failures of three kinds take seven rows. Grouped by
their error with paths, ids and numbers masked, they take three, with a count and the last time. Not the same as
`STUCK`, which wants three in a row: this also finds an error that comes back between other calls.

- Source: the error a failed call's classic event carries. Loopscope keeps its first sentence, with the lines joined, so
  a shell command's output runs into it. `faultline` picks the line that says what went wrong; that choice has to be
  made when the event arrives, and kept on the row.
- Only the calls kept (120) can be grouped. The sample below is how it could read, not what is kept today.

### 4. Small facts

- **Branch, ahead and behind**, in Files' header (`gitscope`, `session-watch`, `bridge`): `--branch` on the
  `git status` loopscope already runs, so no further process; `changedFilesOf` already skips the lines it adds.
  Counting ahead and behind costs time in a large repository; `--no-ahead-behind` gives up the figures.
- **Cache share** of a turn (`session-watch`'s `CH`, `relay`): `cacheRead` is on each request, but only the latest 40 are
  kept, so a turn needs a counter of its own, as `tokensIn` is.
- **Effort** beside the model (`bridge`, `session-watch`): kept on each request, shown today in its details only.

## Restyling the pane

All in text and theme keys, so every surface and theme keeps working. Samples are 60 columns wide; the figures are
made up.

### How KOZMOS draws, and what fits here

| Technique | Where | In loopscope |
| --- | --- | --- |
| Bars of eighth blocks, `█▌░` | `bridge`, `hourglass`, `tokenomics` | Plain text: fits as it is. |
| Sparkline, `▁▃▅` | `hivemind`, `hourglass`, `bridge` | Plain text: fits. The curve uses the same glyphs. |
| Line graph in braille, two points a cell | `spectra`, `gearbox`, `relay` | Plain text: fits. Twice the points of the curve in the same width. |
| Raster of colored cells, half blocks as pixels | `hourglass`, `spectra`, `blackbox` | Terminal only: another drawing is needed elsewhere. |
| Motion in a `Client` module | `halo`, `heartline`, `orrery` and other bands | No hook per frame, but a module and a state of its own. Nothing in the pane asks for it. |
| SVG cards, 44 mods of 49 | every sidebar in the desktop app | A second renderer. |

### Line or blocks

The owner's choice, as it sets the look of every bar below. The samples use `━`, which loopscope's footer has already.
KOZMOS's blocks are heavier and read from farther away, and move in eighths of a cell:

```text
╭─ Limits ─────────────── 5h fills 1h18m before its reset ──
  5h ███████████┃████░░░░  78%  full in ~48m   resets 2h7m
  7d ███████░┃░░░░░░░░░░░  34%  resets first     resets 4d
╰───────────────────────────────────────────────────────────
```

### A turn's time, as a bar

From `blackbox`. The colors are the state line's: thinking, writing, calling, waiting on you.

```text
╭─ Turns ──────────────────────────────── 5h 78% · 7d 34% ──
  ▶ 7  fix the auth tests        4m12s  412k in · 3.1k out
    model 1m38s · tools 1m41s · you 48s · hooks 3.0s
    model: think 52s · write 32s
    requests (9)
    calls (14)
    agents (3)
      ✓ Explore  map the auth flow         38k tokens  42s
      ⟳ reviewer  session module         61k tokens  1m20s
      ✓ Explore  find the parser          12k tokens  9.0s
    hooks (6 runs · 3.0s)
╰───────────────────────────────────────────────────────────
```

```text
╭─ Turns ──────────────────────────────────────── 7 turns ──
  ▶ 7  fix the auth tests        4m12s  412k in · 3.1k out
    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    wait 14s  think 52s  write 32s  tools 1m41s  you 48s
    requests (9)  91% cached
    calls (14)
    agents (3)  1 at work · 344k tokens
      ⟳ reviewer  session module     ━━━━━━━━  210k  1m20s
      └ ✓ Explore  find the parser   ━╌╌╌╌╌╌╌   38k   9.0s
      ✓ Explore  map the auth flow   ━━━━╌╌╌╌   96k    42s
    hooks (6 runs · 3.0s)
╰───────────────────────────────────────────────────────────
```

The names wrap onto a second row when they do not fit (`packed` does it): long times at 60 columns, always at 36. Time
in hooks, when it is under 2% of the sum as here, is said on the `hooks` row alone. Tools that ran side by side each count, as they do now, so the bar shows shares of the sum, not of the clock.

### The last calls of a station

From `faultline`'s strip and `relay`. In Now, the last five calls or so by outcome, and the main model's output speed
over its last requests. From 50 columns, where the count is drawn. Failures differ in shape too, not in color alone. The strip takes
eight cells from the call's text.

```text
╭─ Now ────────────────────────────────────────── 6 calls ──
  · model   opus-5-5  900 out                     4   1.5s
  · files   Read auth/session.ts                  1   0.8s
  ✗ shell   Bash npm test -- auth                 5   0.8s
    ▲ stuck  main  Bash npm test -- auth          ×3  2.4s
╰───────────────────────────────────────────────────────────
```

```text
╭─ Now ────────────────────────────────────────── 6 calls ──
  · model   opus-5-5 xhigh  900 out        ▃▅▂▆   4   1.5s
  · files   Read auth/session.ts              ▪   1   0.8s
  ✗ shell   Bash npm test -- auth         ⊘⊘✗✗✗   5   0.8s
    ▲ stuck  main  Bash npm test -- auth          ×3  2.4s
╰───────────────────────────────────────────────────────────
```

### Files, with the size of each change

From `gitscope`. Scaled on the largest change; left out in a narrow pane.

```text
╭─ Files ───────────────────────────── 4 files · +283 −54 ──
  M hooks/register.tsx                            +128 −14
  A hooks/limits.ts                                    +96
  M tests/loopscope.test.tsx                        +42 −9
  M docs/reference.md                              +17 −31
╰───────────────────────────────────────────────────────────
```

```text
╭─ Files ─────────────────── main ↑2 · 4 files · +283 −54 ──
  M hooks/register.tsx              +128 −14  ━━━━━━━━━━━━
  A hooks/limits.ts                  +96      ━━━━━━━━
  M tests/loopscope.test.tsx         +42  −9  ━━━━━
  M docs/reference.md                +17 −31  ━━━━
╰───────────────────────────────────────────────────────────
```

### Where the context compacts

From `spectra`. The top of the scale says at which fill compaction comes, and its row is dotted.

```text
╭─ Context ─────────────────────────── 124k of 200k · 62% ──
  ⇣167k┤╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌▃╌╌╌╌╌╌╌╌╌╌╌▃╌╌╌╌╌╌╌╌╌╌╌╌
   150k┤                 ▁▃▅▇██     ▁▂▃▆▇██        ▁▁▂▄
   100k┤             ▂▄▅███████ ▁▄▅▆███████  ▂▃▄▅▆▇████
    50k┤▄▄▄▄▄▄▄▄▅▅▅▅▆███████████████████████▇██████████

  ⇣ compacted 09:17  168k → 41k
╰─ compacts in ~6 req
```

### Failures by kind

```text
╭─ Permissions ────────────────────── 3 asked · 2 refused ──
  ✓ success (41)
  ✗ failed (7)
      ✗ Bash  npm test -- auth                        0.8s
      ✗ Bash  npm test -- auth                        0.8s
      ✗ Bash  npm test -- session                     0.8s
      ✗ Bash  npm test                                0.8s
      ✗ Bash  npm test                                0.8s
      ✗ Edit  auth/session.ts                         0.1s
      ✗ Read  auth/token.ts                           0.1s
  ⊘ refused (2)
╰─ you answered in 24s
```

```text
╭─ Permissions ────────────────────── 3 asked · 2 refused ──
  ✓ success (41)
  ✗ failed (7)  3 kinds
      ✗ Bash  Exit code 1 Tests: # failed, # p…  ×5  09:17
      ✗ Edit  String to replace not found        ×1  09:12
      ✗ Read  File does not exist                ×1  09:04
  ⊘ refused (2)
╰─ you answered in 24s
```

### A station, opened

From `gearbox`. Approved by the owner on 2026-12-16. Failures and time in all want a counter per station; the typical
time and the slowest calls come from the 120 calls kept. A press on one of these brings its row into view.

```text
╭─ Now ───────────────────────────────────────── 41 calls ──
  · model   opus-5-5 xhigh  900 out        ▃▅▂▆  12   1.5s
  ● shell   npm run build                 ▪▪✗▪▪  23    12s
      4 failed · 6m12s in all · typical 3.1s
      slowest
       1m48s  ✓ npm run build                        09:12
         52s  ✗ npm test                             09:17
         41s  ✓ npm test -- auth                     09:20
  · files   Edit auth/session.ts          ▪▪▪▪▪  18   0.1s
╰───────────────────────────────────────────────────────────
```

### Lanes per agent over a turn (A chosen)

From `blackbox`. A: in the open turn, only when it had subagents. `main` stands in for the time bar and the others for
the bars of spend, so the one row added is the minutes'.

```text
╭─ Turns ──────────────────────────────────────── 7 turns ──
  ▶ 7  fix the auth tests        4m12s  412k in · 3.1k out
               0      1m     2m     3m
    main       ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    reviewer          ━━━━━━━━━━               210k  1m20s
    └ Explore              ━━                   38k   9.0s
    Explore           ━━━✗━                     96k    42s
    wait 14s  think 52s  write 32s  tools 1m41s  you 48s
    requests (9)  91% cached
    calls (14)
    hooks (6 runs · 3.0s)
╰───────────────────────────────────────────────────────────
```

```text
╭─ Turns ──────────────── 7 turns ──
  ▶ 7  fix the auth tests    4m12s
            0    1m   2m   3m
    main    ━━━━━━━━━━━━━━━━━━━━━
    reviewer     ━━━━━━━
    └ Explo…         ━
    Explore      ━━✗━
╰───────────────────────────────────
```

B: in a pane of its own, as the diff. Whole names and nearly twice the detail, for one more press.

```text
turn 7 · fix the auth tests                           4m12s
  0            1m            2m           3m           4m
  main                                       1m41s in calls
  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  reviewer  session module                      210k  1m20s
                ━━━━━━━━━━━━━━━━━━
  └ Explore  find the parser                     38k   9.0s
                          ━━
  Explore  map the auth flow  1 failed           96k    42s
                ━━━━━✗✗━━━

  wait 14s  think 52s  write 32s  tools 1m41s  you 48s
```

Either needs a record of its own: with 40 requests and 120 calls kept, a long turn would lose its start. A request's
thinking and writing are kept as sums, not as moments, so their order inside one is approximate.

### What I would not copy

The builder's opinion, for the owner to overrule.

- **A color per kind of tool.** KOZMOS draws Bash green and Edit yellow. In loopscope green means it went well and
  yellow means look here.
- **Fixed hex colors.** They ignore the person's theme, the light one first. Loopscope's drawings use theme keys.

## Needs the owner's yes

| What | From | What it would change |
| --- | --- | --- |
| Test, type and lint results | `verdict` | Reads the text of results, which loopscope only measures. One set of patterns per runner to keep up. |
| A receipt on the line that closes a turn | `stamp` | Rewrites a line of Claude Code's own (`TurnDuration`, terminal only). The line has no turn id, so it is matched by duration. |
| A drawing of its own in the desktop app | KOZMOS | A second renderer in SVG, with its own tests. The largest of all. |

Already in [ideas](../ideas/README.md): another session's fill, notes on tool rows, names from Claude Code's registry.

## Left out

| What | From | Why |
| --- | --- | --- |
| Weekly limits per model | `limit-watch` | A network request to an endpoint with no documentation. Loopscope sends nothing. |
| A tool and notes for the model, frugal mode, compaction | `limit-watch`, `sidebar`, `thrift`, `ballast` | They act on the session. Loopscope only watches. |
| CPU, memory, GPU | `bridge`, `vitals` | Other programs than git, and not about the loop. |
| Thinking tokens | `session-watch` | Read from the transcripts with `head` and `tail`. Loopscope does not read transcripts. |
| Days, streaks, medals | `mosaic`, `tokenomics`, `laurels` | History. Loopscope is live only. |
| Dollars by model | `hivemind`, `tokenomics` | A price table in the code, with a default for a model it does not know. Loopscope has the engine's estimate. |
| The context as a grid or by category | `spectra` | Offered and turned down on 2026-12-14 for the curve. |

## Backend notes

**KOZMOS.** Each mod keeps its state in module variables and publishes a snapshot to `$.state` only when its JSON
changed; a drawing only reads it. The shared kit (palette, gauges, sparkline, braille graph, raster) is copied into all
49 mods by a script, as a module may only import from its own plugin. The terminal and the desktop app are drawn by
separate code: text, or a raster of cells, against SVG with its own motion and light and dark themes.

**Kilimcinin.** One file of pure functions and one of hooks per plugin. `sidebar` gives every mod a noun,
`$.sidebar.set`, and draws all their sections in one pane; each mod falls back to a line in the transcript. A stored
value of an unknown shape is reported, never trusted. A line is written when a state changes, not when a figure drifts.

For loopscope: publishing only what changed would close a known issue, "State is written when nothing changed".

**`sidebar` itself** is a board for other mods, so there is little to take as a function. Two things are worth knowing: a
button on a line of its own, and the pane as plain text on request (`/sidebar snapshot`), to paste into a report.
Loopscope could write a section into it, but its own pane shows more.

## Not checked

- Nothing was run, in Claude Code or in a test. The samples are drawn by a script at 60 and 36 columns, not by the mod.
- `resetsAt` minus 5 h or 7 days as a window's start is both projects' assumption, not documented.
- Limits at 0%, at 100%, and while nothing is forecast yet: not drawn.
- KOZMOS's bands above the prompt were read about, not looked at.
- The restyled rows' cost in a pane of 20 to 30 rows, where a section may lose its frame.
