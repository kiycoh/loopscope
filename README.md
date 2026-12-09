# loopscope

An oscilloscope for Claude Code's agent loop. A live pane that shows what the model is doing while it does it: every request's time to first token, generation speed and cache use, the subagent tree with each agent's estimated cost, what fills the context before you type and which tool results grew it, when it was compacted and when it will be again, what your hooks cost, why each tool call was allowed or refused, and how long it waited on you. It flags a loop that repeats the same call or the same error, a file read or edited over and over, a request that got no response, fell back to another model or started slowly, and can draw its instruments in the footer under the prompt.

It is a [mod](https://code.claude.com/docs/en/plugins/mods/overview): it runs inside Claude Code, reads the engine's own events, and needs no proxy, collector, or log parsing. It only watches: it hooks no event that Claude Code documents as behaving differently once a mod hooks it.

```text
╭─ Turn 2 ─────────────────────── 47s · ~$0.42 of ~$1.87 ──
  between requests
  ▲ stuck? Bash npm test -- auth · same error 3×
  ↻ re-read 3×  auth/session.ts
  earlier · 1: ~$0.31 1m12s
╰─ cache ━━━━━━━━━━━━━━━━━━━━━━━╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌ 36m left ──

╭─ Agents ──────────────────────────────────────────── 1 ──
  ◆ main                                   3 req · out 1k
  ✓ Explore  map the auth flow                ~$0.31  14s
╰──────────────────────────────────────────────────────────

╭─ Requests ────────────────────────────── t/s ▃█▅▃▃ 109 ──
  Explore #0 sonnet-5-5  ttft 0.9s  2k out … ~$0.19  6.9s
  Explore #1 sonnet-5-5  ttft 0.9s  1k out … ~$0.12  6.9s
    ▲ cache miss · rewrote 19k
  #1 opus-5-5  ttft 1.3s  410 out  117 t/s  ~$0.020  4.8s
  #2 opus-5-5  ttft 1.3s  380 out  109 t/s  ~$0.020  4.8s
╰─ hit ▁▁▁██ 89% ──────────────────────────────────────────

╭─ Context ──────────────────────────────── 124k of 200k ──
  messages 72k · tools 21k · skills 14k · system 9k · mc…
  baseline 52k · skills ecc 9k · mcp chrome 5k · skills …
   +13k  Read auth/session.ts
   +13k  Read auth/session.ts
╰─ ━━━━━━━━━━━━━━━━━╌╌╌╌╌╌╌╌╌╌╌ 62% · compacts in ~4 req ──

╭─ Hooks ───────────────────────────────── 8 runs · 0.8s ──
  UserPromptSubmit  1×  +3k chars                    0.4s
  PostToolUse  4×                                    0.2s
  PostToolUseFailure  3×                             0.2s
╰──────────────────────────────────────────────────────────

╭─ Tools ────────────────────────────────── 8 · 3 failed ──
  ✗ Bash  npm test -- auth                           3.4s
    └ Error: 2 tests failed in auth/session.test.ts.
  …

  ⊘ Bash  git push --force                           0.0s
    └ blocked by Bash(git push:*)

  ✓ Read  auth/session.ts                            0.2s

  ✓ Bash  npm run build                              5.8s
    └ auto: builds only touch dist/ · waited 2.3s
  …
╰─ tools ran 14s ──────────────────────────────────────────
```

Pressing the `baseline` row opens what every request carries before the conversation, by where it comes from:

```text
    ├    9k  skills ecc
    ├    5k  mcp chrome
    ├    5k  skills superpowers
    └    3k  memory .claude/CLAUDE.md
```

The footer, when turned on:

```text
▲ stuck Bash ×3   opus-5-5   ctx ━━━━━━━╌╌╌╌╌ 62% 124k   cache ● 37m   ~$1.87   5h ━━━╌╌╌╌╌ 34% 2h8m   7d ━━━━━╌╌╌ 61% 2d
```

The samples were drawn by the mod itself through Claude Code's test kit, from scripted events, at the 59 columns of a docked pane. Two of the three repeated test runs and the two earlier reads are cut for length.

## What it shows

| Section | What you see | Where it comes from |
| --- | --- | --- |
| Turn | Turn number and duration, the turn's own share of the session's estimated cost, the turns before it with what each cost and how long it took, each request still streaming (waiting, thinking, writing, calling a tool), `▲ stuck?` when a loop repeats itself, and `↻` when it reads the same thing or edits the same file over and over. A turn that an API error or a refusal ended says so, with the kind of error. The bottom line is the main conversation's prompt cache: a gauge with the time left, or cold with how many tokens the next request will write again and the likely cause of the last miss | `turn.start`, `turn.complete`, `turn.step` chunks, `session.measure`, `classic.StopFailure` |
| Agents | The main thread and every subagent, nested under the agent that spawned it, with the engine's cost estimate, duration and status; the main thread with its requests and output tokens. An agent's details give the size of the task it was handed and of the report its parent received. Loops that started without a spawn (engine forks, workflow agents) are listed as `other` | `agent.spawn`, `agent.report`, `$.agent.list()`, `turn.step` |
| Requests | Per request: model, time to first token, output tokens, generation speed (not counting the wait for the first token or time spent in server tools), its estimated cost, duration. A second row only on an anomaly: `▲ cache miss` when a follow-up request read less than half of the previous prompt from cache (`⇣ after compaction` when that is why), `▲ fallback` when another model answered than the one asked for, `▲ slow start` when the first token took at least 5 s and three times the loop's typical wait, on a request that was not a cache miss. A request that came back with nothing reads `✗ no response`. The frame lines carry sparklines of generation speed and cache hits | `turn.step` result, `$.session.usage()`, `$.agent.list()` |
| Context | How full the context is and what fills it (the engine's own local estimate, by category); the `baseline`, what every request carries before the conversation, by source: each plugin's skills, each MCP server's loaded tools, each memory file, custom agents; the tool results that grew the prompt by 2k tokens or more; the last compaction with its sizes; and on the bottom line, how many requests are left before the next one at the prompt's recent growth | `session.measure`, `$.session.usage()`, `turn.step`, `tool.check`, `session.compact` |
| Hooks | What your hooks cost, per classic hook event: how many times the hooks under it ran, how long they took together, how much text they handed the model, how often they blocked | `classic.SessionStart`, `UserPromptSubmit`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `PermissionDenied`, `Stop`, `StopFailure`, `SubagentStart`, `SubagentStop`, `PreCompact`, `PostCompact` |
| Tools | Every tool call with its arguments in short, status and duration, and why a call was asked about or refused: a settings rule, a hook, auto mode's classifier with its reason, or you, with how long it waited. After you approve three calls that one allow rule would cover, `→ allow Bash(npm test:*)?` suggests that rule. The bottom line splits the time tools waited on you from the time they ran | `tool.check`, `tool.judge`, `classic.PostToolUse`, `classic.PostToolUseFailure`, `classic.PermissionDenied` |
| Band | One row above the prompt, only while a running loop looks stuck, with a button that opens the pane | `ui.render` `AbovePrompt` |
| Footer | Off by default. A stuck loop, a cold cache, the model, context, cache, session cost, and the 5-hour and 7-day rate limits, as boxes that wrap onto the next row when the terminal is narrow, most important first | `ui.render` `StatusLine`, `session.measure` |

Click a row in the pane (a request, a tool call, an agent, a context entry, the earlier turns) to see its details: the prompt's cache read and write and the request's cost, a call's whole command with its permission verdicts and timings, an agent's requests and cache share. Click again to close it.

A tool call's row shows only as much of its command as fits. Clicking it shows the command whole, over up to eight lines (the calls around it make room; in a pane too short for it the cut is marked `…`), and asks Claude Code to bring that call's row in the conversation into view. The conversation moves only where it scrolls (fullscreen) and only for a call of the view you are in: a subagent's call stays where it is. When Claude Code does not move it, the open row says why in a `chat` line, in Claude Code's own words.

Auto mode's stock phrase for a call it let through reads `auto: ok`; any other reason is shown as given.

A loop counts as stuck after the same call, or the same error, three times in a row. Bash's own description of the call is ignored, so a reworded retry is the same call. A command that runs `sleep` is taken as polling and never counts as a repeated call, though the same error three times in a row still does.

Short of stuck, `↻` lists work done over within the turn: the same read (same file, same range) three times with no edit of that file between, or five edits of one file. Reads of different ranges are different reads, and the count starts over after a compaction, when the loop no longer holds what it read.

## Install

Requires Claude Code with mods, on by default since v2.1.287. Tested on v2.1.340.

From inside a session:

```text
/plugin install loopscope --marketplace kiycoh/loopscope
```

Or from your shell:

```bash
claude plugin marketplace add kiycoh/loopscope
claude plugin install loopscope@kiycoh
```

The pane opens by itself when a session starts and the terminal is wide enough. Run `/loopscope` to open it later.

To turn the footer on, set the loopscope **Footer** option in `/config`, or in your settings:

```json
{ "pluginConfigs": { "loopscope@kiycoh": { "options": { "footer": true } } } }
```

## Next to a status line

The footer keeps your own status line. When you have a `statusLine` command, its output stays on the first row, marked `╭`, and the instruments follow on the next, marked `╰`. When the footer has a single row, your command keeps it. Without a command, the instruments are the footer.

A status line such as [claude-hud](https://github.com/jarrodwatts/claude-hud) keeps the session's state in view. loopscope opens the loop itself, one request at a time: what each request cost, whether it hit the cache, how fast it generated, what each subagent spent, why each tool call was let through or stopped, and when the loop is going in circles.

## What it can and cannot do

- **Local only.** The mod makes no network requests, writes no files and runs no processes. `claude plugin validate` lists every call it makes: `$.agent.list`, `$.clock.every`, `$.clock.now`, `$.command.register`, `$.session.usage`, `$.state.get`, `$.state.set`, `$.ui.open`, `$.ui.resolve`, `$.ui.scroll`. It asks `$.session.usage` for the status line's figures or for the `summary` breakdown, Claude Code's local estimate, never for the one that calls the token-counting API.
- **It watches; it does not decide.** Streamed chunks pass through unchanged. Every other hook returns exactly what the chain beneath it answered: the permission verdict, the compacted messages, an agent's report, a classic hook's result. If a bookkeeping step fails, the error is dropped and the session goes on as if the mod were not there.
- **No documented side effect: no hook on `tool.call` or `tool.run`.** Claude Code documents that a mod hooking either for a tool, even one that only passes the call on, turns off for that tool a web fetch's or web search's move to the background, a served call's live output, and Code Mode's wait for a stopped result. loopscope hooks neither. It follows a call from its permission check (`tool.check`) to the classic event that ends it (`PostToolUse`, `PostToolUseFailure`, `PermissionDenied`), and takes the time the tool ran from the engine's own figure on that event. What that costs:
  - A call's time starts at its permission check, after any `PreToolUse` hook and any other mod's `tool.call` hook.
  - No event says when you answer a permission prompt. Until the call ends its row reads `asked you`, and the split between waiting and running is known only then.
  - No event says you refused. A call still open when its loop asks the model again, or ends its turn, is closed then: as refused if it was asked about, as done otherwise.
  - A call another mod refuses at `tool.call` never reaches the check and is not listed.
  - A result's size is the size of the tool's response as hooks receive it, not of the text the model reads. A response that carries an image counts its encoded bytes, and takes more than its share of the prompt's growth among the results beside it.
- **Hook time is per event, not per hook.** It is the time everything under loopscope took on that event: your settings hooks, plugins' hooks, other mods. Hooks from managed settings run above every mod and are not in it. An event counts as a run only when that took 5 ms or more, handed the model text, or blocked, since the event fires with no hook configured too. `PreToolUse` is not timed, as a precaution: it sits on the tool call's path as `tool.call` does, and nothing documents that hooking it is free of the effect above. A `PreToolUse` hook's decision still shows on the tool's row.
- **A retry is not visible.** Claude Code does not show a mod the retries inside a request. What shows is their effect: a slow start, a request with no response, a turn that ended on an API error with its kind, and a fallback to another model.
- **The baseline is the engine's itemization.** Sources come from the same local estimate as the categories. What a build does not itemize (the system prompt's sections, the built-in tools) is in the baseline's total and not in its list. Custom agents are grouped by where they are defined, not by plugin.
- **The compaction forecast is an extrapolation**: the room left before the auto-compaction threshold, over the main prompt's average growth across its last requests. Work compacted ahead of time is not listed until it is applied.
- **Estimates, not bills.** Costs are Claude Code's own client-side estimates at list price, the same figures `/usage` shows.
- **A request's cost is a difference.** Claude Code prices the session and each agent, never one request. A request's cost is what its loop's share of the estimate grew by while it ran: an agent's own ledger, or for the main thread the session's total less every agent's. A side query the engine bills during a main-thread request (auto mode's classifier, a compaction) lands on that request, and a loop the engine keeps no ledger for has no cost on its own requests: its spend stays in the main thread's share. A turn's cost is the session's growth over the turn, so its requests need not add up to it. At 59 columns a subagent's request row gives up its generation speed for the cost; the details have both.
- **Context growth is attributed, not measured.** A tool result's share is the prompt's growth between two requests, less the previous response, split among the results in between by their size.
- **It suggests rules; it never writes them.** Only approvals you gave count, not the host's or auto mode's, and only for a single simple command: no `&&`, `|`, `;` or `$(`, never `rm` or `sudo`, and never a bare `Bash(npm:*)`.
- **Main thread only for the cache line.** `session.measure` reports the main conversation's cache. Per-request cache misses are flagged for every agent, by comparing each request with the previous one in the same loop. A compaction also shows up as a miss, which it is.
- **Time to first token** is measured from when the request reaches the mod to its first streamed piece of content, so it includes network time and queueing.
- **One session, no history.** For usage across sessions use a log-based tool. For team dashboards use Claude Code's OpenTelemetry export.

## Develop

```bash
claude plugin validate . --profile directory   # what Anthropic's plugin directory would refuse
claude plugin test .                           # the tests in tests/
claude --plugin-dir .                          # a session with your working copy loaded
```

Claude Code writes the TypeScript declarations for your version into `.claude-plugin/types/` the first time it loads the mod in an interactive session, along with a `tsconfig.json`. After that, `npx tsc -p .` type-checks the mod and its tests.

## License

MIT
