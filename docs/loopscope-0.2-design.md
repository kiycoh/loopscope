# loopscope 0.2 — pane redesign, footer, three loop instruments

## Intent
Make the pane readable at a glance in a terminal: short phrases, symbols, indentation, spacing; no long
strings. Bring the footer into the same visual language. Add the three observations only a hook inside
the agent loop can make: a stalled loop, what fills the context, and the cost of permission prompts.

## Approaches considered
- Pane: framed blocks (picked), instruments panel, loop trace tree, table, tabs. Frames read best.
- Visuals inside frames: on the frame lines (picked: zero extra rows), a micro-bar column (crowds rows),
  a dedicated instruments frame (6 rows, far from what it describes).
- Footer: drawn by loopscope under the status line command's own line (picked), or a restyled bash script
  (duplicated logic, 10 s refresh).

## Pane (style 1 + instruments on frame lines)
- Frames drawn in characters (a terminal Box border takes no title): Turn, Agents (only with agents),
  Requests, Context, Tools. Every row exactly `bodyColumns` cells.
- Turn: live requests; `▲ stuck?` row when a loop stalls. Bottom line: cache gauge `━╌` + time left,
  or `○ cold · next rewrites N`.
- Requests: one row each; a second row only on an anomaly (cache miss) or server tools. Top line: t/s
  sparkline; bottom line: cache-hit sparkline.
- Context: used categories (engine's local `summary` estimate, refreshed when context changes; never the
  token-count API), top 3 tool results by tokens they added (≥2k). Bottom line: context gauge.
- Tools: rule suggestion row first, then calls newest first with their permission note. Bottom line:
  waited on you vs tools ran.
- Height ladder: ≥30 rows roomy; 20–29 frames with fewer rows; <20 rows or inline placement: frames become
  one-line title rules, bottom-line instruments move into the rule.
- Glyphs: ▶ live, ⟳ running, ✓ ok, ✗ failed, ⊘ refused, ▲ anomaly, → suggestion, ◆ main, ● warm, ○ cold.
  No emoji (⚠ removed).

## Features
1. Stall: per loop (agentId), the same call (tool + full input, hashed; raw args never stored) 3 times in a
   row, or 3 consecutive errors with the same text. Shown in the Turn frame and as a footer anomaly; gone
   once the loop does something else.
2. Context hogs: per loop, prompt growth between two requests minus the previous response's output, split
   among the tool results in between by result length. Negative deltas skipped; only lengths stored.
3. Permission friction: time from call to run when a person approved (not host, not auto mode); tool run
   time; approvals counted per rule. Rule suggested at ≥3 approvals, only for a single simple command
   (no `&&`, `|`, `;`, `$(`), never a bare-binary wildcard: `Bash(npm test:*)`, never `Bash(npm:*)`.
   Suggests only; never writes settings.

## Footer
- `userConfig.footer` (boolean, default false); the StatusLine hook is registered only when on.
- Rows: `╭ ` + the command's own output (passed through `next(e)`, colours intact), `╰ ` + instruments:
  ctx gauge, cache, 5h and 7d gauges with reset, session cost, anomalies (cold cache, stuck loop).
- Boxes, not a width ladder: each instrument is a Box in a `flexWrap="wrap"` row (columnGap 3); what does
  not fit flows to the next row, up to `maxRows`. Order by priority: anomalies first, then ctx, cache, cost,
  5h, 7d, so whatever is cut is the least important. The script's line 1 wraps its groups the same way
  (greedy fill against COLUMNS). `e.viewport.isFullscreen` / `columns` / `rows` are known to the hook.
- No buttons in the footer: the engine's status line takes no keys (Box, Text, Link only).
- Turned on in settings with `pluginConfigs["loopscope@inline"].options.footer = true` for a
  `CLAUDE_CODE_PLUGIN_DIRS` load, `pluginConfigs["loopscope@kiycoh"]` for a marketplace install.

## Clickable boxes (pane only)
- Every box in the pane (request, tool, agent, context) is a plain Button: a click expands its details
  inline as a `├` list (tool: check, judge, waited, ran, result tokens; request: prompt, cache read/write,
  miss cause, stop, effort). One open at a time.
- Alert band above the prompt, only while an anomaly is live (stuck loop, cold cache with a rewrite), with
  one button that opens the pane. Nothing drawn otherwise.
- Later, out of scope: moving boxes between footer and pane. The TUI has no drag and drop; a per-box
  "pin to footer" button with the layout kept in `$.store` would emulate it.

## As built (0.2.0), where it differs from the above
- Frames are open: top `╭─ … ──` and bottom `╰─ … ──` lines only, no `│ ╮ ╯`. A pressable row is drawn one cell
  narrower (the terminal keeps the Button's left column for the focus bar). From 30 rows, a blank line separates
  tool calls; a call and its `└` note stay together. Requests are not spaced.
- Frames stand one blank line apart (framed mode only). Tools lists the newest call first; the allow rule
  suggestion is the last row, above the waited-on-you line it relates to (0.2.1).
- Alert band: only for a stuck loop; a cold cache shows in the Turn frame and the footer, not the band.
- Footer order: stuck loop, cold cache, model, ctx, warm cache, cost, 5h, 7d. The model box was added.
- Stall: Bash's `description` is left out of the call hash (a reworded retry is the same call), and a command
  containing `sleep` never counts as a repeat (polling on purpose).
- With a status line command and `maxRows` 1, the command keeps the row and the instruments are not drawn.

## Unverified until live
A person's approval path (tests cannot play one: `approver` is pinned; the suggestion row and the waited
line are tested from seeded state); the footer's row count when the boxes wrap on a narrow terminal;
`next(e)` composed inside a StatusLine tree (validates in the test kit). CI installs the latest
`@anthropic-ai/claude-code` from npm.
