# Ideas

Ideas to plan, not decided. One line each here; an idea that gets worked out gets its own file in this folder
(`YYYY-MM-DD-<topic>.md`). Once the owner decides to build one, it moves to a spec in `docs/superpowers/specs/` and
leaves this list.

## Open

- **ToolUse row notes:** loopscope's word (stuck, re-read, slow) on the call's own row in the conversation.
- **Cache-expiry toast:** a notice a minute before the main prompt cache goes cold.
- **Live thinking line:** the model's current thinking, one line, while it streams.
- **OTel collector:** export what the pane shows to an OpenTelemetry endpoint (conflicts with "local only").
- **Animated station map** (lot-map style, github.com/alexeyw/lot-map, MIT): costed at ~150–200 lines static, far more
  animated; the one-row form was chosen in 0.5 and the station rows in 0.6.
- **Sessions, more than state:** another session's spend, its context fill, or opening its transcript. 0.7 shows state
  only, as the owner asked. (The row carries the fill and the limit windows since the agent-row spec; drawing them is
  still this idea.)
- **Sessions, the names Claude Code makes up:** they are in `~/.claude/sessions/<pid>.json`, an internal file with no
  documented form; reading it would name every session and show a `/rename` at once.
- **The row for an agent, further:** when the limits were heard (`limitsAt`), the call running now, a background
  shell said as such rather than `IDLE`, and the title kept when the last prompt is another agent's message (today it
  reads `[agent message]`).
- **Files, more than the list:** who changed each file (the session's own Edit and Write calls as a second source,
  which would also cover files in no repository), a press that opens the call that wrote it.
- **From KOZMOS and the Kilimcinin plugins**, not decided
  ([research, 2026-12-16](../research/2026-12-16-kozmos-and-kilimcinin.md)): test results, a receipt on the turn's
  closing line, a desktop drawing. The rest has its specs.

## Moved to a spec

- Other sessions in the pane → [0.7](../superpowers/specs/2026-12-11-loopscope-0.7-design.md).
- A Files box → [0.8](../superpowers/specs/2026-12-12-loopscope-files-design.md).
- Files in every repository → [Files by git](../superpowers/specs/2026-12-14-loopscope-files-by-git-design.md).
- A press on a file that opens its patch → [boxes and curve](../superpowers/specs/2026-12-14-loopscope-boxes-and-curve-design.md).
- Sessions by folder → [0.8](../superpowers/specs/2026-12-13-loopscope-sessions-by-folder-design.md).
- Context fill and limit windows in the session row → [agent row](../superpowers/specs/2026-12-12-loopscope-agent-row-design.md).
- The pace of the limit windows, a turn's time, the files and the last calls as bars, the branch, the compaction mark →
  [limits and bars](../superpowers/specs/2026-12-16-loopscope-limits-and-bars-design.md).
- Failures by kind, pressable stations → [failures and stations](../superpowers/specs/2026-12-16-loopscope-failures-and-stations-design.md).
- Lanes per agent over a turn, subagents by spend → [lanes](../superpowers/specs/2026-12-16-loopscope-turn-lanes-design.md).
