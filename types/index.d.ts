export type Phase = 'waiting' | 'thinking' | 'writing' | 'calling'

/** A model request still streaming. */
export type LiveStep = {
  key: string
  index: number
  agentId?: string
  model: string
  effort?: string
  startedAt: number
  /** When the first streamed piece of content arrived: the end of time-to-first-token. */
  firstTokenAt?: number
  phase: Phase
  tool?: string
  thinkingChars: number
  textChars: number
  inputChars: number
}

/** A model request that finished, with what the API reported. */
export type StepRow = {
  key: string
  index: number
  agentId?: string
  model: string
  effort?: string
  startedAt: number
  durationMs: number
  /** Time to the first streamed piece; absent when nothing streamed. */
  ttftMs?: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** Prompt tokens the cache failed to serve, measured against the previous request of the same loop. */
  cacheMissTokens?: number
  stop: string
  serverTools: { name: string; durationMs?: number }[]
}

/** Why a tool call was allowed or refused, as `tool.check` and `tool.judge` decided it. */
export type Permission = {
  decision: 'allow' | 'ask' | 'deny'
  /** The rule, classic hook, or setting that decided, as written. */
  source?: string
  reason?: string
  /** Who answers an ask: a person (dialog), or the host program. */
  approver?: 'host' | 'person'
  /** Auto mode's classifier, when it was asked. */
  judge?: { decision: 'allow' | 'ask' | 'deny'; reason?: string; plugin?: string }
}

export type ToolRow = {
  id: string
  tool: string
  summary: string
  agentId?: string
  /** A hash of the tool and its whole input: equal calls share it. The arguments themselves are not kept. */
  callHash: string
  /** The allow rule a person's approval of this call could become, when one is safe to suggest. */
  suggestedRule?: string
  startedAt: number
  /** When the tool itself began to run, after every check and approval. */
  ranAt?: number
  durationMs?: number
  permission?: Permission
  /** The refusal text the model received. */
  denied?: string
  /** The first sentence of the error the model received. */
  error?: string
  /** Characters of the result as the model reads it. */
  resultChars?: number
  /** Prompt tokens this result added: the loop's prompt growth to its next request, split by result length. */
  addedTokens?: number
  status: 'run' | 'ok' | 'err' | 'deny'
}

/** What one agent loop (the main thread, a subagent, an engine fork) has spent. */
export type Totals = {
  requests: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  tools: number
  /** Calls the tool ran and that came back as errors; refusals are not counted. */
  toolErrors: number
  lastStop?: string
  /** The last request's whole prompt (input + cache read + cache write): what the next one should read from cache. */
  lastPromptTokens: number
  /** The last request's output, which the next prompt carries. */
  lastOutputTokens: number
}

export type LoopTotals = Totals & { agentId: string }

export type AgentRow = {
  toolUseId: string
  agentId?: string
  parentAgentId?: string
  type: string
  description: string
  model?: string
  isBackground: boolean
  startedAt: number
  durationMs?: number
  /** The engine's estimate for this agent's own requests, in US dollars. */
  costUsd?: number
  status: 'run' | 'completed' | 'failed' | 'stopped' | 'deny'
}

/** The main conversation's prompt cache, as `session.measure` last reported it. */
export type CacheState = {
  isWarm: boolean
  expiresAt?: number
  ttl: '5m' | '1h'
  lastMissCauses?: string[]
  recacheTokens?: number
}

/** The main conversation's context window, and what fills it by the engine's local estimate. */
export type ContextState = {
  tokens?: number
  window: number
  percent?: number
  categories?: { id?: string; name: string; tokens: number }[]
}

export type RateLimitState = {
  kind: string
  percentUsed: number
  /** In `$.clock.now()`'s milliseconds. */
  resetsAt?: number
}

/** What permission prompts cost the session. */
export type Friction = {
  /** Time calls spent waiting for a person's approval. */
  waitedOnPersonMs: number
  /** Time tools spent running once allowed. */
  ranMs: number
  /** A person's approvals, by the allow rule each could become. */
  approvals: Record<string, number>
}

export type Activity = {
  turn: number
  turnStartedAt?: number
  turnEndedAt?: number
  live: LiveStep[]
  steps: StepRow[]
  tools: ToolRow[]
  agents: AgentRow[]
  main: Totals
  loops: LoopTotals[]
  cache?: CacheState
  context?: ContextState
  rateLimits: RateLimitState[]
  friction: Friction
  /** The session's estimated cost so far, in US dollars. */
  sessionCostUsd?: number
}

declare module 'claude-code' {
  interface PluginState {
    'loopscope': {
      activity: Shaped<Activity>
      tick: number
      /** The pane box shown with its details, by its key; empty for none. */
      expanded: string
    }
  }
}
