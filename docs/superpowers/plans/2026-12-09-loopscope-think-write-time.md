# Thinking, tool and output time: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Time each main-thread request's thinking and writing, show it in each turn, and total think, tool and
write time for the session in a footer box `tt … · ttu … · ot …`.

**Architecture:** The `turn.step` hook already follows the stream's phases (`observe`). It reads the clock at each
phase change and keeps `thinkMs` and `writeMs` on the live step, then on the finished `StepRow`. `recordStep` adds
them to the turn (`TurnRow`) and to the main thread's `Totals`. Tool end adds the running time to `Totals.toolsMs`
too. `footerBoxes` and the turn's split row read them.

**Tech Stack:** TypeScript, Claude Code function hooks (`hooks/register.tsx`), the `claude-code/testing` kit.

**Spec:** `docs/superpowers/specs/2026-12-09-loopscope-think-write-time-design.md`

## Global Constraints

- Main thread only: a subagent's requests (`agentId !== undefined`) add nothing to the turn's or the footer's times.
- Totals since the session began; `/clear` starts them over (it already resets `activity` to `EMPTY`).
- tt + ttu + ot leave out the wait for the first token, your answers and hooks.
- Footer box text exactly `tt <secs> · ttu <secs> · ot <secs>`, with `secs()` from `hooks/register.tsx:687`, labels
  dim; placed after the cache box and before the stuck box.
- The mod only watches: chunks pass untouched, nothing new hooks `tool.call`, `tool.run` or `classic.PreToolUse`.
- No commit, push or release without the owner's word.
- Run tests with `claude plugin test`; type-check with `claude plugin validate .`.

## Review Focus

- **A 60-column docked pane:** `model 3.0s (think 1.0s · write 2.0s) · tools … · you … · hooks …` is over 60 cells
  and rows are cut at the edge (`hooks/register.tsx:796`), losing `hooks`. The parts go on a row of their own under
  the split, `model: think 1.0s · write 2.0s`, and the test reads it at `WIDTH` (60). The owner sees this change at
  plan review.
- **Thinking not streamed** (a model or a setting that sends none): think stays 0 and the time before the first
  text is the wait. The Task 1 test has a request with text only.
- **A tool call in the stream** (`calling`) counts as write, not as a new wait.
- **A subagent's request** during a main turn adds nothing (Task 2 test).
- **State from 0.4.x** has no `thinkMs`: the shape tag moves to `activity-10` so the old value is declined, not read
  as `NaN`.

---

### Task 1: Time a request's thinking and writing, and show it in its turn

**Files:**
- Modify: `types/index.d.ts` (`LiveStep` :4, `StepRow` :25, `TurnRow` :211)
- Modify: `hooks/register.tsx` (`activity` shape :68, `recordStep` :350, `turn.start` :1679, `turn.step` :1744-1810,
  the turn's split row :1485)
- Test: `tests/loopscope.test.tsx` (fixtures :541, :547, :560, :1049)

**Interfaces:**
- Produces: `LiveStep.phaseSince: number`, `LiveStep.thinkMs: number`, `LiveStep.writeMs: number`;
  `StepRow.thinkMs?: number`, `StepRow.writeMs?: number`; `TurnRow.thinkMs: number`, `TurnRow.writeMs: number`.

- [ ] **Step 1: Write the failing test** `test('a turn splits its model time into think and write')`. A stub
  `turn.step` on a mock clock: `advance(1000)`, yield `thinking`, `advance(2000)`, yield `tool` (name `Read`),
  `advance(1000)`, yield `text`, `advance(2000)`, return with usage. Then a second request in the same turn that
  yields `text` only after `advance(500)` and returns after `advance(1500)`. Mount `pane()`, press `turn:1`:
  - `expect(await lineWith(ui, /model .* · tools/)).toMatch(/model 8\.0s · tools /)`
  - `expect(await lineWith(ui, /model: think/)).toMatch(/model: think 2\.0s · write 4\.5s/)`
- [ ] **Step 2: Run** `claude plugin test`. Expected: the new test FAILS (no `model:` row).
- [ ] **Step 3: Implement.**
  - Types as in Interfaces; `TurnRow` doc: think and write are parts of `modelMs`.
  - Shape tag `activity-10`; the comment above it stays.
  - `turn.start` starts a turn with `thinkMs: 0, writeMs: 0`.
  - `turn.step`: the live step starts `thinkMs: 0, writeMs: 0`, and `phaseSince` = `startedAt`. Before each
    `yield`, when the chunk enters a phase (`thinking` → `thinking`, `text` → `writing`, `tool` → `calling`) other
    than `live.phase`, read `$.clock.now()` once and close the phase: the time since `phaseSince` goes to `thinkMs`
    for `thinking`, to `writeMs` for `writing` or `calling`, to nothing for `waiting`; then `phaseSince` = now. At
    `endedAt`, close the last phase the same way and put `thinkMs`, `writeMs` on the `StepRow`. One helper
    `closePhase(live: LiveStep, at: number): void` does the closing.
  - `recordStep`: main-thread rows add `row.thinkMs ?? 0` and `row.writeMs ?? 0` to the turn, beside `modelMs`.
  - The split row keeps its text; a row after it, `${GROUP}model: think ${secs(t.thinkMs)} · write ${secs(t.writeMs)}`,
    dim, only when `t.thinkMs + t.writeMs > 0`.
  - Fixtures: `activity-10` in `seed`; `thinkMs: 0, writeMs: 0` on the stored turn rows (:560, :1049).
- [ ] **Step 4: Run** `claude plugin test`. Expected: all pass.

### Task 2: Session totals in the footer

**Files:**
- Modify: `types/index.d.ts` (`Totals` :103)
- Modify: `hooks/register.tsx` (`NO_TOTALS` :58, `recordStep` :350, tool end :458-465, `footerBoxes` :1593)
- Test: `tests/loopscope.test.tsx` (fixture :541)

**Interfaces:**
- Consumes: `StepRow.thinkMs`, `StepRow.writeMs` from Task 1.
- Produces: `Totals.thinkMs: number`, `Totals.writeMs: number`, `Totals.toolsMs: number`; `a.main` holds the
  session's main-thread totals.

- [ ] **Step 1: Write the failing test**
  `test('the footer totals the main thread\'s think, tool and write time, without its agents')`, footer on. Two
  turns; each has one main request timed as in Task 1's first (think 2.0s, write 3.0s with the tool chunk counted)
  and one main `Bash` call whose `tool.call` stub runs `clock.advance(4000)`. In the first turn a request with
  `agentId: 'agent-aaaa'` thinks and writes too. Mount the `StatusLine` as the footer tests do:
  - `expect(texts).toContain('tt 4.0s · ttu 8.0s · ot 6.0s')`
  - the box comes after `cache …` when a warm cache is measured, as in `on a plan the footer reads model, ctx, 5h, 7d, both resets, cache, then a stuck loop`
- [ ] **Step 2: Run** `claude plugin test`. Expected: the new test FAILS.
- [ ] **Step 3: Implement.**
  - `Totals` and `NO_TOTALS` gain the three fields at 0.
  - `recordStep`: `withLoop(…, row.agentId, …)` adds the row's think and write, with usage or not, so the footer
    and the turns count the same requests. Agents' loops get them too; nothing shows them.
  - Tool end: the main thread's running time (`durationMs - waitedMs`, at least 0) goes to `a.main.toolsMs` as it
    goes to the turn's `toolsMs`.
  - `footerBoxes`: `[dim('tt '), seg(secs(m.thinkMs)), dim(' · ttu '), seg(secs(m.toolsMs)), dim(' · ot '),
    seg(secs(m.writeMs))]` with `m = a.main`, only when their sum is over 0; after the cache box, before `stuck`.
    The doc comment above the function names it.
  - Fixture :541: the stored `main` gains the three fields at 0.
- [ ] **Step 4: Run** `claude plugin test` and `claude plugin validate .`. Expected: all pass, validation passes.

### Task 3: README, glossary and spec

**Files:**
- Modify: `README.md` (pane sample :34, footer samples :55-56, Turns and Footer rows :70-73, glossary :112-120)
- Modify: `docs/superpowers/specs/2026-12-09-loopscope-think-write-time-design.md` (an "As built" section)

- [ ] **Step 1:** Run `claude plugin test` and copy the pane sample between `README-SAMPLE` and `README-END` over the
  README's (the split row and its `model:` row). Render the two footer sample lines with a throwaway test as for
  0.4.2 (stuck Bash ×3, opus-5-5, ctx 62% 124k, cache 37m, windows 34%/61%), now with think, tool and write time;
  delete the throwaway test.
- [ ] **Step 2:** Turns row: "An open turn splits its time into model (and model into think and write), tools, you
  and hooks". Footer row: the box after the cache. Glossary: `tt · ttu · ot`: the main thread's time since the
  session began: thinking, tools running, output written (text and tool calls); without the wait for the first
  token, your answers and hooks.
- [ ] **Step 3:** "As built" in the spec: the `model:` row and anything else that differs.
- [ ] **Step 4: Run** `claude plugin test` and `claude plugin validate .`. Expected: all pass.
