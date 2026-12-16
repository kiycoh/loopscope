# loopscope reference

The full reference for [loopscope](../README.md): every section, the glossary and the limits.

loopscope shows what Claude Code is doing while it works. A live pane beside the chat says what the session is doing (idle, thinking, writing, calling tools, stuck, waiting on you), where its calls are going station by station (model, files, shell, browser, web, MCP, agents, skills, hooks), what needs you now (a loop that repeats itself, a prompt waiting on your answer, an agent past its limit, a request that failed, fell back or started slowly), what fills the context and when it compacts, which files changed since the session began, in every repository it worked in, who decided each permission, and what each turn cost and where its time went, down to every request, call, agent and hook. It also adds each subagent's current call to Claude Code's own agent row, and can draw its instruments in the footer under the prompt.

It is a [mod](https://code.claude.com/docs/en/plugins/mods/overview): it runs inside Claude Code, reads the engine's own events, and needs no proxy, collector, or log parsing. It only watches: it hooks no event that Claude Code documents as behaving differently once a mod hooks it.

## What it shows

Each fact has one home. Sections with nothing to show are left out, and every row that opens is pressed (click, or Enter) to show its details and pressed again to close them.

| Where | What you see | Where it comes from |
| --- | --- | --- |
| **State line** | The pane's first line, always there: what the session is doing, highlighted. `IDLE` (no turn running and no subagent at work), `AGENTS ×N` (no turn running, N subagents still at work), `WAITING` (a request sent and no token yet, or a turn between requests), `THINKING`, `WRITING` (text or a tool call), `CALLING ×N` (the main thread's calls running), `STUCK ×N`, `WAITING ON YOU` (anything waiting on your answer: a permission prompt, a question, a dialog); when two hold, the later in this list. While the model streams, how long it has been in its phase. On the right, the last turn and its time | `turn.step`, `tool.check`, `session.state`, `turn.start`, `turn.complete` |
| **Now** | What runs now and what needs you, station by station: `you` while a permission prompt waits on your answer, with the call it asks about (a subagent's by its name); `model`, the main thread's model (`waiting`, `thinking`, `writing` or `calling` while it streams, else its last request's output); where the main thread's calls went, read from the tool's name alone (`files`, `shell`, `browser`, `web`, `mcp`, `agents`, `skills`, `other`; a shell command is `shell` whatever it runs, an MCP server named for a browser is `browser`); and `hooks`. Each row: `●` at work, or `✗` / `⊘` when its last call failed or was refused; the call running, else the last one; how many in the session (requests for `model`, runs for `hooks`); the call's time. From 50 columns, before the count, the station's last five ended calls on the main thread among those kept, the latest at the right (`▪` ok, `✗` failed, `⊘` refused); on `model`, the output speed of the main thread's last five requests that have one, `▁` to `█` on the fastest of them, and the effort after the model's name. Where the `model` row would be cut, the effort goes first, then the name: the phase stays whole. A pane of 30 rows or more lists every station used, as long as Turns keeps three rows; a shorter one lists those at work, with something under them, or open. Pressing a station (`files` to `other`) opens it: its failed calls and the tools' run in all over the session, the typical run of its calls kept (from three) and its three slowest (from two; a call you pressed stays, in the third's place), each opening as a call does; `you`, `model` and `hooks` do not open. Like a turn's `tools`, a run leaves out the checks and the wait for your approval. Under its station: a running agent Claude Code draws no row for (`agents`); `▲ stuck`, the same call or the same error three times in a row in one agent (a subagent's under `agents`); `▲ <agent> over limit`; with the footer off, the main conversation's cache when it is cold or has under five minutes left (`model`); for the running turn `✗ no response`, `▲ fallback` (another model answered), `▲ slow start` (a first token 3× the agent's typical wait and at least 5 s) and `▲ rewrote Nk` (a request that read under half of the previous prompt from cache) under `model`, or `agents` for a subagent's request; `▲ slow hook` (one run of 1 s or more, `hooks`); `↻ re-read` / `↻ re-edited` for work done over (`files`). Pressing a request's or a hook's anomaly opens it in Turns; a stuck loop or the cache opens its details; a stuck or over-limit subagent, its transcript | `turn.step`, `tool.check`, `session.state`, `session.measure`, `$.agent.list()`, the classic hook events |
| **Sessions** | Your interactive Claude Code sessions on this machine with the mod loaded, this one included, one row per folder with how many it holds. The row speaks for the folder's most pressing session: its state as its own state line says it (with what it waits on, in Claude Code's words), and how long it has been in that state; waiting on you first, then stuck, then at work, then idle. A press lists the folder's sessions, each by the name you gave it (`/rename` or `--name`), else by its last turn's title; this session's has `(this)` beside it. A roomy pane adds, under a closed folder, the name of the session waiting on you or stuck and, under that session once listed, its turn's title. Left out when no other session is active. A session that has not written its row for 30 s is gone | `$.store`, `$.session.id`, `session.start`, `session.end`, `session.state`, the name from `classic.SessionStart` and `classic.UserPromptSubmit` |
| **Limits** | On a subscription, each limit window, 5 hours then 7 days: a bar of its use (20 cells, 10 under 56 columns), `┃` on the share of its time gone by, its use in percent, where it is going and, at the right, when it resets. Where it is going: `full in ~48m` (`warning`) when its use is ahead of its time, at its average so far; `resets first` when not; `measuring` for its first 15 minutes (5 h) or day (7 d); `reached` (`error`) at 100% (a window not yet full reads `99%` at most, here, in Turns' header and in the footer); `reset passed` (dim) when it was read before its reset and drawn after; nothing without a reset time. The bar's color goes past `┃` only when the window fills early. While a window fills early the header says by how much (`5h fills 1h18m before its reset`), the earlier one if both do. Under 56 columns, or where any row's words would not fit, every row has the short words (`~48m`, `ok`, `…`, `full` for reached, the reset with no `resets`); where even those would not fit (a 7-day window in its last day, at 36 columns), both bars give up cells, down to 4. With the footer off, in a roomy pane, it is always there and the first thing to go when the pane is too full; in a shorter pane, or with the footer on, only while a window fills early or is reached; under title rules, not where Turns would keep fewer than three rows. While it is drawn, Turns' header counts the turns; while it is not, that header has the windows. An idle pane redraws it once a minute while a reset is to come | `session.measure`, `$.session.usage()` |
| **Context** | How full it is and when it compacts next. A curve of the fill, on the scale of the window: a column for each time it moved, up to the latest 400, the highest of several where the pane has fewer columns, each row in the color of the fill it stands for. Four rows in a roomy pane, two in a framed one. With auto-compaction on, the row its threshold falls in has it for a label (`⇣167k`, `suggestion`) and a dim `╌` in its empty cells to the row's end, so it shows with few requests too. Pressing the curve shows `fixed`, what every request carries before the conversation, by source (each plugin's skills, each MCP server's loaded tools, each memory file, custom agents); without a curve (no response yet, a pane too short for frames) `fixed` is a row of its own. Beneath the curve, one blank line apart in a roomy pane: the tool results that grew the prompt by 2k tokens or more, one row per call with its repeats summed (`▲` from 15k). Each compaction, with its time and sizes | `session.measure`, `$.session.usage()`, `turn.step`, `session.compact` |
| **Permissions** | Every call of the session by outcome, one row each: `✓ success` (left out of a pane too short for frames), `✗ failed`, `⊘ refused`, `⟳ waiting` (asked, no answer yet). The counts are the session's, past the calls kept. `✗ failed` opens to its kinds of error (`3 kinds` beside it when there are more than one): the tool and the line of the error that says what went wrong, what changes from call to call as `#`, the most frequent first, with how many and when the last ended; a kind opens to its calls. An error on a call's input (an Edit whose text is not found, or that would change nothing) is a failure too. The other groups open to their calls, newest first; each call has who decided it (`your rule`, `auto`, `hook`, `you`, `host`) and the rule or reason, and opens to its details. An open group too long for the pane keeps the call you pressed and marks the cut `…`; where a row or two is all the room, the mark goes first, then the rows above the call, and the call stays, its details cut. After you approve three calls one allow rule would cover, `→ allow Bash(npm test:*)?` suggests it (not while a loop is stuck or a prompt waits). The bottom line is how long calls waited on your answers | `tool.check`, `tool.judge`, `session.state`, the classic tool events |
| **Turns** | Each turn of the main thread, newest first, the live one marked `▶`: the prompt's first line, how it ended when not by an answer (`✗ <error>`, `⊘ refusal`, `■ you stopped it`, `■ Claude Code stopped it`, `■ another session stopped it`, `↶ rewind`, `⊘ permission denied`), its duration and its spend. `earlier` carries spend before the oldest turn listed, so the column adds up to the header. An open turn draws its time as a bar that fills the row, each part in its color, named beneath with its time over as many lines as they need: `wait` (for the first token), `think`, `write`, `tools`, `you`, and `hooks` from 5% of the turn (below that its own row says it); a part that would read `0.0s` is left out, and a turn with no time yet has neither bar nor names. Its `requests` row says the share of its prompts read from cache (`91% cached`). It groups its requests (agent, `req N`, model, time to first token, output, generation speed, spend), its calls (failures first, each with its whole command and permission verdicts) and its hooks (runs, time, text handed to the model, blocks). In a turn with subagents, lanes take the bar's place, its names staying beneath them: a scale of time from the turn's start to its end, or to its last agent's when one goes on after it, as those in the background do (marks at 10 s, 30 s, 1 m, 2 m, 5 m, 10 m, 30 m, 1 h, 2 h and on, the shortest that leaves six cells between two), `main`'s lane, then a row for each subagent: its type, under the agent that started it with `└` (three levels drawn), `✗`, `■` or `⊘` before it when it failed, was stopped or was refused; its lane; and, from 56 columns, the tokens of all its requests (with an API key, the engine's dollars) and its time, plain while it runs. A lane is what its agent was doing at each moment, in the bar's colors: the wait for the model, thinking, writing (text or a tool call), a call running, a wait on you; `✗` where one of its calls failed. `main`'s stops at the turn's end: what it does in later turns is in theirs. A name never touches its lane, and a lane with anything on it shows at least one cell. The agents come the costliest first once the turn and its agents have ended, by start while any of them runs; eight are listed, then `… N more`. The first 12 agents of a turn have a lane, and the latest 10 turns keep theirs: an older turn has its bar, its agents their rows. Pressing an agent opens its details (task, model, requests, `engine`, tools, cost, handoff, status) and its transcript in the main view; pressing it again closes it and leaves the turn open | `turn.start`, `turn.complete`, `turn.step`, `classic.Interrupt`, `agent.spawn`, `agent.report`, the classic hook events |
| **Files** | The files git lists as changed that were not so when the session began, in every repository the session worked in, a linked worktree being one of its own. Each has a letter (`M` modified, `A` added or untracked, `D` deleted, `R` renamed, `U` in conflict), its path from the repository's root (cut from its start when the row is too narrow), and the lines added and removed against HEAD, the latest change first. From 56 columns the figures stand in columns and each file has a bar of 12 cells, added then removed, scaled on the largest change drawn; a file with no figures has none. The header leads with the branch, as `git status` gives it with the list (`main ↑2 ↓1`: ahead of its upstream, behind it; `(detached)` as git says it), cut to 24 cells; where the header is too narrow for it, the branch goes and the figures stay. With more than one repository listed each name row has its own branch at its right, where the name stays whole beside it. With files in more than one repository, or in one the session did not start in, each repository's name stands above its files, the one changed last first. The header counts the files and sums their figures, the dim rows' too. A file git no longer lists (committed, or put back) stays, dim, with the last figures it had. Pressing a file opens its diff against HEAD in a pane of its own beside this one, read at the press and drawn by Claude Code's diff component; Esc closes it. Up to six rows where the pane is roomy (30 rows or more, with three left for Turns), four in a framed one, two under a title rule, then `… N more`. `not read: <reason>` when git gave no list, on one of those rows. Left out while nothing changed, outside a repository, and in a `-p` run | `git status`, `git diff`, `classic.PostToolBatch`, `tool.check`, `turn.complete`, `session.start`, `session.end` |
| **Agent rows** | Claude Code's own row for each subagent or teammate, with loopscope's part after the task: the call it is running (40 characters at most) and, once it has run a minute, for how long (`for 2m`), `▲ stuck ×N`, `▲ over limit`, and its spend with an API key. The engine keeps its own columns: time and tokens | `ui.render` `AgentRow` |
| **Band** | One row above the prompt, only while a running loop is stuck, with a button that opens the pane | `ui.render` `AbovePrompt` |
| **Footer** | Off by default. The model, context, the limit windows each with its reset, the session's spend with an API key, the cache (warm or cold), the main thread's think, tool and write time over the session and, last, a stuck loop, as boxes that wrap onto the next row when the terminal is narrow. With the footer on, the pane leaves the model, the context fill, the cache and the session's spend to it | `ui.render` `StatusLine`, `session.measure` |
| **Notifications** | On by default. One desktop notification when a loop gets stuck, and one when an agent passes its limit | `$.ui.notify` |

A call's row shows as much of its command as fits; opened, the command is whole, over up to eight lines, and loopscope asks Claude Code to bring that call's row in the conversation into view. An agent's row in Turns, and a stuck or over-limit agent in Now, opens that agent's transcript in the main view instead. Where Claude Code does not move, the open row says why in a `chat` line, in Claude Code's own words.

A loop counts as stuck after the same call, or the same error, three times in a row; the main thread's ends with its turn, so the next prompt starts clean. Bash's own description of the call is ignored, so a reworded retry is the same call. A command that runs `sleep` is taken as polling and never counts as a repeated call, though the same error three times in a row still does. Short of stuck, `↻` lists the same read (same file, same range) three times with no edit of that file between, or five edits of one file; the count starts over after a compaction.

## Units follow billing

loopscope reads how the session is paid for from the limit windows Claude Code reports:

- **Subscription** (5-hour or 7-day windows): no figure is shown as dollars spent. Turns read `412k in · 3.1k out`, agents their token count, and Limits the windows (or, where Limits is not drawn and the footer is off, the Turns header). The engine's dollar estimate appears only in details, as `≈$0.31 at API list price, not billed`. Once a subscription, always one for the session.
- **API key** (no window once a response is in): `~$` everywhere, the engine's estimate at list price.
- **Gateway** (a spend window alone): as an API key, plus `spend N% used`.
- **Not known yet:** no spend figure at all.

## Glossary

| UI | Meaning |
| --- | --- |
| `session` | From start to `/clear` or exit. |
| `turn N` | One prompt of yours and everything the main thread does until it hands back. Numbered in the session, titled by the prompt's first line (a slash command by the command, a message Claude Code sends itself by its kind, as `[agent message]`). Main thread only. |
| `main` | The main thread. |
| `agent` | `main` or a subagent. |
| `req N` | One call to the model, numbered per agent across the session, from 1. |
| `call` | One use of a tool. |
| `▲` | An anomaly: look now. In Now while it lasts; the band, the footer and an agent's row point to it. A turn's details keep it on the request it happened to, and Context marks a result of 15k or more. |
| `▲ stuck` | The same call, or the same error, 3 times in a row in one agent. |
| `↻ re-read N×` / `↻ re-edited N×` | Work done over: the same read 3× with no edit between, or one file edited 5×. |
| `◷ you` | A permission prompt waits on your answer: Now's `you` row, with the call it asks about. |
| `CALLING ×2` | The state line: the main thread's calls running side by side. |
| `AGENTS ×2` | The state line: no turn running, two subagents still at work. You can type; their reports will start a turn. |
| `Sessions` · `N active` | Your sessions on this machine, this one included, that wrote their row in the last 30 s. Left out while this is the only one. |
| `M` · `A` · `D` · `R` · `U` | Files' letters, as git names a change: modified, added (untracked too), deleted, renamed, in conflict. |
| `+96 −31` | Files: lines added and removed against HEAD, git's own count. None for an untracked file, whose lines are not counted. |
| `not read:` | Files: why there is no list: more than 500 changed files, or git's own first line. |
| `success` · `failed` · `refused` · `waiting` | Permissions' groups: ran fine; ran and errored; never ran; asked and not answered. |
| `you answered in` | Total time calls waited on your answers; auto mode's and the host's answers are not counted. |
| `⊘` refused / `✗` failed | Refused: never ran. Failed: ran and errored. |
| `your rule` · `auto` · `hook` · `you` · `host` | Who decided a permission. `host` is the program hosting Claude Code answering an ask. Any other decider is written as the engine names it, on the `└` line. |
| `■ you stopped it` · `↶ rewind` | How a turn ended when an interrupt ended it: who stopped it, or why. |
| `earlier` | Spend before the oldest turn listed: turns loopscope did not see, or past the 30 kept. |
| `→ allow …?` | A suggestion; it never writes settings. |
| `▸` | The row opens. |
| `fixed` | What every request carries before the conversation, by source. |
| `+39k Read … ×3` | How much a result grew the prompt, summed over its repeats. |
| `⇣ compacted` / `compacts in ~N req` | A compaction that happened; the forecast of the next. |
| `cache` | Only the main conversation's prompt cache: `● cache 4m left` or `▲ cache cold · next rewrites 124k`. |
| `▲ rewrote 19k` | A request that read under half of the previous prompt from cache. |
| `~$` | The engine's estimate at list price. With an API key only. |
| `412k in · 3.1k out` | On a subscription, a turn's tokens summed over its requests: in = input + cache read + cache write; out = output. |
| `≈$ at API list price, not billed` | The engine's estimate on a subscription, in details only. |
| `wait · think · write · tools · you · hooks` | An open turn's time, as a bar and by name: the wait for the first token, thinking, writing text or tool calls (the model's time is those three), tools running, your answers, hooks. Shares of the sum: tools that ran side by side each count. Zero thinking when Claude Code streams none. |
| `91% cached` | The share of a turn's prompt tokens read from cache, over all its requests. |
| `0      1m     2m` | An open turn with subagents: the scale of time over the lanes, to the turn's end or its last agent's, whichever is later. |
| `━━━✗` | An agent's lane in an open turn: what it was doing at each moment, in the bar's colors; `✗` where one of its calls failed. |
| `└ Explore` | A subagent started by the agent above it. |
| `engine  34k tokens` | An agent's details: Claude Code's own count, as drawn on the agent's row under the prompt: its latest request's input and all its output. The agent limit reads it. |
| `tt · ttu · ot` | The main thread's time since the session began: thinking, tools running, output written (text and tool calls). Without the wait for the first token, your answers and hooks; a subagent's time is inside its Agent call. Like a turn's `tools`, ttu adds each call's time: calls that run side by side each count. |
| `5h 34% used · 2h7m` | A limit window: used, not left, and when it starts over. |
| `5h ━━━┃━╌╌  78%  full in ~48m` | Limits: the window's use, `┃` on its time gone by, and when it is full at its average so far. `resets first`: it is not. `measuring`: too early to say. |
| `▪▪✗⊘` | Now: a station's last calls, the latest at the right: ok, failed, refused. |
| `4 failed · 6m12s in all · typical 3.1s` | Now, a station opened: the session's failed calls and the tools' run in all; the median run of the calls kept. |
| `slowest` | Now, a station opened: its three longest runs among the calls kept, each with when it started; a call you pressed stays, in the third's place. |
| `✗ failed (7)  3 kinds` | Permissions: the failed calls, of so many kinds of error. |
| `×5  09:17` | Permissions: a kind's calls kept, and when the last of them ended. |
| `#` | In a kind of error: what changes from call to call (a number, a path, a URL, an id). `TS2345` and `E404` are kept: they name the error. |
| `▃▅▂█` | Now: the output speed of the model's last requests, on the fastest of them. |
| `opus-5-5 xhigh` | Now: the model and the effort it was asked for. |
| `⇣167k ┤` | Context: the row of the curve where auto-compaction comes. |
| `main ↑2 ↓1` | Files: the branch, commits ahead of its upstream and behind it. |
| `+3k chars` | Text a hook handed the model. In characters, because the engine gives no tokens for it. |
| `?` | Unknown. Never 0. |

Glyphs: `┃` the time gone by in a limit window, `▶` live turn, `●` a station at work or a warm cache, `⟳` a running agent, `✓` ok, `■` stopped, `○` cold.


## Next to a status line

The footer keeps your own status line. When you have a `statusLine` command, its output stays on the first row, marked `╭`, and the instruments follow on the next, marked `╰`. When the footer has a single row, your command keeps it. Without a command, the instruments are the footer.

A status line such as [claude-hud](https://github.com/jarrodwatts/claude-hud) keeps the session's state in view. loopscope opens the loop itself: what each turn cost and where its time went, whether each request hit the cache, what each subagent is doing and spent, why each tool call was let through or stopped, and when the loop is going in circles.

## What it can and cannot do

- **Live only.** loopscope shows the session in front of you, and the state of your other sessions while they run, and keeps nothing after them; `/clear`, or a resume from inside a session, starts the pane over. For usage across sessions, use `/usage` (24 hours and 7 days), the `session-report` plugin or [ccusage](https://github.com/ryoppippi/ccusage). For a team, use Claude Code's OpenTelemetry export.
- **Local only.** The mod makes no network requests. It starts one program, git, and only to read: `git rev-parse`, `git status`, `git diff` and, for a file pressed that git does not track, `git ls-files`, with no lock taken, no file monitor, no external diff and no text conversion, and 5 s at most for each. A clean filter that a repository's settings name (Git LFS) does run, as it does for your own `git status`. git is asked when an interactive session starts or starts over, after a batch of tool calls in the repositories the batch names (a batch of calls Claude Code marked read-only asks nothing), in every repository met when a turn ends, and for one file when you press it. No hook waits for the answer. Its one file is its own store (`$.store`, a JSON file under Claude Code's configuration directory): each interactive session writes one row there every 5 s (its id, the name you gave it, folder, last turn's title, state and, once heard, the context's fill and the limit windows, which the pane does not draw: they are for an agent that reads the file) and reads the others'; a session's row goes when it ends, and the store is cleared when the last active session ends or when one starts with no other active. A `-p` run or an SDK script writes nothing. `claude plugin validate` lists every call it makes: `$.agent.list`, `$.clock.every`, `$.clock.now`, `$.command.register`, `$.env.get`, `$.fs.exists`, `$.fs.stat`, `$.process.run`, `$.session.id`, `$.session.usage`, `$.state.get`, `$.state.set`, `$.store.delete`, `$.store.get`, `$.store.keys`, `$.store.set`, `$.ui.notify`, `$.ui.open`, `$.ui.resolve`, `$.ui.scroll`, `$.ui.view`. `$.env.get` reads `HOME` alone. It asks `$.session.usage` for the status line's figures or for the `summary` breakdown, Claude Code's local estimate, never for the one that calls the token-counting API.
- **It watches; it does not decide.** Streamed chunks pass through unchanged. Every other hook returns exactly what the chain beneath it answered: the permission verdict, the compacted messages, an agent's report, a classic hook's result. `session.state`, `classic.Interrupt` and `session.end` are only heard. If a bookkeeping step fails, the error is dropped and the session goes on as if the mod were not there.
- **No documented side effect: no hook on `tool.call`, `tool.run` or `classic.PreToolUse`.** Claude Code documents that a mod hooking `tool.call` or `tool.run` for a tool, even one that only passes the call on, turns off for that tool a web fetch's or web search's move to the background, a served call's live output, and Code Mode's wait for a stopped result. loopscope hooks neither, and leaves `PreToolUse` alone as a precaution. It follows a call from its permission check (`tool.check`) to the classic event that ends it, and takes the time the tool ran from the engine's own figure on that event. What that costs:
  - A call's time starts at its permission check, after any `PreToolUse` hook and any other mod's `tool.call` hook.
  - No event says you refused a prompt. A call still open when its loop asks the model again, or ends its turn, is closed then: as refused if it was asked about, as done otherwise.
  - A call another mod refuses at `tool.call` never reaches the check and is not listed.
  - A result's size is the size of the tool's response as hooks receive it, not of the text the model reads.
- **Files is git's list, not Claude's.** A file enters once its letter or its figures differ from what git listed when the session began (or, after a `/clear`, when the pane started over), so it holds whatever changed since, whoever wrote it: Claude, a subagent, a shell command, your editor, another session in the same folder. git cannot say who. What it leaves out: a file in no repository or ignored by its own, a change made and committed before the next read, and an untracked file that was already there when the session began. A file already changed at the start and changed again shows its whole figures against HEAD, not the session's part. The box takes rows like any section, so a pane that was just tall enough for its frames goes to title rules once a file is listed.
- **How Files finds a repository.** It reads the folders out of the calls. For a shell command: where it moves to (`cd`) or sends git (`git -C`), else the folder it ran in, and any repository already met whose path it names. For a file tool: the file's folder. A folder held in a variable (`cd "$TARGET"`) is not followed. A repository first read after the command that changed it has no earlier list to compare with, so there each file's time says whether it changed before the session.
- **Billing is read, not asked.** The mode comes from the limit windows Claude Code reports. With an API key no window is reported: that reading is taken from Claude Code's types and has not been checked against a live API-key session. `$.session.identity()` is not used.
- **Agent rows on every surface.** Claude Code asks for an agent's row on every surface it draws one, so loopscope's part shows in the desktop app, VS Code and mobile too. A row hidden by your settings counts as no row: that agent is listed in Now.
- **Notifications are heard twice.** A notification loopscope sends is also heard by your `classic.Notification` hooks, which can refuse it; a refused one is not sent again. Nothing waits on a notification: the call or the report that set it off goes on at once. A terminal raises it as its notification sequence or bell; tmux may not show it. Claude Code already notifies its own permission prompts, so loopscope does not notify waits.
- **Hook time is per event, not per hook.** It is the time everything under loopscope took on that event: your settings hooks, plugins' hooks, other mods. Hooks from managed settings run above every mod and are not in it. An event counts as a run only when that took 5 ms or more, handed the model text, or blocked.
- **A retry is not visible.** Claude Code does not show a mod the retries inside a request. What shows is their effect: a slow start, a request with no response, a turn that ended on an API error with its kind, and a fallback to another model.
- **`fixed` is the engine's itemization.** Sources come from Claude Code's local estimate. What a build does not itemize (the system prompt's sections, the built-in tools) is in the total and not in the list.
- **The compaction forecast is an extrapolation**: the room left before the auto-compaction threshold, over the main prompt's average growth across its last requests.
- **Estimates, not bills.** Dollar figures are Claude Code's own client-side estimates at list price, the same figures `/usage` shows.
- **A request's cost is a difference.** Claude Code prices the session and each agent, never one request. A request's cost is what its agent's share of the estimate grew by while it ran. A side query the engine bills during a main-thread request (auto mode's classifier, a compaction) lands on that request. A turn's spend is the session's growth over the turn, so its requests need not add up to it.
- **Context growth is attributed, not measured.** A tool result's share is the prompt's growth between two requests, less the previous response, split among the results in between by their size.
- **It suggests rules; it never writes them.** Only approvals you gave count, not the host's or auto mode's, and only for a single simple command: no `&&`, `|`, `;` or `$(`, never `rm` or `sudo`, and never a bare `Bash(npm:*)`.
- **Time to first token** is measured from when the request reaches the mod to its first streamed piece of content, so it includes network time and queueing.
- **The session keeps the last 30 turns** and, per turn, as many requests and calls as fit the session's caps; an older turn's group says how many were not kept.


## Samples

Pressing a turn opens where its time went and what it did, by group; pressing a group lists it, and pressing an item opens its details. In the pane the bar's parts have the colors of their names:

```text
╭─ Turns ───────────────────────────────── session ~$1.87 ──
 ▶ 3  fix the auth tests                     3.9s  ~$0.42
   2  review the session module              3.8s  ~$1.14
    ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    wait 1.0s  think 1.2s  write 0.8s  tools 0.8s
   requests (2)  92% cached
   calls (3)
     ⊘ Bash  rm -rf build                            0.0s
       └ refused when asked: Bash needs approval
     ⊘ Bash  git push --force                        0.0s
       └ blocked by Bash(git push:*)
     ✓ Read  auth/session.ts                         0.8s
   1  map the auth flow                      1.5s  ~$0.31
╰───────────────────────────────────────────────────────────
```

A turn with subagents, opened, at 60 and at 36 columns: a reviewer with an Explore it started, and an Explore whose last call failed. From the tests, with the pressable rows one cell to the right, as the terminal draws them:

```text
╭─ Turns ───────────────────────────────────────────────────
    1  turn 1                    4m12s  412k in · 3.1k out
               0      1m     2m     3m     4m
    main       ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
    reviewer          ━━━━━━━━━                210k  1m20s
    └ Explore           ━                       38k   9.0s
    Explore           ━━━✗                      96k    42s
    wait 14s  think 52s  write 32s  tools 1m41s  you 48s
    requests (9)  91% cached
    calls (14)
╰───────────────────────────────────────────────────────────
╭─ Turns ───────────────────────────
    1  … 4m12s  412k in · 3.1k out
             0         2m
    main     ━━━━━━━━━━━━━━━━━━━━━
    reviewer      ━━━━━━
    └ Explo…       ━
    Explore       ━━✗
    wait 14s  think 52s  write 32s
    tools 1m41s  you 48s
    requests (9)  91% cached
    calls (14)
╰───────────────────────────────────
```

A station opened, with a command at work: what the session spent there, then its three slowest calls:

```text
╭─ Now ───────────────────────────────────────── 23 calls ──
 ● shell   Bash npm run build            ▪▪▪▪▪  23    12s
      4 failed · 6m12s in all · typical 3.1s
      slowest
      1m48s  ✓ Bash npm run build                   09:12
        52s  ✗ Bash npm test                        09:17
        41s  ✓ Bash npm test -- auth                09:20
╰───────────────────────────────────────────────────────────
```

Seven failed calls in three kinds, the Edit kind opened to its call. The kinds come from errors captured live in Claude Code 2.1.348 (a test runner's, an Edit whose text was not found, a Read of a missing file):

```text
╭─ Permissions ─────────────────────────────────────────────
 ✗ failed (7)  3 kinds
     ✗ Bash  AssertionError: # != #             ×5  09:17
     ✗ Edit  String to replace not found in fi… ×1  09:12
       ✗ Edit calc.py                                auto
     ✗ Read  File does not exist. Note: your c… ×1  09:04
╰───────────────────────────────────────────────────────────
```

Limits on a subscription, with the 5-hour window filling 1h18m before its reset, at 60 and at 36 columns:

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

A running subagent stays on Claude Code's own row under the prompt, with loopscope's part after the task (here on a subscription, captured live in Claude Code 2.1.340, the home folder renamed):

```text
  ◯ Explore  Run sleep and list hooks dir · Bash sleep 12 && ls /home/me/Documents/…   12s · ↓ 25.3k tokens
```

Files after one shell command (`sed -i` on a file, a new file, an `rm`) in a linked worktree of another repository, captured live in Claude Code 2.1.347 at 36 columns. A fourth file there was already changed when the session began, and is not listed:

```text
╭─ Files ──────── 3 files · +1 −2 ──
  core-fix
  D gone.txt                    −1
  M src/one.py               +1 −1
  A src/two.py
╰───────────────────────────────────
```

The footer, when turned on, with an API key and on a subscription:

```text
opus-5-5   ctx ━━━━━━━╌╌╌╌╌ 62% 124k   ~$1.87   cache ● 37m   tt 4m12s · ttu 6m40s · ot 1m3s   ▲ stuck Bash ×3
opus-5-5   ctx ━━━━━━━╌╌╌╌╌ 62% 124k   5h ━━━╌╌╌╌╌ 34% used · 2h7m   7d ━━━━━╌╌╌ 61% used · 1d   cache ● 37m   tt 4m12s · ttu 6m40s · ot 1m3s   ▲ stuck Bash ×3
```

The pane samples were drawn by the mod itself through Claude Code's test kit, from one scripted session whose turns add up to its total (`tests/loopscope.test.tsx`, "the README sample"), at the 60 columns of a docked pane; Limits from its own test ("Limits: each window with its pace"); Now and Permissions opened from theirs ("a station opened, as the spec draws it", "failed calls by kind, as the spec draws it"). The footer lines come from the same kit. The agent row was captured from a live session.
