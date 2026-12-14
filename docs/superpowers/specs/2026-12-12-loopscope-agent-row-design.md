# The session row, read by an agent

2026-12-12. Built on branch `agent-row`, merged into 0.8.0 on 2026-12-14.

## Why

The owner asked a coordinating session (2026-12-12, about 04:45 CET) whether loopscope could give it sight of the
harness's context, and if not, to make loopscope its interface to it. It could not: the store row carried state,
title, folder, `since` and `beatAt`. The context's fill and the limit windows were drawn in the pane and the footer,
for the person, and reached no file. An agent that paces other sessions needs exactly those two: on 2026-12-10 the
five-hour window stopped a coordinated run twice, at 85% forty minutes after it opened.

## Decided

- The row a session already beats into the store carries two more fields: `context` (`tokens`, `window`,
  `compactAt` when auto-compaction is on) and `limits` (each window's `kind`, `percentUsed`, `resetsAt`).
- Each is absent until the session has heard it, so a reader tells "not heard yet" from zero.
- The reader is anything that can read a file: `~/.claude/plugins/store/loopscope_<marketplace>-<hash>.json`, one
  `session:<id>` key per session. No command, no tool, no hook that writes into a prompt: the mod still only watches.
- The pane is unchanged. 0.7's decision that Sessions shows state only stands; this is not drawn.

## Not decided

- ~~A session's name (`/rename`): the engine gives the mod no call for it (2.1.346), so a reader that knows sessions by
  name still maps them by folder and title.~~ The row carries `name` since
  [Sessions by folder](2026-12-13-loopscope-sessions-by-folder-design.md), heard from `session_title`.
- When the limits were heard: an idle session's figures date from its last response, about its `since`. A reader
  takes the row that is not idle. A `limitsAt` field would say it outright and needs a new state field.
- Whether a session waiting on a background shell should say so; today it is `IDLE`.

## As built

`beatOnce` in `hooks/register.tsx` adds the two fields from the state it already reads; `PeerRow` in
`types/index.d.ts` documents them. One test: the row has neither field before a response and both after one.

## Live check

2026-12-12 05:06 CET, Claude Code 2.1.346, a `--plugin-dir` session on a subscription in tmux, one short prompt: the
row in `loopscope_inline-<hash>.json` read `context {tokens 58678, window 1000000, compactAt 367000}` and `limits`
`five_hour 32%` and `seven_day 37%`, each with its `resetsAt`.
