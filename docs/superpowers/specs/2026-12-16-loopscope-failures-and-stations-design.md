# loopscope: failures by kind, a station opened

Status: owner's decisions of 2026-12-16, taken in conversation on the samples of the
[research](../../research/2026-12-16-kozmos-and-kilimcinin.md). Not built. Second of three, after
[limits and bars](2026-12-16-loopscope-limits-and-bars-design.md).

## Decisions (owner, 2026-12-16)

1. **The failed calls of Permissions, by kind of error**, with how many and when the last was.
2. **A press on a station of Now opens it**: failures, time in all, typical time, the slowest calls. Replaces "rows not
   pressable" (0.6).

What follows is the builder's side, proposed here; what the owner has not seen is marked *(call)*.

## Failures by kind

```text
  ✗ failed (7)  3 kinds
      ✗ Bash  AssertionError: # != #             ×5  09:17
      ✗ Edit  String to replace not found in fi… ×1  09:12
      ✗ Read  File does not exist. Note: your c… ×1  09:04
```

- **The kind** is the tool and the line of the error that says what went wrong, with what changes from call to call
  masked. Made when the call ends (`toolEndOf`), since the error's text is not kept, and stored on its row:
  `ToolRow.errorKind`, 120 characters at most. `ToolRow.error` stays as it is: the stall detection reads it.
- **The line**: color codes and the `<tool_use_error>` tag off; lines that are blank or only `Exit code N` skipped;
  then the first that names a failure (`error`, `failed`, `cannot`, `not found`, `no such`, `denied`, `invalid`,
  `exception`, `does not exist`, any case; looked for with URLs and paths already masked), else the first. A word
  beside a lone zero names no failure: `0 failed`, `0 errors`, `Errors: 0`. With no line left, `Exit code N` with its
  number, which is then all the error says: 127 and 137 are two kinds. An empty error is `no message`.
- **Where it is heard**: a call that runs and fails, in `PostToolUseFailure`. An input error (an Edit whose string
  is not found, or that would change nothing) fires no `tool.check`, no `PostToolUse` and no `PostToolUseFailure`: it
  is heard in `PostToolBatch`, whose `tool_response` for that call is a text starting `<tool_use_error>`. Such a call,
  added from the batch when it has no row, ends failed with no run time. Before this, it was not listed at all
  (captured live, 2026-12-16).
- **Masked**, as `#`: URLs; paths (a token starting `/`, `~/`, `./` or `../`, or with a `/` and a `.` before a letter
  or digit; within quotes or brackets too, its `:12:5` with it); UUIDs; hexadecimal ids of 7 or more with a digit;
  then numbers, but not those that end a word: `TS2345` and `E404` name the error.
- **Rows**: the most frequent first, then the latest; the time is when the latest call ended. A press on a kind lists its calls, drawn as they are now, the
  latest first, each opening as now: `perm/err/<kind's hash>/<call id>`. A kind of one call works the same way.
- `3 kinds` is left out when there is one.
- Of the 120 calls kept. `… N not kept` counts calls, as now, not kinds.
- With a level more under `failed`, a pressed call must not be cut from under the press: Permissions' open rows are
  fitted as an open turn's are, the cut marked `…`. Sessions stays as it is.
- The other groups stay lists of calls.

Written anew, not copied from `faultline`, and in a file of its own beside `files.ts`: `hooks/failures.ts`, pure
functions.

## A station, opened

```text
  ● shell   Bash npm run build            ▪▪✗▪▪  23    12s
      4 failed · 6m12s in all · typical 3.1s
      slowest
       1m48s  ✓ Bash npm run build                   09:12
         52s  ✗ Bash npm test                        09:17
         41s  ✓ Bash npm test -- auth                09:20
```

- The rows of `STATIONS` (files, shell, browser, web, mcp, agents, skills, other) are buttons, `station/<name>`.
  `you`, `model` and `hooks` are not *(call)*: none of them is a list of calls.
- **Failed** and **in all** are the session's: `Activity.stations` goes from a count to
  `{ calls, failed, ranMs }` per station, the last two fed where a call ends. The main thread's calls only, as the
  count is. A refused call is not a failed one; Permissions has it.
- **Time is the tool's run**, less checks, hooks and the wait for an approval, as a turn's `tools` is. Calls side by
  side add up.
- **Typical** is the median run of the main thread's ended calls of the station among the 120 kept, refused ones out;
  shown from three up.
- **Slowest**: the three longest of the same, when there are two or more. Each opens as a call does (its details, its
  row in the conversation brought into view). The time at the right is when it started.
- The line is packed over two where it does not fit. Part of it with nothing to say is left out; a station with no
  ended call says `no call ended yet`.
- What sits under a station today (`▲ stuck`, `↻`) stays, after these rows.
- A tighter pane lists only the stations at work: the open one stays listed too, or its row would go from under the
  press when its call ends.
- The layout is chosen with every row closed, as now, so opening never changes it. The open rows take what Turns can
  spare, through `fitRows`, as Sessions and Permissions do.

## State

`ToolRow.errorKind`, `Activity.stations`. The shape's tag moves on.

## Accepted limits, for `known-issues.md`

- Two errors that differ only in numbers or paths are one kind; one error worded two ways is two. A bare file or
  folder name (`missing.py`, `src/lib`) is not seen as a path: two such names are two kinds.
- The line is picked by words in English.

## Checks

Before the fixtures, the real `error` of `classic.PostToolUseFailure` is captured live for each tool below: nobody has
read a whole one yet, and the rule for the line follows what they hold.

Tests first. At least: the line and the mask on real errors of Bash (a test runner's, a missing command's, one with
only its exit code), Edit, Read and an MCP tool; `0 failed` not picked; seven failures in three kinds, opened, a kind
opened, a call opened; calls no longer kept; a press on each kind of station; a wait for approval left out of a run; an
open station whose call ends in a tight pane; a pane too short for the open rows; every row exactly as wide as the pane
at 36 and 60 columns.

Then live in tmux: the same command failing between others, opened to one of its calls; `shell` opened while a command
runs.

## As built

2026-12-16, in the worktree `../loopscope-limits-and-bars` on top of limits and bars, not committed.
`claude plugin test .`: 178 pass (149 before); 191 after the review of specs 1 and 2; `claude plugin validate . --profile directory`: passed.

**The capture**, all on haiku, in a scratch clone, Claude Code 2.1.348:
- **Bash, Read and an MCP tool:** their failures arrive in `PostToolUseFailure`, `error` a plain string, no tag.
- **Edit's input errors** (the text not found; old and new the same) fire no `tool.check`, no `PostToolUse` and no
  `PostToolUseFailure`. `PostToolBatch` gives them as a string starting `<tool_use_error>`.
- **Before this spec, such an Edit was not listed at all.**
- **Three runs, one more than planned.** The second found the Edit gap. The third, with a throwaway mod watching
  `tool.check` and the classic events, found where the error is heard.
- **No seventh text:** "file has not been read" did not occur.

**The kind** (`hooks/failures.ts`, `errorKindOf(error: string)`):
- The words match inside a word, so `AssertionError` names a failure.
- The zero rule takes only count words beside a lone zero: `errors`, `failures`, `failed`, `exceptions`. An
  exception's name is no count: `AssertionError: 0 != 3` still names one.
- Each line is read to its first 1000 characters, because the patterns take time growing with the square of a long
  run of word characters. The review measured 1.2 s for 60 KB.
- Runs of whitespace become one space, the kind goes through `printable`, and it is cut to 120 characters.
- The kinds of the real texts, home paths made neutral in the tests:

  | Error | Kind |
  | --- | --- |
  | unittest | `AssertionError: # != #` |
  | a missing command | `#: line #: nosuchcommand-xyz: command not found` |
  | exit only | `Exit code 3` |
  | Read | `File does not exist. Note: your current working directory is #.` |
  | MCP | `Record # not found at #` |
  | Edit | `String to replace not found in file.` and `No changes to make: old_string and new_string are exactly the same.` |

**Input errors:**
- `PostToolBatch`, already watched, ends a call it names when its response is a string starting with the tag.
  `inputErrorOf` reads only that case.
- A call with no row is added from the batch through `addCall`, then ended through `endTool`, as the classic events
  do.
- `isInputError` drops `ranAt`: the call never ran, so it has no run time in the turn, the station, typical or slowest.
- A call already ended is left as it was.
- `error` is the first sentence with the tags off.
- The same input error three times in a row is now a stall.

**Permissions:**
- `✗ failed (N)  K kinds`.
- Kind rows are keyed `perm/err/<hashText(tool\0kind)>`, with `×N` and the clock time the latest call ended.
- The calls under an open kind sit two cells further in (`permissionItem` takes the indent).
- `groupItems` takes `kept`, so `… N not kept` counts calls.
- Every group's open rows go through `fitRows` with the whole list as its block.
- At 36 columns, a long MCP tool name leaves its kind no room. Every row is still exactly the pane's width.

**Now:**
- The rows of `STATIONS` are buttons (`station/<name>`).
- `View.stationKept` is the station on the open path. It is listed in both passes, so its call ending never moves the
  layout.
- `nowSection` takes `itemRoom`. The open rows sit between the station row and what was under it.
- **Typical** is the median, the mean of the two middle runs for an even count, from three runs. **Slowest** is shown
  from two.
- The summary is packed over two lines where needed, its ` · ` plain as Context's.
- A station whose ended calls have nothing else to say (one call under 50 ms, or refusals alone) shows its run in all,
  `0.0s in all`, so a press always shows something. This was found in the final review.

**State:**
- `ToolRow.errorKind`; `Activity.stations` holds `{ calls, failed, ranMs }`; shape tag `activity-16`.
- `failed` is counted beside `outcomes`, whether or not the run's time is known. `ranMs` is added only with `ranAt`
  known.

**Tests changed:**
- Five tests pin station rows, and the rows moved one cell, since a button keeps its left column.
- The station-list test names the stations, so Permissions' `✗ failed` button stays out.
- The README sample's `files` and `shell` rows moved the same cell.

**Seen live:**
- At about 62 columns, the same `python3 -m unittest` failing three times between other commands. Permissions
  showed `✗ failed (3)`, one kind, `AssertionError: # != #  ×3`; it opened to a call, whose details were cut and
  marked.
- `shell` opened while `sleep 40` ran: `3 failed · 0.5s in all · typical 0.1s`.
- After the sleep: `41s in all`, with `40s ✓ Bash sleep 40` first among the slowest.
- At 36 columns, the kind row `✗ Bash  Assertion… ×3  18:31`, and the summary packed over two lines.

**Not seen live:**
- An input error drawn in the pane.
- The conversation moving to a pressed call: the test kit has no `ui.scroll`.
- An open station in a pane under 30 rows as its call ends.
- A subagent's input error.
- An MCP failure in the pane.

**After the coordinator's review:**
- Every terminal control sequence comes off, not only colours, so npm's `\x1b[2K\x1b[1G` no longer shows as
  `?[#K?[#G`.
- An ISO timestamp is masked whole before the numbers, so one error logged at 09:xx and at 10:xx is one kind.

**After the review of specs 1 and 2** (loopscope-reviewer-agent, the coordinator's rulings):
- `fitRows` never returns more than its room, from a room of one. After its earlier steps (the rows off the open path
  from the end, the pressed row's details down to their `…`), where a row or two is all the room the cut's mark goes,
  then the rows above the pressed one from the top; the pressed row stays, its notes and details cut to the room. An
  open group of Permissions, an open station and an open turn share it. At 14 rows the room for a call pressed under
  a kind is one: the call alone, under `✗ failed (7)`.
- A pressed slowest call not among the three slowest takes the third's place, as an open group keeps its row.
- Not fixed, in known-issues: a pane too short for its sections even closed is still taller than its height (Turns
  keeps a row, an open group its first). An open station adds its row to the closed sections: 16 lines at 14 and 15
  rows in the review's state, so the tests check it from 16 rows. A call at work does the same (15 lines at 14 rows),
  as at 0.9.1, measured on a copy of de42b01.
