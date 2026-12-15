# loopscope: lighter boxes, a context curve, a file's diff, this session in Sessions

Status: owner's decisions of 2026-12-14, taken in conversation. Released in 0.9.0; the blank line under the curve (2026-12-15) in 0.9.1.

## Decisions (owner, 2026-12-14)

1. **Files is the last box.**
2. **A press on a file opens its diff.** The owner asked for "Anthropic's beta diff hook, to try it". Nothing of
   Anthropic's opens one file: `/diff` ignores what is typed after it (its `command.run` hook reads only the
   presentation), opens or closes the whole tree's pane, and reads the repository the session started in;
   `tool_response.bashEditDiff`, the one called beta, is data on a Bash result and covers the session's folder alone.
   Chosen instead: loopscope's own `git diff` on that file, drawn with the engine's `Code` element (`format: 'diff'`),
   the one `/diff` draws its hunks with. It works in every repository Files lists.
3. **Sessions lists this session too.**
4. **`ok` reads `success`** in Permissions.
5. **Context draws a curve** of the fill, request by request. Offered beside it: a bar by source, as `/usage` draws its
   windows, and a grid, as `/context` does. The compactions stay listed beneath as they were; a press on the curve opens
   the sources, as the string the row had. One blank line stands between the curve and those rows (2026-12-15), in
   a roomy pane only: at 22 rows the line would push the pane down to title rules. The owner first asked for the rows
   to show only once the curve is pressed, then for this instead.
6. **A box that says something on its bottom line has no line after it** (`╰─ you answered in 15m26s`). The owner first
   asked for every other bottom line but the last box's to go too, then had them put back (2026-12-15).

## Design

**Boxes.** The gauge on Context's bottom line goes: the title has its figure and the curve its shape. The forecast
(`compacts in ~6 req`) stays there, as text.

**Curve.** `Activity.contextFills`: the tokens of each `session.measure` that says the context moved, the latest 400.
It is the figure the box's title shows, so the two cannot disagree. The scale is the window's. With more fills than
columns each column keeps the highest of its own, so a compaction's peak is never drawn lower than it was. Four rows in
a roomy pane, two in a framed one, none under title rules, where the `fixed` row stays. Each row has the color of the
fill it stands for.

**This session** is drawn from its live state, not from the row it last wrote, which can be 5 s old: the state line
above would say otherwise. `(this)` beside its name. With no other session active there is no box, as before.

**Diff.** The press opens the pane at once (`focus`, `closeOnEscape`) and git fills it. An untracked file is held
against an empty one (`git diff --no-index`). A renamed one is asked for with its old path, so it reads as a rename:
`FileRow.renamedFrom`. Where there is nothing to draw the pane says why: no change now, no text, too long. The text stays in the mod's memory, never in `$.state`, which
outlives the process: the diff may be of a file of secrets.

## As built (2026-12-14)

- `contextCurve`, `packed`, `titleLine`, `closingLine`, `ownRow`, `diffOfFile`, `showDiff` in `hooks/register.tsx`,
  `hunksOf` in `hooks/files.ts`.
- `/diff`'s source was read in Anthropic's own repository (`mods/diff/hooks/register.ts`, `togglePane`).

Checked live (Claude Code 2.1.347, tmux, a 36-column pane): the order of the boxes; a press on a changed, an untracked,
a deleted and a renamed file, each with its hunks, and Esc back to loopscope; a press on a committed file, which says so; the
curve pressed; two sessions, each seeing both, its own with `(this)`. Two faults seen only there and fixed: the diff
pane's second line wrapped, and a long source's figure was cut instead of its name.

The diff commands were also run on a real repository: CRLF lines, a binary file, an empty one, names holding `*` or
starting with `-`, `diff.noprefix`, `color.diff=always` and `diff.suppressBlankEmpty`.

Not checked live: the curve over many requests, a terminal too narrow to dock the diff.
