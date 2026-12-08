# loopscope

An oscilloscope for Claude Code's agent loop. A live pane that shows what the model is doing while it does it: the streaming phase of every request, time to first token and generation speed, cache misses per request, the subagent tree with each agent's tokens and estimated cost, and why each tool call was allowed or refused.

It is a [mod](https://code.claude.com/docs/en/plugins/mods/overview): it runs inside Claude Code, reads the engine's own events, and needs no proxy, collector, or log parsing.

```text
Turn 1 · running 34s · ~$1.87 session
Cache warm · 1h · cold in 58m · last miss: tools_changed
Now
Idle
Agents
◆ main · 2 req · tool_use · out 2k · prompt 130k (48% cached) · 4 tools
✓ Explore · map the auth flow · 2 req · end_turn · out 3k · prompt 42k (2% cached) · ~$0.31 · 12s
Model requests
• main #0 opus-5-5 · ttft 1.4s · out 2k · 188 t/s · tool_use · 11s
    in 2k · cache ↓0 ↑61k
• main #1 opus-5-5 · ttft 0.9s · out 620 · 151 t/s · tool_use · 5.0s
    in 1k · cache ↓63k ↑2k
• Explore #0 sonnet-5-5 · ttft 1.1s · out 2k · 371 t/s · tool_use · 7.3s
    in 900 · cache ↓0 ↑18k
• Explore #1 sonnet-5-5 · ttft 0.8s · out 1k · 282 t/s · end_turn · 4.7s
    in 400 · cache ↓1k ↑21k · ⚠ cache miss: rewrote 18k
Tools
✓ Read  auth/session.ts · 1.2s
✓ Grep  refreshToken · 1.2s
✓ Bash  npm test -- auth · 3.5s
    auto mode allowed: runs the project test script · waited 2.3s · ran 1.2s
⊘ Bash  git push --force · 0.0s
    denied by Bash(git push:*): Permission to use Bash has been denied.
```

The sample above was drawn by the mod itself through Claude Code's test kit, from scripted events.

## What it shows

| Section | What you see | Where it comes from |
| --- | --- | --- |
| Header | Turn number and duration, the session's estimated cost, the main conversation's prompt cache: warm with a countdown to expiry, or cold with how many tokens the next request will write again and the likely cause of the last miss | `turn.start`, `turn.complete`, `session.measure` |
| Now | Each request still streaming: waiting, thinking, writing, or calling a tool, with how much it has produced so far | `turn.step` chunks |
| Agents | The main thread and every subagent, nested under the agent that spawned it, with requests, the last stop reason, output tokens, prompt tokens and the share served from cache, tool calls, the engine's cost estimate, and status. Loops that started without a spawn (engine forks, workflow agents) are listed as `other` | `agent.spawn`, `agent.report`, `$.agent.list()`, `turn.step` |
| Model requests | Per request: model, time to first token, output tokens, generation speed (not counting the wait for the first token or time spent in server tools), stop reason, duration; input, cache read and cache write; server tools with their duration; a warning when a follow-up request read less than half of the previous prompt from cache | `turn.step` result |
| Tools | Every tool call with its arguments in short, status and duration. For calls that were asked about or refused: who decided (a settings rule, a hook, auto mode's classifier with its reason, or you), how long the call waited for that decision, and how long the tool itself ran | `tool.call`, `tool.check`, `tool.judge`, `tool.run` |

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

## Next to a status line

A status line such as [claude-hud](https://github.com/jarrodwatts/claude-hud) keeps the session's state in view: context, rate limits, the tools and agents running now. loopscope opens the loop itself, one request at a time: what each request cost, whether it hit the cache, how fast it generated, what each subagent spent, and why each tool call was let through or stopped. The two work side by side.

## What it can and cannot do

- **Local only.** The mod makes no network requests, writes no files and runs no processes. `claude plugin validate` lists every call it makes: `$.agent.list`, `$.clock.every`, `$.clock.now`, `$.command.register`, `$.state.get`, `$.state.set`, `$.ui.open`, `$.ui.resolve`.
- **It watches; it does not decide.** Streamed chunks pass through unchanged. The permission hooks return exactly the verdict Claude Code reached. If a bookkeeping step fails, the error is dropped and the session goes on as if the mod were not there.
- **One side effect.** Claude Code documents that any mod hooking `tool.call` or `tool.run` for a tool turns off, for that tool, a web fetch's or web search's move to the background, a served call's live output, and Code Mode's wait for a stopped result. This mod hooks both for every tool, to time calls and split waiting from running.
- **Estimates, not bills.** Costs are Claude Code's own client-side estimates at list price, the same figures `/usage` shows.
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
