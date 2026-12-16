export type Phase = 'waiting' | 'thinking' | 'writing' | 'calling'

/** A model request still streaming. */
export type LiveStep = {
  key: string
  index: number
  agentId?: string
  model: string
  effort?: string
  startedAt: number
  /** The main turn running when the request began. */
  turn: number
  /** The request's number in its agent, across the session, from 1. */
  reqNo: number
  /** When the first streamed piece of content arrived: the end of time-to-first-token. */
  firstTokenAt?: number
  phase: Phase
  tool?: string
  thinkingChars: number
  textChars: number
  inputChars: number
  /** When the current phase began. */
  phaseSince: number
  /** Time spent so far thinking, and writing text or tool calls. */
  thinkMs: number
  writeMs: number
}

/** A model request that finished, with what the API reported. */
export type StepRow = {
  key: string
  index: number
  agentId?: string
  model: string
  effort?: string
  startedAt: number
  /** The main turn running when the request began. */
  turn: number
  /** The request's number in its agent, across the session, from 1. */
  reqNo: number
  durationMs: number
  /** Time to the first streamed piece; absent when nothing streamed. */
  ttftMs?: number
  /** Time spent thinking, and writing text or tool calls: what is left of durationMs is the wait. */
  thinkMs?: number
  writeMs?: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** Prompt tokens the cache failed to serve, measured against the previous request of the same loop. */
  cacheMissTokens?: number
  /** Set when the miss follows a compaction of the same loop: expected, not an anomaly. */
  isAfterCompaction?: boolean
  /** The model asked for, when another one answered. */
  askedModel?: string
  /** The loop's typical time to first token, when this request's was far above it. */
  typicalTtftMs?: number
  stop: string
  /** What its loop's share of the session's estimated cost grew by while this request ran. */
  costUsd?: number
  serverTools: { name: string; durationMs?: number }[]
}

/** Why a tool call was allowed or refused, as `tool.check` and `tool.judge` decided it. */
export type Permission = {
  decision: 'allow' | 'ask' | 'deny'
  /** The rule, classic hook, or setting that decided, as written. */
  source?: string
  reason?: string
  /** What kind of setting `source` is. */
  by?: 'rule' | 'hook' | 'setting' | 'plugin'
  /** Who answers an ask: a person (dialog), or the host program. */
  approver?: 'host' | 'person'
  /** Auto mode's classifier, when it was asked. */
  judge?: { decision: 'allow' | 'ask' | 'deny'; reason?: string; plugin?: string }
}

export type ToolRow = {
  /** Its wait on a person was timed exactly by the session's waiting state: the call's own figure is not added again. */
  isWaitCounted?: boolean
  id: string
  tool: string
  summary: string
  agentId?: string
  /** The main turn running when the call was checked. */
  turn: number
  /** A hash of the tool and its whole input: equal calls share it. The arguments themselves are not kept. */
  callHash: string
  /** The allow rule a person's approval of this call could become, when one is safe to suggest. */
  suggestedRule?: string
  /** A hash of the whole path a Read, Edit or Write names: `summary` keeps only its last two parts. */
  fileHash?: string
  startedAt: number
  /** When the tool itself began to run, after every check and approval. */
  ranAt?: number
  durationMs?: number
  permission?: Permission
  /** The refusal text the model received. */
  denied?: string
  /** The first sentence of the error the model received. */
  error?: string
  /** The error's kind: its line that says what went wrong, what changes from call to call masked (hooks/failures.ts). */
  errorKind?: string
  /** Characters of the result as the model reads it. */
  resultChars?: number
  /** Prompt tokens this result added: the loop's prompt growth to its next request, split by result length. */
  addedTokens?: number
  status: 'run' | 'ok' | 'err' | 'deny'
}

/** A station's main-thread calls of the whole session: how many, how many failed, the tools' run in all. */
export type StationTotals = { calls: number; failed: number; ranMs: number }

/**
 * The tokens of every request of the session, by the kind of work they went to: `base`, `model` or a station (stationOf).
 * `carried` is what the main conversation's prompt holds of each kind now, `base` aside.
 */
export type Spend = { spent: Record<string, number>; carried: Record<string, number> }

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
  /** The loop's share of the session's estimated cost when its last request began or ended. */
  pricedUsd?: number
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
  /** The main turn that spawned it, or its parent's when a subagent did. */
  turn: number
  startedAt: number
  durationMs?: number
  /** The engine's estimate for this agent's own requests, in US dollars. */
  costUsd?: number
  /** Characters of the task it was given. */
  briefChars?: number
  /** Characters of the report its parent received. */
  reportChars?: number
  status: 'run' | 'completed' | 'failed' | 'stopped' | 'deny'
  /** Whether Claude Code draws a row for it under the prompt, as its agent list last said. */
  hasRow?: boolean
  /** The engine's own count, as drawn on that row: its latest request's input and all its output. */
  tokens?: number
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
  /** Tokens every request carries before the conversation: every used category but the messages. */
  baselineTokens?: number
  /** That baseline by where it comes from (a plugin's skills, an MCP server, a memory file), heaviest first. */
  sources?: { name: string; tokens: number }[]
  /** The token count at which auto-compaction runs; absent when it is off. */
  compactAt?: number
}

/** A compaction that was applied, with the sizes the engine reported. */
export type Compaction = {
  at: number
  trigger: string
  agentId?: string
  tokensBefore?: number
  tokensAfter?: number
}

/** What one classic (settings) hook event has cost: only runs where the hooks beneath took time, injected or blocked. */
export type HookCost = {
  /** The main turn the runs belong to. */
  turn: number
  event: string
  runs: number
  ms: number
  /** The longest single run. */
  maxMs: number
  /** Characters of `additionalContext` handed to the model. */
  injectedChars: number
  blocks: number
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

/**
 * A turn's lanes: what `main` (row 0) and each of its first agents were doing, a character a
 * sample, sample `i` at the turn's start plus `i × stepMs`. At most 120 samples a lane: past them the step doubles.
 */
export type TurnLanes = { stepMs: number; rows: { agentId?: string; samples: string }[] }

/** A main-thread turn: the live one has no duration yet. */
export type TurnRow = {
  turn: number
  /** Who stopped it, from the engine's Interrupt: a person, another session's Claude, or Claude Code itself. */
  stoppedBy?: 'user' | 'session' | 'system'
  /** What stopped it: a stop, a denied permission, a rewind, or anything else. */
  stopReason?: 'stop' | 'permission_denied' | 'rewind' | 'other'
  /** The prompt's first line. */
  title: string
  startedAt: number
  durationMs?: number
  /** The session's estimated cost when the turn began: a turn's spend runs to the next turn's start. */
  startCostUsd?: number
  /** Over every request that began in the turn, any agent's: input + cache read + cache write, and output. */
  tokensIn: number
  tokensOut: number
  /** The part of `tokensIn` read from cache. */
  cacheReadTokens: number
  /** Where the main thread's time went: its requests, its tools running, waiting on your answer, hooks. */
  modelMs: number
  /** The parts of modelMs spent thinking, and writing text or tool calls. */
  thinkMs: number
  writeMs: number
  toolsMs: number
  youMs: number
  hooksMs: number
  /** How many requests, calls and agents began in the turn, kept rows or not. */
  requests: number
  calls: number
  agents: number
  end?: 'answer' | 'aborted' | 'refusal' | 'error'
  /** The kind of API failure that ended it (`overloaded`, `rate_limit`). */
  error?: string
  /** What `main` and its first agents were doing, sample by sample: kept for the latest turns. */
  lanes?: TurnLanes
}

/** A file git lists as changed since the conversation began, as the last read found it. */
export type FileRow = {
  /** From the working copy's root, its parts joined by `/`. */
  path: string
  /** Where a renamed file was; absent for any other. */
  renamedFrom?: string
  /** Modified, added (untracked too), deleted, renamed, in conflict. */
  letter: 'M' | 'A' | 'D' | 'R' | 'U'
  /** Lines against HEAD; both 0 for an untracked or a binary file, whose lines git does not count. */
  added: number
  removed: number
  /** When a read last found its letter or figures moved. */
  changedAt: number
  /** False once git no longer lists it (committed, or put back): the figures are the last it had. */
  isInDiff: boolean
}

/** A repository's branch, as `git status --branch` says it. */
export type Branch = {
  /** Through `printable`; `(detached)` as git says it. */
  name: string
  /** Commits ahead of its upstream and behind it; both absent with no upstream. */
  ahead?: number
  behind?: number
}

/** A repository the session worked in, and the files changed there since the conversation began. */
export type RepositoryFiles = {
  /** The working copy's own folder: a linked worktree is a repository of its own here. */
  root: string
  /** The one the session started in. */
  isStart: boolean
  /** The latest change first. */
  rows: FileRow[]
  /** Why git's list was not read last; absent when it was. */
  unknown?: string
  /** As the last read found it. */
  branch?: Branch
}

/** How the session is paid for, read from its limit windows: see `billingOf`. */
export type Billing = 'plan' | 'gateway' | 'api' | 'unknown'

export type Activity = {
  /** The last main turn begun; 0 before any. */
  turn: number
  billing: Billing
  /** The notifications sent, by key: each is sent once. The last 50 are kept. */
  notified: string[]
  /** Since when the session has waited on a person's answer to a permission prompt; absent while it does not. */
  /** A permission prompt is open: since when, and whether a main-thread call was among those asked when it opened. */
  waiting?: { since: number; hasMainAsk?: boolean }
  /** The session waits on the person, for anything (a permission, a question, a dialog), as `session.state` says. */
  personWait?: { waitingFor: string; since: number }
  /** What `session.state` last said: `busy` while a turn or a background agent runs. */
  engineStatus?: 'busy' | 'waiting' | 'idle'
  /** Requests begun so far by each agent (`main` for the main thread). */
  reqCounts: Record<string, number>
  live: LiveStep[]
  steps: StepRow[]
  tools: ToolRow[]
  /** The main thread's calls of the whole session by station (stationOf), past the rows kept in `tools`. */
  stations: Record<string, StationTotals>
  spend: Spend
  /** How the session's calls ended, past the rows kept in `tools`: ran fine, ran and errored, never ran. */
  outcomes: { ok: number; err: number; deny: number }
  agents: AgentRow[]
  main: Totals
  loops: LoopTotals[]
  cache?: CacheState
  context?: ContextState
  rateLimits: RateLimitState[]
  friction: Friction
  compactions: Compaction[]
  /** The main conversation's context in tokens each time it moved, oldest first. */
  contextFills: number[]
  hooks: HookCost[]
  /** Each repository the session worked in, in the order it was met, one with nothing changed included. */
  files: RepositoryFiles[]
  /** The turns, oldest first, the live one last. */
  turns: TurnRow[]
  /** The session's estimated cost so far, in US dollars. */
  sessionCostUsd?: number
}

/** The file last pressed in Files, whose changes the diff pane shows; their text is never in the state. */
export type OpenedDiff = {
  root: string
  path: string
  /** When git was asked; absent while it has not answered. */
  readAt?: number
  /** Why there are no changes to draw. */
  unknown?: string
}

/** One running session's row in the plugin's store, shared by every session on this machine. */
export type PeerRow = {
  sessionId: string
  /** The name the person gave it (`/rename`, `--name`); absent for one Claude Code named itself, or a row written before 0.8. */
  name?: string
  /** The last part of the folder the session runs in. */
  project: string
  /** The running or last turn's title. */
  title: string
  /** What its own state line says, and in which color. */
  state: string
  color: string
  /** What it waits on, in the engine's words, while it waits on the person. */
  waitingFor?: string
  /**
   * The context's fill and where it compacts. Not drawn in the pane (0.7 shows state only): it is here for a reader
   * with no pane, an agent that coordinates sessions and reads the store's file. Absent before the first response.
   */
  context?: { tokens: number; window: number; compactAt?: number }
  /**
   * The account's limit windows as this session last heard them, which is at its last response: an idle session's
   * figures date from `since`, so the freshest are those of the row that is not idle. Absent while none is known.
   */
  limits?: RateLimitState[]
  /** When its state last changed. */
  since: number
  /** Its last write: a row not written for PEER_STALE_MS belongs to a session that is gone. */
  beatAt: number
}

declare module 'claude-code' {
  interface PluginState {
    'loopscope': {
      activity: Shaped<Activity>
      tick: number
      /** The pane box shown with its details, by its key; empty for none. */
      expanded: string
      /** Why the conversation did not move to the tool call last pressed, in the engine's words; empty when it moved. */
      chatRefusal: string
      /** The other interactive sessions of this machine that are active, the most pressing first. */
      peers: PeerRow[]
      /** What the diff pane shows; null before the first press. */
      openedDiff: OpenedDiff | null
    }
  }
}
