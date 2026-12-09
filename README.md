# loopscope

An oscilloscope for Claude Code's agent loop. A live pane that shows what the model is doing while it does it: every request's time to first token, generation speed and cache use, the subagent tree with each agent's estimated cost, what fills the context and which tool results grew it, why each tool call was allowed or refused, and how long it waited on you. It flags a loop that repeats the same call or the same error, and can draw its instruments in the footer under the prompt.

It is a [mod](https://code.claude.com/docs/en/plugins/mods/overview): it runs inside Claude Code, reads the engine's own events, and needs no proxy, collector, or log parsing.

```text
╭─ Turn 1 ─────────────────────────────── 1m50s · ~$1.87 ──
  between requests
  ▲ stuck? Bash npm test -- auth · same error 3×
╰─ cache ━━━━━━━━━━━━━━━━━━━━━━━━╌╌╌╌╌╌╌╌╌╌╌╌╌╌ 37m left ──

╭─ Agents ──────────────────────────────────────────── 1 ──
  ◆ main                                   3 req · out 3k
  ✓ Explore  map the auth flow               ~$0.31  6.9s
╰──────────────────────────────────────────────────────────

╭─ Requests ────────────────────────────── t/s ▅▃█▅▃ 117 ──
  #1 opus-5-5  ttft 1.3s  620 out  124 t/s           6.3s
  Explore #0 sonnet-5-5  ttft 0.9s  2k out  367 t/s  6.9s
  Explore #1 sonnet-5-5  ttft 0.9s  1k out  217 t/s  6.9s
    ▲ cache miss · rewrote 18k
  #2 opus-5-5  ttft 1.3s  410 out  117 t/s           4.8s
╰─ hit ▁▇▁▁█ 96% ──────────────────────────────────────────

╭─ Context ──────────────────────────────── 124k of 200k ──
  messages 72k · tools 21k · system 9k · memory 3k
   +14k  Read auth/session.ts
╰─ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌ 62% ───

╭─ Tools ────────────────────────────────── 6 · 3 failed ──
  ✗ Bash  npm test -- auth                           3.4s
    └ Error: 2 tests failed in auth/session.test.ts.
  …

  ⊘ Bash  git push --force                           0.0s
    └ blocked by Bash(git push:*)

  ✓ Bash  npm run build                              3.5s
    └ auto: builds only touch dist/ · waited 2.3s

  ✓ Read  auth/session.ts                            0.2s
╰─ tools ran 12s ──────────────────────────────────────────
```

The footer, when turned on:

```text
▲ stuck Bash ×3   opus-5-5   ctx ━━━━━━━╌╌╌╌╌ 62% 124k   cache ● 37m   ~$1.87   5h ━━━╌╌╌╌╌ 34% 2h8m   7d ━━━━━╌╌╌ 61% 2d
```

Both samples were drawn by the mod itself through Claude Code's test kit, from scripted events, at the 59 columns of a docked pane. Two of the three repeated test runs are cut for length.

## What it shows

| Section | What you see | Where it comes from |
| --- | --- | --- |
| Turn | Turn number and duration, the session's estimated cost, each request still streaming (waiting, thinking, writing, calling a tool), and `▲ stuck?` when a loop repeats itself. The bottom line is the main conversation's prompt cache: a gauge with the time left, or cold with how many tokens the next request will write again and the likely cause of the last miss | `turn.start`, `turn.complete`, `turn.step` chunks, `session.measure` |
| Agents | The main thread and every subagent, nested under the agent that spawned it, with the engine's cost estimate, duration and status; the main thread with its requests and output tokens. Loops that started without a spawn (engine forks, workflow agents) are listed as `other` | `agent.spawn`, `agent.report`, `$.agent.list()`, `turn.step` |
| Requests | Per request: model, time to first token, output tokens, generation speed (not counting the wait for the first token or time spent in server tools), duration; a `▲ cache miss` row when a follow-up request read less than half of the previous prompt from cache. The frame lines carry sparklines of generation speed and cache hits | `turn.step` result |
| Context | How full the context is, what fills it (the engine's own local estimate, by category), and the tool results that grew the prompt by 2k tokens or more | `session.measure`, `$.session.usage()`, `turn.step`, `tool.call` |
| Tools | Every tool call with its arguments in short, status and duration, and why a call was asked about or refused: a settings rule, a hook, auto mode's classifier with its reason, or you, with how long it waited. After you approve three calls that one allow rule would cover, `→ allow Bash(npm test:*)?` suggests that rule. The bottom line splits the time tools waited on you from the time they ran | `tool.call`, `tool.check`, `tool.judge`, `tool.run` |
| Band | One row above the prompt, only while a running loop looks stuck, with a button that opens the pane | `ui.render` `AbovePrompt` |
| Footer | Off by default. A stuck loop, a cold cache, the model, context, cache, session cost, and the 5-hour and 7-day rate limits, as boxes that wrap onto the next row when the terminal is narrow, most important first | `ui.render` `StatusLine`, `session.measure` |

Click a row in the pane (a request, a tool call, an agent, a context entry) to see its details: the prompt's cache read and write, a call's permission verdicts and timings, an agent's requests and cache share. Click again to close it.

A loop counts as stuck after the same call, or the same error, three times in a row. Bash's own description of the call is ignored, so a reworded retry is the same call. A command that runs `sleep` is taken as polling and never counts as a repeated call, though the same error three times in a row still does.

## Install

Requires Claude Code with mods, on by default since v2.1.287. Tested on v2.1.339.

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

- **Local only.** The mod makes no network requests, writes no files and runs no processes. `claude plugin validate` lists every call it makes: `$.agent.list`, `$.clock.every`, `$.clock.now`, `$.command.register`, `$.session.usage`, `$.state.get`, `$.state.set`, `$.ui.open`, `$.ui.resolve`. It asks `$.session.usage` for the `summary` breakdown, Claude Code's local estimate, never the one that calls the token-counting API.
- **It watches; it does not decide.** Streamed chunks pass through unchanged. The permission hooks return exactly the verdict Claude Code reached. If a bookkeeping step fails, the error is dropped and the session goes on as if the mod were not there.
- **One side effect.** Claude Code documents that any mod hooking `tool.call` or `tool.run` for a tool turns off, for that tool, a web fetch's or web search's move to the background, a served call's live output, and Code Mode's wait for a stopped result. This mod hooks both for every tool, to time calls and split waiting from running.
- **Estimates, not bills.** Costs are Claude Code's own client-side estimates at list price, the same figures `/usage` shows.
- **Context growth is attributed, not measured.** A tool result's share is the prompt's growth between two requests, less the previous response, split among the results in between by their length.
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
