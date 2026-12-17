<div align="center">

<h1><img src=".github/assets/banner.png" alt="loopscope" width="720"></h1>

**See what Claude Code is doing while it works, and get told when it is stuck in a loop.**

</div>

loopscope adds a live pane beside the chat: which tool Claude is calling, what each turn costs, what fills the context, who decided each permission. When Claude makes the same call or hits the same error three times in a row, the pane says `STUCK ×3` and you get a desktop notification. Stopping it is up to you.

It makes no network requests and changes nothing Claude does. It writes one small file under `~/.claude`, and it runs read-only `git` commands to list the files that changed ([details](#privacy-and-side-effects)). It is a [mod](https://code.claude.com/docs/en/plugins/mods/overview), a plugin whose code runs inside Claude Code.

<p align="center">
  <img src=".github/assets/demo.gif" alt="A 42-second tour of loopscope: the same failing npm test runs three times and the pane says STUCK ×3, with a desktop notification; then the pane's Now, Sessions, Context, Permissions, Turns and Files sections, one by one: the session's tokens by kind of work, a station opened to its slowest calls, a folder of sessions opened to show each agent by name, the failed calls by kind of error, a lane for each agent in a turn; then the two install commands">
</p>

## Install

Requires Claude Code v2.1.346 or later.

### In a terminal

```bash
claude plugin marketplace add kiycoh/loopscope
claude plugin install loopscope@kiycoh
```

Inside a session, use the same commands with `/plugin` in place of `claude plugin`.

### In the desktop app

`/plugin` does not run in the desktop app. In the Code tab, in a local session:

1. Click **+** next to the prompt box, then **Plugins**.
2. **Add marketplace**: `kiycoh/loopscope`.
3. **Add plugin**: `loopscope`.

A plugin installed from a terminal also loads in the desktop app's local sessions, so you need only one of the two. If the pane does not open by itself, run `/loopscope`. The pane has not been tried in the app yet ([what is unverified](docs/known-issues.md#not-verified-live)).

The install says that four options are not set yet. Each has a default, so you can leave them (see [Options](#options)).

## Quickstart

The pane opens by itself when a session starts, if the terminal is wide enough. Otherwise run `/loopscope` to open it. It is designed for 60 columns, and a narrower pane cuts its rows to fit.

## Privacy and side effects

- **It sends nothing.** loopscope makes no network requests.
- **It stores one small file.** Each running session keeps one row in a JSON file under `~/.claude`, so that your other sessions can list it: its id, name, folder, state, context fill, plan limits and last turn's title, which is the first line of your prompt. It does not read your transcript files. The row goes when the session ends, and the file is cleared when the last one does. The rest of what the pane shows lives in the session, and `/clear` starts it over.
- **It runs git, and only to read.** To list the files that changed it runs `git status` and `git diff` in the repositories your session works in. When you click a file it runs `git diff` on that file; the text stays in memory and is never written to disk. git may run a filter that a repository's own settings name (Git LFS, for one), as it does when you type `git status` there. It runs no other program.
- **It decides nothing.** It listens to permission checks, the model's output and tool results, and returns each as it came. It has no hook on `tool.call`, `tool.run` or `classic.PreToolUse`.

## What you see

The pane has these sections, from top to bottom. A section with nothing to show is left out. Where a row has details, click it or press Enter on it to open them.

- **State line:** what the session is doing right now. `THINKING`, `WRITING` and `CALLING ×2` (two tool calls running) say what Claude is at. `WAITING ON YOU` means a permission, a question or a dialog needs your answer, and `STUCK ×3` that the same call or the same error came three times in a row. The rest are `WAITING` (for the model), `AGENTS ×2` (the turn is over, two subagents still work) and `IDLE`. The right side shows the last turn and how long it took.
- **Now:** at the top, in a pane of 20 rows or more with room for it, the tokens the whole session has consumed, as a bar split by kind of work; the rows beneath are its legend, each name in its segment's color, with its tokens from 56 columns. What a file read or a command leaves in the conversation is sent again with every request after it, and counts each time; `base` is what every request carries anyway (the system prompt, tools, memory files, your messages). Then one row for each kind of work (`model`, `files`, `shell`, `browser`, `web`, `mcp`, `agents`, `skills`, `other`, `hooks`) with the call running or the last one, and a `you` row while a permission waits on your answer. From 50 columns a row also marks its last five calls (`▪` fine, `✗` failed, `⊘` refused), and the `model` row its last requests' output speed and, beside the model's name, its effort. Press a station to open it: its failures and time in all, its typical call and its slowest ones. Problems appear under the row they belong to: a stuck loop, a subagent over the limit you set in [Options](#options), a slow or failed request, a slow hook, a file read again for nothing.
- **Sessions:** your Claude Code sessions on this machine, this one included, once there is more than one. They are grouped by folder, the ones waiting on you first. Open a folder to see each session by the name you gave it.
- **Context:** a curve of how full the context has been since the session began, each drop a compaction and `⇣` on the row where the next one comes, then the tool results that added the most and the past compactions. Click the curve to see what every request carries before the conversation itself.
- **Permissions:** every call, grouped by outcome (success, failed, refused, waiting), the failed ones by kind of error with how many and when the last was, with who decided each and why: `your rule`, `auto`, `hook`, `you` or `host` (the program Claude Code runs in). Once you have approved three calls that a single allow rule would cover, it shows you the rule; adding it is up to you.
- **Turns:** how long each turn took and what it spent, in tokens on a subscription and in estimated dollars with an API key. Open a turn to see where its time went, as a bar (the wait for the model, thinking, writing, tools, you, hooks), how much of its prompts came from cache, and every request, call, agent and hook in it. In a turn with subagents, the bar becomes lanes: one for the main thread and one for each subagent, in the same colors, with what each was doing, up to the end of the last subagent even when it goes on after the turn, a failed call marked `✗`. The subagents come costliest first once they have all ended, each under the one that started it.
- **Files:** the files changed since the session began, in every repository or worktree the session worked in, each with git's status letter and its lines added and removed, with a bar of them from 56 columns. The header has the branch, with how far it is ahead of its upstream (`↑2`) or behind it (`↓1`). Click a file to see its diff. git cannot say who changed a file, so your own edits are listed too.

Outside the pane:

- **Subagent rows:** Claude Code's own row for each subagent also shows the call it is running, whether it is stuck or over its limit and, with an API key, what it has spent.
- **Alerts:** a row above the prompt while a loop is stuck, and a desktop notification when a loop gets stuck or a subagent passes its limit.
- **Footer:** the model, context, plan limits (or spend, with an API key), cache, and the session's time, under the prompt. It is off by default.

<details>
<summary>The pane as text</summary>

```text
  STUCK ×3                                    turn 3 · 3.9s
╭─ Now ────────────────────────────────────────── 6 calls ──
  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━  base 260k of 264k
  · model   opus-5-5  900 out       ████   4   3.6k   1.5s
 · files   Read auth/session.ts       ▪   1          0.8s
 ✗ shell   Bash npm test -- auth  ⊘⊘✗✗✗   5          0.8s
   ▲ stuck  main  Bash npm test -- auth          ×3  2.4s
╰───────────────────────────────────────────────────────────
╭─ Context ─────────────────────────── 124k of 200k · 62% ──
  200k ┤                       ▃           ▃
  150k ┤                  ▁▃▅▇██     ▁▂▃▆▇██        ▁▁▂▄
  100k ┤              ▂▄▅███████ ▁▄▅▆███████  ▂▃▄▅▆▇████
   50k ┤▄▄▄▄▄▄▄▄▅▅▅▅▆███████████████████████▇███████████

  ⇣ compacted 09:17  168k → 41k
  ⇣ compacted 09:15  168k → 41k
╰───────────────────────────────────────────────────────────
╭─ Permissions ────────────────────── 1 asked · 2 refused ──
 ✓ success (1)
 ✗ failed (3)
 ⊘ refused (2)
╰───────────────────────────────────────────────────────────
╭─ Turns ───────────────────────────────── session ~$1.87 ──
 ▶ 3  fix the auth tests                     3.9s  ~$0.42
   2  review the session module              3.8s  ~$1.14
   1  map the auth flow                      1.5s  ~$0.31
╰───────────────────────────────────────────────────────────
```

In Now, the number on a row counts that kind of work over the session: five shell commands here, two refused and then three times the same failing test, as the marks before the number show. `shell` has no tokens yet: no request has carried what those commands returned.

</details>

## Options

Set these in `/config` or in your settings file:

| Option | Default | What it does |
| --- | --- | --- |
| `footer` | `false` | Show the model, context, plan limits (with when a window will be full, if that comes before its reset), cache and the session's time under the prompt. In the terminal only: the desktop app draws no status line. |
| `notify` | `true` | Send a desktop notification when a loop gets stuck or a subagent passes its limit. |
| `agentLimitUsd` | `0` (off) | With an API key: mark a subagent whose estimated cost passes this many dollars. |
| `agentLimitTokens` | `0` (off) | On a subscription: mark a subagent that passes this many tokens, as Claude Code's own row counts them (its latest request's input and all its output). |

```json
{ "pluginConfigs": { "loopscope@kiycoh": { "options": { "footer": true, "agentLimitTokens": 200000 } } } }
```

[docs/reference.md](docs/reference.md) describes every section in full, with a glossary and the known limits. To work on the mod, see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
