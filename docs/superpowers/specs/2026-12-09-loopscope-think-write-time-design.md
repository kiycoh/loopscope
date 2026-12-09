# loopscope: thinking, tool and output time (short design)

Approved by the owner on 2026-12-09 ("a, vai").

## Intent

The owner wants to see where the main thread's time goes over the whole session: thinking, tools, output. Each
turn already splits its time into model, tools, you and hooks, but `model` is one figure: the wait for the first
token, the thinking and the writing together. Claude Code's own agent row (the "drawer") stays as it is.

## Decided

- **Footer:** one box after the cache and before a stuck loop: `tt 4m12s · ttu 6m40s · ot 1m3s`. tt is thinking,
  ttu is tools running (`tools` of the turns: without the wait for your answer), ot is output (text and tool calls
  written). Only in the footer: with it off, the totals show nowhere.
- **Turns (option a):** a turn's split line gives `model` its parts: `model 1m20s (think 40s · write 30s) · tools …`,
  so the footer's totals are the sum of what the turns show.
- **Main thread only.** A subagent's time is already inside the main thread's Agent call: adding it would count it
  twice.
- **Totals since the session began,** started over by `/clear` like the turns.
- **Left out of the totals:** the wait for the first token, your answers and hooks. tt + ttu + ot is not the clock.

## Approaches

- **a (picked):** the footer's totals and the turn's `think · write`, one measure for both.
- **b:** the totals in the footer only, the turn keeping `model` whole. Dropped: the footer would show a split no turn
  shows.

## How it is measured (builder's call)

- From the request stream's phase changes, the ones Now already follows: time in `thinking` is think; time in
  `writing` or `calling` is write; time before any content is the wait. Each change reads the clock once; the last
  phase runs to the stream's end.
- Turns keep `thinkMs` and `writeMs` beside `modelMs`; the session's totals live on the main thread's `Totals`
  (`thinkMs`, `writeMs`, `toolsMs`), since only 30 turns are kept. The state's shape moves to `activity-10`.

## Not verified

- Whether Claude Code streams thinking as it comes for every model: when it does not, the time falls into the wait
  and tt reads 0.
- A server tool that runs inside a request (web search) counts in the phase it falls in.
