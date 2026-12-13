# loopscope

An oscilloscope for Claude Code's agent loop: what it's doing, where its calls go, when it's stuck.

Install this [mod](https://code.claude.com/docs/en/plugins/mods/overview) and a pane beside the chat shows, live, what each turn does and costs and when a loop goes in circles; it reads Claude Code's own events and only watches.

![loopscope's pane through one Claude Code turn: thinking, a read, an Explore agent, then the same failing npm test three times, caught as STUCK ×3](.github/assets/demo.gif)

## Install

Requires Claude Code v2.1.346 or later.

From your shell:

```bash
claude plugin marketplace add kiycoh/loopscope
claude plugin install loopscope@kiycoh
```

Or from inside a session:

```text
/plugin marketplace add kiycoh/loopscope
/plugin install loopscope@kiycoh
```

No configuration is needed: the install says four options are not set yet, and each has a default (see [Options](#options)). The pane opens by itself when a session starts and the terminal is wide enough. Run `/loopscope` to open it later. It was drawn for 60 columns; in a narrower pane rows are cut to fit.

## What you see

- **State line:** the pane's first line, always there: `IDLE`, `AGENTS ×N` (subagents still at work after the turn), `WAITING`, `THINKING`, `WRITING`, `CALLING ×N`, `STUCK ×N` or `WAITING ON YOU` (a permission, a question or a dialog), and the last turn with its time.
- **Now:** what runs now and what needs you, station by station (`you`, `model`, `files`, `shell`, `browser`, `web`, `mcp`, `agents`, `skills`, `other`, `hooks`), each anomaly under its station: a stuck loop, an agent over its limit, a failed, fallen-back or slow request, a slow hook, work done over.
- **Sessions:** your other Claude Code sessions on this machine by folder, the ones waiting on you first; a folder opens to each of its sessions by the name you gave it and what it is doing.
- **Context:** how full it is and when it compacts next, what every request carries before the conversation, the tool results that grew the prompt, and each compaction.
- **Files:** the files changed in the repository since the session began, whoever changed them (an edit, a shell command, your editor), each with git's letter and its lines added and removed.
- **Permissions:** every call by outcome (ok, failed, refused, waiting), each group opening to its calls with who decided each (`your rule`, `auto`, `hook`, `you`, `host`) and the reason; after three approvals one allow rule would cover, it suggests the rule.
- **Turns:** each turn of the main thread with its duration and spend (tokens on a subscription); opened, where its time went (model, tools, you, hooks) and its requests, calls, agents and hooks.
- **Agent rows:** Claude Code's own row for each subagent, with the call it is running, `▲ stuck ×N`, `▲ over limit`, and its spend with an API key.
- **Band and notifications:** a row above the prompt while a loop is stuck, and a desktop notification when a loop gets stuck or an agent passes its limit.
- **Footer:** off by default; the model, context, limit windows, spend with an API key, cache, and think, tool and write time, under the prompt.

<details>
<summary>The pane as text</summary>

```text
  STUCK ×3                                    turn 3 · 3.9s
╭─ Now ────────────────────────────────────────── 6 calls ──
  · model   opus-5-5  900 out                     4   1.5s
  · files   Read auth/session.ts                  1   0.8s
  ✗ shell   Bash npm test -- auth                 5   0.8s
   ▲ stuck  main  Bash npm test -- auth          ×3  2.4s
╰───────────────────────────────────────────────────────────
╭─ Context ─────────────────────────── 124k of 200k · 62% ──
  ⇣ compacted 09:17  168k → 41k
  ⇣ compacted 09:15  168k → 41k
╰─ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌ ────────
╭─ Permissions ────────────────────── 1 asked · 2 refused ──
 ✓ ok (1)
 ✗ failed (3)
 ⊘ refused (2)
╰───────────────────────────────────────────────────────────
╭─ Turns ───────────────────────────────── session ~$1.87 ──
 ▶ 3  fix the auth tests                     3.9s  ~$0.42
   2  review the session module              3.8s  ~$1.14
   1  map the auth flow                      1.5s  ~$0.31
╰───────────────────────────────────────────────────────────
```

</details>

## It only watches

- **Live only:** it shows the session in front of you and keeps nothing after it; `/clear` starts the pane over.
- **Local only:** the mod makes no network requests. Its only file is its own store under `~/.claude`, where each running session keeps one row for the others to read, cleared when the last one ends. For Files it asks Claude Code what changed, and Claude Code runs its own read-only `git diff` and `git status` in the session's folder; nothing else is run.
- **It watches; it does not decide:** every hook returns exactly what the chain beneath it answered, and none is on `tool.call`, `tool.run` or `classic.PreToolUse`.

## Options

Options, in `/config` or in your settings:

| Option | Default | What it does |
| --- | --- | --- |
| `footer` | `false` | Draw the instruments under the prompt. |
| `notify` | `true` | A desktop notification when a loop gets stuck or an agent passes its limit. |
| `agentLimitUsd` | `0` (off) | With an API key: mark an agent whose estimate passes this many dollars. |
| `agentLimitTokens` | `0` (off) | On a subscription: mark an agent whose row passes this many tokens (its latest request's input and all its output, as Claude Code's agent row counts them). |

```json
{ "pluginConfigs": { "loopscope@kiycoh": { "options": { "footer": true, "agentLimitTokens": 200000 } } } }
```

Every section in full, the glossary and the limits: [docs/reference.md](docs/reference.md). To work on the mod: [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
