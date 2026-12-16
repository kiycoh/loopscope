import type { Spend } from '../types'

type Tokens = Record<string, number>
const sumOf = (tokens: Tokens) => Object.values(tokens).reduce((n, part) => n + part, 0)
const plus = (tokens: Tokens, kind: string, n: number): Tokens => (n === 0 ? tokens : { ...tokens, [kind]: (tokens[kind] ?? 0) + n })

/**
 * A request of the main conversation counted: each kind of work pays for what it left in the prompt, again at every
 * request that carries it, and `model` for what it wrote too. The rest of the prompt is `base`: the system prompt, the
 * tools, the memory files, the person's messages. The kinds add up to the tokens of every request.
 * `grown` is what came back since the last request, by kind; `last` is that request, absent for the first one.
 */
export function spendRequest(spend: Spend, prompt: number, output: number, last: { prompt: number; output: number } | undefined, grown: Tokens): Spend {
  let carried = last === undefined ? {} : plus(spend.carried, 'model', last.output)
  const growth = last === undefined ? 0 : prompt - last.prompt - last.output
  const before = sumOf(carried)
  // A prompt that shrank lost some of what it carried: which, nothing says, so each kind gives up its share.
  const kept = Math.min(prompt, before + Math.min(0, growth))
  if (kept < before) carried = Object.fromEntries(Object.entries(carried).map(([kind, n]) => [kind, Math.floor((n * Math.max(0, kept)) / before)]))
  for (const [kind, n] of Object.entries(grown)) carried = plus(carried, kind, n)
  let spent = plus(spend.spent, 'base', Math.max(0, prompt - sumOf(carried)))
  for (const [kind, n] of Object.entries(carried)) spent = plus(spent, kind, n)
  return { spent: plus(spent, 'model', output), carried }
}

/** A subagent's request: all of it is the agents'. */
export const spendAgentRequest = (spend: Spend, tokens: number): Spend => ({ ...spend, spent: plus(spend.spent, 'agents', tokens) })
