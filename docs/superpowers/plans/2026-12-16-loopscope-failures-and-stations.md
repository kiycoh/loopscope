# Failures by kind, a station opened — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permissions' failed calls grouped by kind of error, and a press on a station of Now opening its failures,
time, typical time and slowest calls.

**Architecture:** The error's kind is made once, when a call ends (`toolEndOf` → `endTool`), by pure functions in a
new `hooks/failures.ts`, and stored on the call's row; the station totals become `{ calls, failed, ranMs }`, fed where
a call starts and ends. Permissions and Now draw from those, with the open rows fitted to what Turns can spare, as
Sessions and Permissions already do.

**Tech Stack:** TypeScript hooks module (`hooks/register.tsx`), the `claude-code/testing` kit, `claude plugin test`.

**Spec:** `docs/superpowers/specs/2026-12-16-loopscope-failures-and-stations-design.md`, with the coordinator's
answers of 2026-12-16: real error texts are captured live before any fixture, and any that contradicts the line rule
is reported before building; station rows keep `callText` with `Bash`; typical and slowest count the main thread
only; the summary line is packed over two lines; Now takes `itemRoom`.

**Where:** the worktree `../loopscope-limits-and-bars`, on top of spec 1, not committed. No code changes until the
coordinator's go.

## Global Constraints

- Visibility only: no new hook, no hook on `tool.call`, `tool.run` or `classic.PreToolUse`; every hook returns what
  `next(e)` answered. No network; no program but git, read-only, never awaited (this spec runs none). No dependency.
- Theme keys only (`claude`, `success`, `warning`, `error`, `suggestion`, `merged`, dim), text only.
- State shape tag `activity-15` → `activity-16`, once (Task 2); the tests' `seed` follows.
- No commit, tag, version bump or release. The owner's uncommitted files in the main copy are never stashed, cleaned,
  reset or checked out.
- Docs rule: `docs/features.md`, `docs/known-issues.md`, `docs/reference.md`, the README's samples if they change, the
  spec's "As built".
- Checks: `claude plugin test .` (149 pass at spec 1's end) and `claude plugin validate . --profile directory`.
- Live runs: few and short, `--model haiku`, in my own tmux session and scratch clone; the marketplace copy off for
  that process only.

## Review Focus

- An error that is not a string, or is empty, or holds only `Exit code N`: the kind is still a line (`Exit code N`,
  else `no message`), never `undefined` or `[object Object]`. (Task 2 test)
- A failure word inside a path or URL (`src/errors.ts`, `…/not-found/…`) does not pick the line: words are tested on
  the line with URLs and paths masked. (Task 2 test)
- A control character in an error drawn as `?`: the kind goes through `printable`. (Task 2 test)
- An opened station whose running call ends in a tight pane: its row and open rows stay, and the layout does not move.
  (Task 4 test)
- A call refused after its check (an `err` taken as a refusal by `endTool`) has no kind and is not a failure of its
  station. (Task 3 test)

---

### Task 1: The real errors, captured live

**Files:** Create (scratchpad, not the repo): a scratch clone, a 30-line stdio MCP server, a capture file.
Test: none yet. The fixtures of Task 2 are pasted from what this task captures.

- [ ] **Step 1: Set up**, all in my session's scratchpad:
  - a clone of a scratch bare repository with `calc.py`, a `test_calc.py` with one passing and one failing `unittest`
    test;
  - `fail_mcp.py`: a stdio MCP server, standard library only, with one tool `lookup` that always answers
    `isError: true` with the text `Record 4711 not found at /srv/data/records.db`.
- [ ] **Step 2: One run**, `claude -p --model haiku` in the clone, with:
  - `--strict-mcp-config --mcp-config` naming `fail_mcp.py` alone, so the owner's servers are not loaded;
  - `--settings` holding a `PostToolUseFailure` hook (matcher `*`) whose command appends its stdin to a JSONL file in
    the scratchpad, and turning the marketplace copy of loopscope off;
  - `--allowedTools` for `Bash`, `Edit`, `Read` and the MCP tool;
  - a prompt that makes these calls one at a time and fixes nothing:
    1. `python3 -m unittest test_calc` (a test runner's failure);
    2. `nosuchcommand-xyz --version` (a missing command);
    3. `sh -c 'exit 3'` (only an exit code);
    4. an Edit of `calc.py` whose `old_string` is not in it;
    5. a Read of `missing.py`;
    6. the MCP tool `lookup`.
- [ ] **Step 3: Read every captured `error` whole.** Check each against the line rule and the mask. Note what the
  engine sends that is not a string, and whether the MCP error arrives as `PostToolUseFailure` at all.
- [ ] **Step 4: Report to the coordinator** the six texts, the kind the rule gives each, and any case that contradicts
  the rule. **Stop there** if one does; otherwise go on to Task 2.

The capture reads the settings hook's stdin. That is the same event object the mod's `classic.PostToolUseFailure`
receives (`ClassicEvent` mirrors it): an assumption, checked against the engine's types before the run.

### Task 2: `hooks/failures.ts`, the kind of an error

**Files:**
- Create: `hooks/failures.ts`
- Test: `tests/loopscope.test.tsx`

**Interfaces:**
- Produces: `errorKindOf(error: unknown): string`. The line, masked, through `printable`, at most 120 characters.
  - A string is read as it is; anything else as its JSON, `undefined` as an empty text.
  - An empty result gives `no message`.

**Decisions:**
- **Cleaning:** colour codes (`\x1b[…m`) and the `<tool_use_error>` tags come off first.
- **Lines skipped:** blank ones, and those that are only `Exit code N`.
- **The line:** the first that names a failure, else the first; with none left, `Exit code N` as given.
  - The words, any case: `error`, `failed`, `cannot`, `not found`, `no such`, `denied`, `invalid`, `exception`,
    `does not exist`.
  - They are tested on the line with URLs and paths already masked.
  - `0 failed` names no failure: a word right after a lone `0` (`\b0 failed`) does not count, so `10 failed` still
    does (Q13 for `0 errors`).
- **Mask, in this order:**
  1. URLs (`\w+://\S+`).
  2. Paths: a token starting `/`, `~/`, `./` or `../`, or one with a `/` and a `.` in it (`src/errors.ts`).
     `Input/output error` stays as it is (Q11).
  3. UUIDs.
  4. Hexadecimal ids of 7 or more characters with a digit in them.
  5. Numbers.

  Each becomes `#`, and runs of `#` with only spaces or separators between them stay as they come.

- [ ] **Step 1: Write the failing tests.**
  - `pure: the kind of each real error`: the six texts of Task 1, each to the kind the rule gives. Sample: a runner's
    `Tests: 3 failed, 5 passed` becomes `Tests: # failed, # passed`.
  - `pure: the line is picked by its words, not by a path`: `see src/errors.ts\nTypeError: x is undefined` gives
    `TypeError: x is undefined`; `Tests: 0 failed, 4 passed\nlint: 2 errors` gives `lint: # errors`;
    `Tests: 10 failed, 0 passed` gives `Tests: # failed, # passed`; `read: Input/output error` stays whole.
  - `pure: what is left when nothing names a failure`:
    - `Exit code 1` alone gives `Exit code #`. Numbers are masked: one kind per tool for any exit code. This rule is
      mine; see Q3.
    - `''`, `undefined` and `{ code: 5 }` give `no message`, `no message` and `{"code":#}`.
  - `pure: masks`:
    - `GET https://x.dev/a?id=9 failed: 404` gives `GET # failed: #`.
    - A UUID, `deadbeef1`, a path with spaces cut at the first space, and `\u001b[31m` stripped; a lone `\u0007` drawn
      as `?`.
    - 200 characters cut to 120.
- [ ] **Step 2: Run** `claude plugin test .`. Expected: cannot import `../hooks/failures`.
- [ ] **Step 3: Implement.** **Step 4: Run.** Expected: all pass.

### Task 3: The state — a call's kind, a station's totals

**Files:**
- Modify: `types/index.d.ts`
  - `ToolRow.errorKind?: string`.
  - `type StationTotals = { calls: number; failed: number; ranMs: number }`.
  - `Activity.stations: Record<string, StationTotals>`.
- Modify: `hooks/register.tsx`
  - `ToolEnd.kind`, set in `toolEndOf` from `errorKindOf(e.error)`.
  - `endTool`:
    - sets `errorKind` when the status stays `err`;
    - for a main-thread call adds `failed` (status `err`) in the `ended` step, beside `outcomes`, before the early
      return on `ranAt`, so a station's failures never disagree with `outcomes.err`;
    - adds `ranMs` after that return: the same `ranMs` the turn's `tools` takes, only with `ranAt` known.
    - Callers: line 612 (the classic events, through `toolEndOf`), 562 (`ok` or `deny`), 2692 (`deny`). An `err`
      always comes through `toolEndOf`, so it always has a kind.
  - `addCall`: `calls + 1`.
  - The shape tag: `activity-16`.
  - Readers: Now's count and `isUsed` (`a.stations[station]?.calls`), and Now's header sum.
- Test: `tests/loopscope.test.tsx`
  - `storedActivity` (`stations: { shell: { calls: n, failed: 0, ranMs: 0 } }`).
  - Every seed that sets `stations` (3 tests).
  - The `seed` tag.

**Interfaces:** Produces `StationTotals`. `ToolRow.errorKind` is read by Task 4, `Activity.stations` by Task 5.

Readers of `stations` today: `addCall`, `nowSection`'s count and `isUsed`, Now's header. Spec 1's strips read
`a.tools`, not `stations`. The store's rows do not carry it (`hooks/sessions.ts` has no reference).

- [ ] **Step 1: Write the failing tests.**
  - `a failed call keeps its kind; a refused one has none`, driven by events:
    - a Bash call ended by `PostToolUseFailure` with the test runner's text gets `errorKind` as Task 2 gives it, and
      `error` stays its first sentence;
    - a call asked about and then failing before it ran is `deny`, with no kind.
  - `a station counts its calls, its failures and its run`:
    - three Bash calls: ok 2 s, err 1 s, and one asked about, approved after 5 s, that ran 3 s;
    - expected: `stations.shell` is `{ calls: 3, failed: 1, ranMs: 6_000 }`;
    - a subagent's call adds nothing;
    - an `err` with no `duration_ms` and no verdict (no `ranAt`) still adds to `failed`, and nothing to `ranMs`.
- [ ] **Step 2–4: RED, implement, GREEN.** The existing Now and header tests pass unchanged.

### Task 4: Permissions — failed calls by kind

**Files:** Modify `hooks/register.tsx` (`permissionsSection`, `permissionItem`, `groupItems`). Test:
`tests/loopscope.test.tsx`.

**Decisions:**
- **The `failed` row:** `✗ failed (N)`, then `  3 kinds` dim; left out with one kind.
- **Opened, a row per kind:**
  - `key: perm/err/<hashText(tool + '\0' + kind)>`, `opens: true`;
  - line: `ITEM`, `✗ ` (error), the tool as Permissions names it, two spaces, the kind;
  - right: `×N` and two spaces, then the `clockTime` of the latest call's end (`startedAt + durationMs`);
  - order: the most calls first, then the latest.
- **A kind opened:** its calls, the latest first, as `permissionItem` draws them, indented two cells further.
  `permissionItem` takes the indent as an argument. Each call opens as now: `perm/err/<hash>/<id>`, with details and
  the transcript brought into view.
- **`groupItems(items, open, total, kept = items.length)`:**
  - `… N not kept` is `total − kept`, so for `failed` it counts calls (`outcomes.err` less the `err` calls kept);
  - `MAX_GROUP_ITEMS` applies to kinds, and to an open kind's calls.
- A call with `status: 'err'` and no `errorKind` falls under the kind `no message`. That can only be state written
  before Task 3, and the shape tag throws such state away.
- The other groups are unchanged.
- **Paths today:** only the group key `perm/${group.key}` is built (line 1691); no Turns `target` points into
  Permissions. The tests that press `perm/ok`, `perm/deny` and `perm/ok/tu-build` (lines 511–522, 620, 2267) are
  unchanged. So is line 617's `✗ failed (4)`: its seeded calls have no kind, so they form the one kind `no message`.
  No existing test opens `perm/err`.

- [ ] **Step 1: Write the failing tests.** Seeded, with the kinds from Task 2's fixtures.
  - `failed calls by kind, as the spec draws it`: seven failures in three kinds (5, 1, 1). Opened at 60 columns:
    - `✗ failed (7)  3 kinds`;
    - the kind rows in order, with `×5` and the latest time.
  - `a kind opened lists its calls, and a call opens as before`:
    - pressing `perm/err/<hash>` lists 5 calls, latest first;
    - pressing one shows its details, and `ui.scroll` is asked for its id.
  - `one kind has no count of kinds`: `✗ failed (2)` and nothing after it.
  - `failed calls no longer kept are counted as calls`: `outcomes.err` 130 with 7 kept gives `… 123 not kept` under the
    kinds.
  - `every Permissions row is as wide as the pane at 36 and 60 columns`, with a 120-character kind.
- [ ] **Step 2–4: RED, implement, GREEN.**

### Task 5: Now — a station opened

**Files:** Modify `hooks/register.tsx` (`nowSection(v, itemRoom?)`, `View.stationKept`, the Pane's `sectionsOf`).
Test: `tests/loopscope.test.tsx` (new tests; station-row tests at lines 564, 748–755, 817, 844, 3301–3306 change).

**Decisions:**
- **Station rows as buttons:** the rows of `STATIONS` get `key: station/<name>` and `opens: true`. `you`, `model` and
  `hooks` stay plain. A button's text starts one cell in, so the tests pinning `^ {2}· files` read `^ · files`.
- **Opened**, in this order, through `fitRows(rows, itemRoom, open, [0, rows.length])`, before what sits under the
  station today. Given the whole list as its block, `fitRows` keeps a pressed slowest call and the first row, cuts the
  others from the end with `…`, then the open call's details with `…`. Without a block it keeps the first rows and
  stops, unmarked, and could drop the pressed call from under the press (Q12).
  - **The summary:** `N failed` (`error`), `D in all`, `typical T`, joined with ` · `, dim, packed over two lines
    where it does not fit (`packedLines`, Spec 1). A part with nothing to say is left out:
    - `failed` when 0;
    - `in all` when 0;
    - `typical` under three calls.
  - **Runs:** taken from the main thread's ended calls of the station among those kept, refused ones out, each with a
    known run (`startedAt + durationMs − ranAt`).
    - **Typical:** the median of those runs; with an even count, the mean of the two in the middle.
    - **Slowest** (when there are two or more runs): a `slowest` row (dim), then the three longest, each with
      `key: station/<name>/<id>`, toolDetails, `transcriptId`.
    - **Each slowest row:** line `ITEM` + `secs(run).padStart(6)` + `  ` + the status icon in its colour + `callText`;
      right `clockTime(startedAt)`.
  - **Nothing ended:** `no call ended yet` (dim), when no call of the station has ended in the session: `failed` and
    `ranMs` 0 and none kept.
- **Where they go:** in `add`, the station row, then its open rows at `ITEM`, then what is under it today. `cap`
  (4, 2 or 1 by layout) limits only what `putUnder` puts there: agents' rows, `▲ stuck`, `↻`. The open rows are not
  under it.
- **Layout:**
  - **The row stays listed:** `add` lists a row when it is at work, has rows under it, or is used in a roomy pane;
    `station === v.stationKept` is a fourth reason. `View.stationKept` is the station named by the open path (`station/<name>…`), in both
    passes. A tighter pane lists that station's row even when it is not at work, so the layout chosen with every row
    closed counts it. Its call ending then never moves the layout.
  - **Room:** the open rows take `itemRoom`, as Sessions and Permissions do.
- **Pressing a station not listed** is impossible: an unlisted row cannot be pressed.

- [ ] **Step 1: Write the failing tests.**
  - `a station opened, as the spec draws it`, at 60 columns: `shell` with 23 calls, `failed: 4`, `ranMs` 6m12s, and
    kept runs giving `typical 3.1s`. Expected:
    - `4 failed · 6m12s in all · typical 3.1s`;
    - `slowest`;
    - three rows ending `09:12`, `09:17`, `09:20`.
  - `a press on each kind of station`:
    - each `STATIONS` row opens;
    - `model`, `you` and `hooks` have no key;
    - a station with nothing ended says `no call ended yet`;
    - one ended call gives the summary and no `slowest`.
  - `a slowest call opens as a call does`: its details, and `ui.scroll` asked for its id.
  - `a wait for approval is left out of a run`: a call approved after 5 s that ran 1 s shows `1.0s` among the slowest,
    and `in all` adds 1 s.
  - `an open station whose call ends in a tight pane stays, and the layout does not move`:
    - a pane of 24 rows: `shell` at work, opened;
    - its call ends;
    - the row and its open rows are still drawn, the frames the same, and no line past 24.
  - `a pane too short for the open rows cuts them, marked`: 14 rows; the summary stays, the rest is cut from the end
    and marked `…`. With the third slowest call pressed, that call stays and its details are cut with `…`.
  - `every Now row is as wide as the pane at 36 and 60 columns`, with a station open.
- [ ] **Step 2–4: RED, implement, GREEN.**

### Task 6: Docs, live check

**Files:**
- `README.md`: the Now and Permissions bullets.
- `docs/reference.md`:
  - the Now and Permissions rows;
  - glossary: `3 kinds`, `×5`, `typical`, `in all`, `slowest`;
  - a sample of each, pasted from the tests' output.
- `docs/features.md`:
  - Now: "rows not pressable" (0.6) struck through and replaced, as the spec's decision 2 says;
  - Permissions: failed by kind.
- `docs/known-issues.md`: the spec's two accepted limits, and what live does not show.
- The spec's "As built", in the main copy.

- [ ] **Step 1:** `claude plugin test .` and `claude plugin validate . --profile directory`. Expected: all pass; validate
  as before.
- [ ] **Step 2: Live**, in my own tmux session, `--model haiku`, the scratch clone, the pane at 60 and at 36 columns
  (the border dragged):
  - the same command failing between others, `failed` opened to its kind and one of its calls;
  - `shell` opened while a command runs (`sleep 20` between two quick ones), and again once it has ended.

  `capture-pane` before every Enter. Report what was seen and what was not.

## Questions, each with the answer I would pick

1. **Capture method (Task 1).** A settings hook writing stdin to a file, in one `claude -p --model haiku` run, with a
   scratch MCP server loaded alone (`--strict-mcp-config`).
   - Its MCP text is mine. What the capture shows is the engine's wrapping.
   - *Pick:* as written. The alternative is a throwaway mod storing `e.error` in `$.store`: exact, but more to set up.
2. **When the last of a kind was:** its end (`startedAt + durationMs`), not its start as for the slowest.
   *Pick:* its end; the failure happened then.
3. **`Exit code N` with the number masked:** one kind per tool however it exits.
   *Pick:* masked, as the rule says ("then numbers"). Masking them is what keeps `exit 1` and `exit 2` one kind.
4. **The open station kept listed in the closed pass (`View.stationKept`).** Without it, in a tighter pane, the end of
   the open station's call takes its row out of the layout count while the drawing keeps it: one row more than the
   layout counted, taken from Turns. *Pick:* the field.
5. **Indent of the calls under an open kind:** two cells further than the kinds. *Pick:* yes, with `permissionItem`
   taking the indent.
6. **Typical with an even count:** the mean of the two middle runs. *Pick:* yes.
7. **A call with no known run** (no `ranAt`): out of typical and slowest, as it is out of a turn's `tools`. *Pick:*
   yes; it is rare, since `ranAt` is set at an allow.
8. **Colours:** `N failed` in `error`, the rest of the summary dim; the slowest rows as Permissions' items (icon in
   its colour, the call plain, the time dim). *Pick:* yes.
9. **An empty error:** the kind `no message`. *Pick:* yes.
10. **Live:** one capture run (Task 1) and one check run (Task 6), both on haiku, a few calls each. *Pick:* yes.
11. **Which tokens are paths.** "A token with a `/`" would turn `Input/output error` into `# error`.
    *Pick:* a token starting `/`, `~/`, `./` or `../`, or with both a `/` and a `.` in it. A bare `src/lib` stays
    unmasked, and two errors naming two such folders are two kinds.
12. **`fitRows` for an open station, given the whole list as its block.** Sessions and Permissions call it without
    one: they cut silently and can drop a pressed item.
    *Pick:* the block, for the station only. Changing Sessions and Permissions is outside this spec.
13. **`0 errors` like `0 failed`** (`Found 0 errors.`): any failure word right after a lone `0` names no failure.
    *Pick:* yes. Otherwise a TypeScript run that passes but fails on something else picks the wrong line.
