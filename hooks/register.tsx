import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextBreakdown, TurnStepChunk } from 'claude-code'

import type {
  Activity, AgentRow, CacheState, Compaction, ContextState, Friction, LiveStep, LoopTotals, Permission, Phase, StepRow,
  ToolRow, Totals, TurnRow,
} from '../types'

const PANE = 'loopscope'
const MAX_LIVE = 6
const MAX_STEPS = 40
const MAX_TOOLS = 120
const MAX_AGENTS = 30
const MAX_LOOPS = 40
// Chunks between state writes while a response streams: ~1-2 s of tokens.
const FLUSH_EVERY_CHUNKS = 40
// A follow-up request that reads less than this share of the previous prompt from cache paid to write it again.
const CACHE_MISS_SHARE = 0.5
// Timer ticks (1 s each) between agent cost/status refreshes while busy, and between redraws of the
// cache countdown while idle.
const AGENT_REFRESH_TICKS = 5
const IDLE_REDRAW_TICKS = 15
// A loop that makes the same call, or meets the same error, this many times in a row looks stuck.
const STALL_REPEATS = 3
// Tool results that added fewer prompt tokens than this get no row under Context.
const HOG_MIN_TOKENS = 2000
// A person's approvals of one rule before it is suggested as an allow rule.
const RULE_MIN_APPROVALS = 3
// Pane heights below which the layout tightens: fewer rows per frame, then one title rule per frame.
const ROOMY_ROWS = 30
const FRAMED_ROWS = 20
const SPARK_POINTS = 10
const NO_RESPONSE = 'no response'
const MAX_COMPACTIONS = 5
const MAX_TURNS = 30
// A call's arguments in short are kept to this length: every write of the state carries every row.
const MAX_SUMMARY_CHARS = 1000
// An open tool row shows its whole input over this many lines at most.
const INPUT_LINES = 8
const MAX_SOURCES = 12
// A classic hook event fires with no hook configured too: it counts as a run only when the chain beneath took
// this long, injected text or blocked.
const HOOK_MIN_MS = 5
// A time to first token this many times the loop's typical one, and at least this long, is a slow start.
const SLOW_START_FACTOR = 3
const SLOW_START_MIN_MS = 5000
const SLOW_START_SAMPLES = 3
// The same read this many times with no edit between, or this many edits of one file, in one turn.
const REREAD_REPEATS = 3
const EDIT_REPEATS = 5
// The forecast of the next compaction is shown from this many requests away.
const COMPACT_FORECAST_REQUESTS = 50
const TTL_MS = { '5m': 300_000, '1h': 3_600_000 } as const

const NO_TOTALS: Totals = {
  requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tools: 0, toolErrors: 0,
  lastPromptTokens: 0, lastOutputTokens: 0,
}
const NO_FRICTION: Friction = { waitedOnPersonMs: 0, ranMs: 0, approvals: {} }
const EMPTY: Activity = {
  turn: 0, live: [], steps: [], tools: [], agents: [], main: NO_TOTALS, loops: [], rateLimits: [], friction: NO_FRICTION,
  compactions: [], hooks: [], turns: [],
}
// Change the tag when Activity's fields change: an old stored value is declined.
const activity = atom({ plugin: 'loopscope', key: 'activity' } as const, EMPTY, { shape: 'activity-6' })
const tick = atom({ plugin: 'loopscope', key: 'tick' } as const, 0)
const expanded = atom({ plugin: 'loopscope', key: 'expanded' } as const, '')
const chatRefusal = atom({ plugin: 'loopscope', key: 'chatRefusal' } as const, '')

// What is running now, for the 1 s timer: only redraw while something moves.
// A running subagent keeps it going through its own steps and tools.
const liveSteps = new Set<string>()
const runningTools = new Set<string>()
const isBusy = () => liveSteps.size + runningTools.size > 0
// The main conversation's cache expiry, so the idle timer knows whether a countdown is on screen.
let cacheExpiresAt: number | undefined

// Bookkeeping never breaks the session: its failures are dropped.
const quiet = (work: Promise<unknown>) => work.catch(() => undefined)

// ── what a call is ──────────────────────────────────────────────────────────

const SUMMARY_KEYS = [
  'command', 'file_path', 'notebook_path', 'path', 'pattern', 'url', 'query', 'skill', 'description', 'prompt',
] as const

export function summarize(args: Record<string, unknown>): string {
  for (const key of SUMMARY_KEYS) {
    const value = args[key]
    if (typeof value === 'string' && value !== '') {
      return key.endsWith('path') ? value.split('/').slice(-2).join('/') : value.replace(/\s+/g, ' ')
    }
  }
  return ''
}

function hashText(text: string): string {
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0
  return (hash >>> 0).toString(36)
}

/**
 * A short hash of the tool and its input, so a repeated call can be told: the call's own id, its loop and Bash's
 * wording of what it does are left out. A command that sleeps is polling on purpose: its id stays in, so it never repeats.
 */
export function hashCall(input: Record<string, unknown>): string {
  const isPolling = typeof input.command === 'string' && /\bsleep\b/.test(input.command)
  const ignored = new Set(isPolling ? ['agentId', 'description'] : ['tool_use_id', 'agentId', 'description'])
  return hashText(JSON.stringify(input, (key, value) => (ignored.has(key) ? undefined : value)))
}

const NEVER_SUGGESTED = new Set(['rm', 'sudo', 'dd', 'mkfs', 'shred', 'chmod', 'chown'])
const SUBCOMMAND = /^[a-z][a-z0-9_-]*$/

/**
 * The allow rule a person's approval of this call could become, or nothing when no rule is safe to suggest:
 * a Bash command is one simple command (no chaining, pipes, redirects or substitution), and a wildcard always
 * follows at least one subcommand, so never `Bash(npm:*)`.
 */
export function suggestRule(input: Record<string, unknown>): string | undefined {
  const tool = String(input.tool)
  if (tool === 'Bash') {
    const command = typeof input.command === 'string' ? input.command.trim() : ''
    if (command === '' || /[|&;<>`\n]|\$\(/.test(command)) return undefined
    const words = command.split(/\s+/)
    if (NEVER_SUGGESTED.has(words[0]!)) return undefined
    const subcommands: string[] = []
    for (const word of words.slice(1, 3)) {
      if (!SUBCOMMAND.test(word)) break
      subcommands.push(word)
    }
    if (subcommands.length > 0) return `Bash(${[words[0], ...subcommands].join(' ')}:*)`
    return words.length === 1 ? `Bash(${command})` : undefined
  }
  if (tool === 'WebFetch' && typeof input.url === 'string') {
    const host = /^https?:\/\/([^/:?#]+)/i.exec(input.url)?.[1]
    return host ? `WebFetch(domain:${host})` : undefined
  }
  return tool.startsWith('mcp__') ? tool : undefined
}

export type Stall = {
  agentId?: string
  tool: string
  summary: string
  count: number
  /** Set when the repeats share an error rather than an input. */
  error?: string
}

const trailing = (rows: readonly ToolRow[], isSame: (t: ToolRow) => boolean) => {
  let count = 0
  for (let i = rows.length - 1; i >= 0 && isSame(rows[i]!); i -= 1) count += 1
  return count
}

/** Loops whose last finished calls repeat one input, or one error, STALL_REPEATS times or more. */
export function findStalls(tools: readonly ToolRow[]): Stall[] {
  const byLoop = new Map<string | undefined, ToolRow[]>()
  for (const t of tools) if (t.status !== 'run') byLoop.set(t.agentId, [...(byLoop.get(t.agentId) ?? []), t])
  const stalls: Stall[] = []
  for (const [agentId, calls] of byLoop) {
    const last = calls[calls.length - 1]!
    const sameCall = trailing(calls, t => t.callHash === last.callHash)
    const sameError = last.status === 'err' && last.error !== undefined
      ? trailing(calls, t => t.status === 'err' && t.error === last.error)
      : 0
    const count = Math.max(sameCall, sameError)
    if (count < STALL_REPEATS) continue
    stalls.push({ agentId, tool: last.tool, summary: last.summary, count, error: sameError >= sameCall ? last.error : undefined })
  }
  return stalls
}

export type Churn = { agentId?: string; kind: 're-read' | 'edited'; summary: string; count: number }

const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit'])

/**
 * Work a loop did over again since `since`: one read (same file, same range) repeated with no edit of that file
 * between, or one file edited again and again.
 */
export function findChurn(tools: readonly ToolRow[], since = 0): Churn[] {
  const reads = new Map<string, Churn & { fileHash: string }>()
  const edits = new Map<string, Churn>()
  for (const t of tools) {
    if (t.fileHash === undefined || t.startedAt < since) continue
    const loop = t.agentId ?? ''
    if (EDIT_TOOLS.has(t.tool)) {
      const key = `${loop}:${t.fileHash}`
      edits.set(key, { agentId: t.agentId, kind: 'edited', summary: t.summary, count: (edits.get(key)?.count ?? 0) + 1 })
      // The file changed: whoever reads it next reads something new.
      for (const [readKey, read] of reads) if (read.fileHash === t.fileHash) reads.delete(readKey)
    } else if (t.tool === 'Read') {
      const key = `${loop}:${t.callHash}`
      reads.set(key, { agentId: t.agentId, kind: 're-read', summary: t.summary, count: (reads.get(key)?.count ?? 0) + 1, fileHash: t.fileHash })
    }
  }
  return [
    ...[...reads.values()].filter(c => c.count >= REREAD_REPEATS).map(({ fileHash: _, ...c }) => c),
    ...[...edits.values()].filter(c => c.count >= EDIT_REPEATS),
  ].sort((x, y) => y.count - x.count)
}

type Named = { name: string; tokens: number }
const heaviestFirst = (x: Named, y: Named) => y.tokens - x.tokens

/** What the prompt carries before the conversation, summed by where it comes from, heaviest first. */
export function contextSources(b: Partial<SessionContextBreakdown> | undefined): Named[] {
  const sums = new Map<string, number>()
  const add = (name: string, tokens: number) => {
    if (tokens > 0) sums.set(name, (sums.get(name) ?? 0) + tokens)
  }
  for (const file of b?.memoryFiles ?? []) add(`memory ${file.path.split('/').slice(-2).join('/')}`, file.tokens)
  // A tool that loads on demand costs nothing until it is loaded.
  for (const tool of b?.mcpTools ?? []) if (tool.isLoaded) add(`mcp ${tool.serverName}`, tool.tokens)
  for (const skill of b?.skills?.skillFrontmatter ?? []) add(`skills ${skill.pluginName ?? skill.source}`, skill.tokens)
  for (const agent of b?.agents ?? []) add(`agents ${agent.source}`, agent.tokens)
  for (const section of b?.systemPromptSections ?? []) add(`system ${section.name}`, section.tokens)
  for (const tool of b?.systemTools ?? []) add(`tool ${tool.name}`, tool.tokens)
  return [...sums].map(([name, tokens]) => ({ name, tokens })).sort(heaviestFirst).slice(0, MAX_SOURCES)
}

const modelFamily = (model: string) => model.replace(/\[.*\]$/, '').replace(/^claude-/, '').replace(/-\d{8}$/, '')
// Another model answered: neither id names the other (an alias, a dated id and a gateway's prefix all name it).
const isOtherModel = (answered: string, asked: string) =>
  !modelFamily(answered).includes(modelFamily(asked)) && !modelFamily(asked).includes(modelFamily(answered))

// ── recording ───────────────────────────────────────────────────────────────

const isContent = (chunk: TurnStepChunk) =>
  chunk.kind === 'thinking' || chunk.kind === 'text' || chunk.kind === 'tool' || chunk.kind === 'input'

function observe(live: LiveStep, chunk: TurnStepChunk): boolean {
  const enter = (phase: Phase) => {
    const isNew = live.phase !== phase
    live.phase = phase
    return isNew
  }
  switch (chunk.kind) {
    case 'thinking':
      live.thinkingChars += chunk.text.length
      return enter('thinking')
    case 'text':
      live.textChars += chunk.text.length
      return enter('writing')
    case 'tool':
      live.tool = chunk.name
      live.phase = 'calling'
      return true
    case 'input':
      live.inputChars += chunk.json.length
      return false
    default:
      return false
  }
}

function loopTotals(a: Activity, agentId?: string): Totals {
  if (agentId === undefined) return a.main
  return a.loops.find(l => l.agentId === agentId) ?? NO_TOTALS
}

function withLoop(a: Activity, agentId: string | undefined, change: (t: Totals) => Totals): Activity {
  if (agentId === undefined) return { ...a, main: change(a.main) }
  const found = a.loops.find(l => l.agentId === agentId)
  const changed: LoopTotals = { ...change(found ?? NO_TOTALS), agentId }
  const loops = found ? a.loops.map(l => (l === found ? changed : l)) : [...a.loops, changed].slice(-MAX_LOOPS)
  return { ...a, loops }
}

// The prompt a loop's request carries is the previous one, plus that request's output, plus what came back
// since: mostly tool results. That growth is split among those results by their length.
function attributeGrowth(a: Activity, row: StepRow, before: Totals): ToolRow[] {
  if (before.requests === 0) return a.tools
  const pending = a.tools.filter(t =>
    t.agentId === row.agentId && t.addedTokens === undefined && t.resultChars !== undefined && t.startedAt <= row.startedAt)
  if (pending.length === 0) return a.tools
  const prompt = row.input + row.cacheRead + row.cacheWrite
  // A compaction shrinks the prompt: nothing to share then.
  const growth = Math.max(0, prompt - before.lastPromptTokens - before.lastOutputTokens)
  const chars = pending.reduce((sum, t) => sum + t.resultChars!, 0)
  const added = new Map(pending.map(t => [t.id, chars > 0 ? Math.round((growth * t.resultChars!) / chars) : 0]))
  return a.tools.map(t => (added.has(t.id) ? { ...t, addedTokens: added.get(t.id) } : t))
}

// A request with usage counts toward its loop; one cut short (no usage) is listed but adds nothing.
function recordStep(a: Activity, row: StepRow, hasUsage: boolean): Activity {
  if (!hasUsage) return { ...a, steps: [...a.steps, row].slice(-MAX_STEPS) }
  const before = loopTotals(a, row.agentId)
  const isMiss = before.requests > 0 && row.cacheRead < before.lastPromptTokens * CACHE_MISS_SHARE
  const earlier = a.steps.filter(s => s.agentId === row.agentId)
  const previous = earlier[earlier.length - 1]
  const isAfterCompaction = isMiss && previous !== undefined
    && a.compactions.some(c => c.agentId === row.agentId && c.at >= previous.startedAt)
  // A cache miss starts slowly for its own reason, so it is not also a slow start.
  const starts = earlier.flatMap(s => (s.ttftMs === undefined ? [] : [s.ttftMs])).slice(-9).sort((x, y) => x - y)
  const typical = starts[Math.floor(starts.length / 2)]
  const isSlowStart = !isMiss && row.ttftMs !== undefined && typical !== undefined && starts.length >= SLOW_START_SAMPLES
    && row.ttftMs >= SLOW_START_MIN_MS && row.ttftMs > typical * SLOW_START_FACTOR
  const done: StepRow = {
    ...row,
    ...(isMiss ? { cacheMissTokens: before.lastPromptTokens - row.cacheRead, isAfterCompaction } : {}),
    ...(isSlowStart ? { typicalTtftMs: typical } : {}),
  }
  const tools = attributeGrowth(a, row, before)
  return withLoop({ ...a, tools, steps: [...a.steps, done].slice(-MAX_STEPS) }, row.agentId, t => ({
    ...t,
    requests: t.requests + 1,
    input: t.input + row.input,
    output: t.output + row.output,
    cacheRead: t.cacheRead + row.cacheRead,
    cacheWrite: t.cacheWrite + row.cacheWrite,
    lastStop: row.stop,
    lastPromptTokens: row.input + row.cacheRead + row.cacheWrite,
    lastOutputTokens: row.output,
  }))
}

const changeTool = (a: Activity, id: string, change: (t: ToolRow) => ToolRow): Activity => ({
  ...a,
  tools: a.tools.map(t => (t.id === id ? change(t) : t)),
})

// A person answered the ask: not the host, and not auto mode's classifier.
const isPersonApproval = (t: ToolRow) =>
  t.ranAt !== undefined && t.permission?.decision === 'ask' && t.permission.approver === 'person'
  && (t.permission.judge === undefined || t.permission.judge.decision === 'ask')

export function addFriction(f: Friction, t: ToolRow, durationMs: number): Friction {
  if (t.ranAt === undefined) return f
  const waitedMs = t.ranAt - t.startedAt
  const isPerson = isPersonApproval(t)
  const rule = isPerson ? t.suggestedRule : undefined
  return {
    waitedOnPersonMs: f.waitedOnPersonMs + (isPerson ? waitedMs : 0),
    ranMs: f.ranMs + Math.max(0, durationMs - waitedMs),
    approvals: rule === undefined ? f.approvals : { ...f.approvals, [rule]: (f.approvals[rule] ?? 0) + 1 },
  }
}

function toolRow(tool: string, args: unknown, id: string, agentId: string | undefined, startedAt: number): ToolRow {
  // The call's id rides along: a command that polls is told apart by it (hashCall).
  const input: Record<string, unknown> = { ...(typeof args === 'object' && args !== null ? args : {}), tool, tool_use_id: id }
  const path = input.file_path ?? input.notebook_path
  return {
    id, tool, summary: summarize(input).slice(0, MAX_SUMMARY_CHARS), agentId, startedAt, status: 'run',
    callHash: hashCall(input), suggestedRule: suggestRule(input),
    fileHash: typeof path === 'string' ? hashText(path) : undefined,
  }
}

type ToolEnd = {
  status: 'ok' | 'err' | 'deny'
  /** The engine's own figure for the tool's run, without checks, hooks or a wait for approval. */
  ranMs?: number
  resultChars?: number
  /** The error or the refusal, as the model reads it. */
  text?: string
}

/** A call's end, as a classic event or its loop's next move told it. A call that already ended stays as it was. */
function endTool(a: Activity, id: string, now: number, end: ToolEnd): Activity {
  const before = a.tools.find(t => t.id === id)
  if (before === undefined || before.status !== 'run') return a
  runningTools.delete(id) // the same on a second run of this update
  const durationMs = now - before.startedAt
  const ranAt = end.ranMs === undefined ? before.ranAt : Math.max(before.startedAt, now - end.ranMs)
  // An error on a call that never ran, after a verdict other than allow, is a refusal.
  const isRefusal = end.status === 'err' && ranAt === undefined
    && before.permission !== undefined && before.permission.decision !== 'allow'
  const status = isRefusal ? 'deny' : end.status
  const done: ToolRow = {
    ...before, status, ranAt, durationMs, resultChars: end.resultChars,
    denied: status === 'deny' ? end.text : undefined,
    error: status === 'err' ? end.text : undefined,
  }
  return withLoop(
    { ...changeTool(a, id, () => done), friction: addFriction(a.friction, done, durationMs) },
    before.agentId,
    t => ({ ...t, tools: t.tools + 1, toolErrors: t.toolErrors + (status === 'err' ? 1 : 0) }),
  )
}

// A loop asks the model again, or ends its turn, only once its calls are back: one still open then ended unheard
// (a person's no, a stop), since no event says so.
const endOpenTools = (a: Activity, agentId: string | undefined, now: number): Activity =>
  a.tools.filter(t => t.status === 'run' && t.agentId === agentId).reduce((changed, t) => {
    const wasRefused = t.ranAt === undefined && t.permission !== undefined && t.permission.decision !== 'allow'
    return endTool(changed, t.id, now, { status: wasRefused ? 'deny' : 'ok' })
  }, a)

/** What the classic events this mod hears may carry: a tool call's end, a failed turn's error. */
type ClassicEvent = {
  hook_event_name: string
  agent_id?: string
  tool_name?: string
  tool_input?: unknown
  tool_response?: unknown
  tool_use_id?: string
  duration_ms?: number
  error?: unknown
  reason?: string
}

const sizeOf = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value) ?? '').length

function toolEndOf(e: ClassicEvent): ToolEnd | undefined {
  if (e.hook_event_name === 'PostToolUse') return { status: 'ok', ranMs: e.duration_ms, resultChars: sizeOf(e.tool_response) }
  if (e.hook_event_name === 'PostToolUseFailure') {
    return { status: 'err', ranMs: e.duration_ms, resultChars: sizeOf(e.error), text: firstSentence(String(e.error)) }
  }
  if (e.hook_event_name === 'PermissionDenied') return { status: 'deny', text: e.reason }
  return undefined
}

/**
 * One classic (settings) hook event as it passes, answered exactly as the hooks beneath answered it. It ends the
 * tool call it is about, and is timed: how long those hooks took, what they handed the model, whether they blocked.
 */
async function watchHooks<R>($: EngineInterface, e: ClassicEvent, next: (e: never) => Promise<R>): Promise<R> {
  let startedAt: number | undefined
  try {
    const now = await $.clock.now()
    startedAt = now
    const end = toolEndOf(e)
    const id = e.tool_use_id
    if (end !== undefined && id !== undefined) {
      await update($, activity, a => {
        // A call no check announced (a mod's own, one sent straight to its server) is listed from its end.
        const row = toolRow(e.tool_name ?? '?', e.tool_input, id, e.agent_id, now - (e.duration_ms ?? 0))
        const known = a.tools.some(t => t.id === id) ? a : { ...a, tools: [...a.tools, row].slice(-MAX_TOOLS) }
        return endTool(known, id, now, end)
      })
      startedAt = await $.clock.now()
    }
  } catch {}

  const answered = await next(e as never)

  try {
    if (startedAt !== undefined) {
      const ms = (await $.clock.now()) - startedAt
      const answer = (answered ?? {}) as { additionalContext?: readonly string[]; block?: string }
      const injectedChars = (answer.additionalContext ?? []).reduce((n, text) => n + text.length, 0)
      const blocks = answer.block === undefined ? 0 : 1
      const hasRun = ms >= HOOK_MIN_MS || injectedChars > 0 || blocks > 0
      const turnError = e.hook_event_name === 'StopFailure' && e.agent_id === undefined
        ? String(e.error).replace(/_/g, ' ')
        : undefined
      if (hasRun || turnError !== undefined) {
        await update($, activity, a => {
          const found = a.hooks.find(h => h.event === e.hook_event_name)
            ?? { event: e.hook_event_name, runs: 0, ms: 0, injectedChars: 0, blocks: 0 }
          const counted = { ...found, runs: found.runs + 1, ms: found.ms + ms, injectedChars: found.injectedChars + injectedChars, blocks: found.blocks + blocks }
          return {
            ...a,
            turnError: turnError ?? a.turnError,
            hooks: hasRun ? [...a.hooks.filter(h => h.event !== e.hook_event_name), counted] : a.hooks,
          }
        })
      }
    }
  } catch {}
  return answered
}

const FINISHED_TASK = { completed: 'completed', failed: 'failed', killed: 'stopped' } as const

// Cost per agent comes from the engine's own estimate; agents that never report (workflow agents,
// teammates) are marked done when the engine says their task ended.
async function refreshAgents($: EngineInterface) {
  const [infos, now] = await Promise.all([$.agent.list(), $.clock.now()])
  const byId = new Map(infos.map(info => [info.id, info]))
  await update($, activity, a => ({
    ...a,
    agents: a.agents.map(ag => {
      const info = ag.agentId === undefined ? undefined : byId.get(ag.agentId)
      if (info === undefined) return ag
      const finished = info.taskStatus in FINISHED_TASK
        ? FINISHED_TASK[info.taskStatus as keyof typeof FINISHED_TASK]
        : undefined
      const isEnding = ag.status === 'run' && finished !== undefined
      return {
        ...ag,
        costUsd: info.cost?.usd ?? ag.costUsd,
        ...(isEnding ? { status: finished, durationMs: now - ag.startedAt } : {}),
      }
    }),
  }))
}

// The engine prices no single request. A request's cost is what its loop's share of the session's estimate grew by
// while it ran: an agent's own ledger, or for the main thread the session's total less every agent's. The engine
// adds a request to the estimate as its response ends, before this mod is handed the result. Both calls are local
// reads. Without `endedKey` the loop's share is only noted, as a request begins.
async function priceLoop($: EngineInterface, agentId: string | undefined, endedKey?: string) {
  const [usage, infos] = await Promise.all([$.session.usage(), $.agent.list()])
  const total = usage.cost?.usd
  if (total === undefined) return
  await update($, activity, a => {
    // Each agent's ledger: the engine's, or the last one kept of an agent it has since dropped from its list.
    const ledgers = new Map<string, number>()
    for (const ag of a.agents) if (ag.agentId !== undefined && ag.costUsd !== undefined) ledgers.set(ag.agentId, ag.costUsd)
    for (const info of infos) if (info.cost !== undefined) ledgers.set(info.id, info.cost.usd)
    // An agent has no ledger before its first request is counted: it begins at nothing.
    const ledger = agentId === undefined
      ? total - [...ledgers.values()].reduce((sum, usd) => sum + usd, 0)
      : ledgers.get(agentId) ?? (endedKey === undefined ? 0 : undefined)
    if (ledger === undefined) return a
    const before = loopTotals(a, agentId).pricedUsd
    const steps = endedKey === undefined || before === undefined
      ? a.steps
      : a.steps.map(s => (s.key === endedKey ? { ...s, costUsd: Math.max(0, ledger - before) } : s))
    return withLoop({ ...a, steps, sessionCostUsd: Math.max(total, a.sessionCostUsd ?? 0) }, agentId, t => ({ ...t, pricedUsd: ledger }))
  })
}

// The cost a turn starts from, asked of the engine: a session measured before this mod loaded has spent already.
async function priceTurnStart($: EngineInterface, turn: number) {
  const usd = (await $.session.usage()).cost?.usd
  if (usd === undefined) return
  await update($, activity, a => (a.turn === turn ? { ...a, sessionCostUsd: usd, turnStartCostUsd: usd } : a))
}

// The engine's local estimate of what fills the context: no token-count requests.
async function refreshCategories($: EngineInterface) {
  const usage = await $.session.usage({ breakdown: 'summary' })
  const breakdown = usage.context.breakdown
  const used = (breakdown?.categories ?? []).filter(category => category.kind === 'used' && category.tokens > 0)
  const categories = used
    .sort((x, y) => y.tokens - x.tokens)
    .map(category => ({ id: category.id, name: category.name, tokens: category.tokens }))
  const more: Partial<ContextState> = {
    categories,
    baselineTokens: used.reduce((n, c) => n + (c.id === 'messages' || c.isDeferred ? 0 : c.tokens), 0),
    sources: contextSources(breakdown),
    attachments: [...(breakdown?.messageBreakdown?.attachmentsByType ?? [])]
      .filter(attachment => attachment.tokens > 0).sort(heaviestFirst).slice(0, 4)
      .map(attachment => ({ name: attachment.name, tokens: attachment.tokens })),
    compactAt: breakdown?.isAutoCompactEnabled ? breakdown.autoCompactThreshold : undefined,
  }
  await update($, activity, a => ({ ...a, context: a.context && { ...a.context, ...more } }))
}

// ── text ────────────────────────────────────────────────────────────────────

export const k = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${n}`
export const secs = (ms: number) =>
  ms < 10_000 ? `${(ms / 1000).toFixed(1)}s`
  : ms < 60_000 ? `${Math.round(ms / 1000)}s`
  : `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`
const countdown = (ms: number) => (ms >= 120_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.ceil(ms / 1000)}s`)
const span = (ms: number) =>
  ms >= 86_400_000 ? `${Math.floor(ms / 86_400_000)}d`
  : ms >= 3_600_000 ? `${Math.floor(ms / 3_600_000)}h${Math.floor((ms % 3_600_000) / 60_000)}m`
  : ms >= 60_000 ? `${Math.floor(ms / 60_000)}m`
  : '<1m'
const usd = (n: number) =>
  n > 0 && n < 0.0005 ? '<$0.001' : `~$${n >= 10 ? n.toFixed(1) : n >= 0.1 || n === 0 ? n.toFixed(2) : n.toFixed(3)}`
const firstSentence = (text: string) => (text.split(/(?<=\.)\s/)[0] ?? text).replace(/\s+/g, ' ')
const shortModel = (model: string) => model.replace(/^claude-/, '').replace(/-\d{8}$/, '')
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0)
const heat = (percent: number) => (percent >= 80 ? 'error' : percent >= 60 ? 'warning' : 'success')

// Terminal cells: wide East Asian characters and emoji take two, combining marks none.
const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u
const ZERO_WIDTH = /[̀-ͯ​-‏︀-️]/u
const charCells = (ch: string) => (ZERO_WIDTH.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1)
export function cells(text: string): number {
  let count = 0
  for (const ch of text) count += charCells(ch)
  return count
}
// Cut to at most `max` cells, ending in an ellipsis.
function cutTo(text: string, max: number): string {
  if (max <= 0) return ''
  let out = ''
  let used = 0
  for (const ch of text) {
    const width = charCells(ch)
    if (used + width > max - 1) break
    out += ch
    used += width
  }
  return out + '…'
}

// Lines of at most `max` cells, `limit` lines at most: the last ends in an ellipsis when more is left.
export function wrap(text: string, max: number, limit: number): string[] {
  const lines: string[] = []
  let line = ''
  let used = 0
  for (const ch of text) {
    const width = charCells(ch)
    if (used + width > max && line !== '') {
      lines.push(line)
      line = ''
      used = 0
    }
    line += ch
    used += width
  }
  if (line !== '') lines.push(line)
  return lines.length <= limit ? lines : [...lines.slice(0, limit - 1), cutTo(lines.slice(limit - 1).join(''), max)]
}

const SPARK = '▁▂▃▄▅▆▇█'
const spark = (values: number[]) => {
  const top = Math.max(...values)
  return values.map(v => SPARK[top > 0 ? Math.min(7, Math.floor((v / top) * 7.999)) : 0]).join('')
}

// ── lines of colored segments ───────────────────────────────────────────────

type Style = { color?: string; dim?: boolean; bold?: boolean }
/** A run of text in one style; a `gauge` segment is a bar whose length the line decides. */
type Seg = Style & { text: string; gauge?: number }
type Line = Seg[]

const seg = (text: string, style: Style = {}): Seg => ({ text, ...style })
const dim = (text: string): Seg => ({ text, dim: true })
const lineCells = (line: Line) => line.reduce((n, s) => n + cells(s.text), 0)

function fit(line: Line, max: number): Line {
  if (lineCells(line) <= max) return line
  const out: Line = []
  let left = max
  for (const s of line) {
    const width = cells(s.text)
    if (width < left) {
      out.push(s)
      left -= width
      continue
    }
    out.push({ ...s, text: cutTo(s.text, left) })
    break
  }
  return out
}

function gaugeSegs(share: number, width: number, color?: string): Line {
  const filled = Math.round(Math.min(1, Math.max(0, share)) * width)
  return [seg('━'.repeat(filled), { color }), dim('╌'.repeat(width - filled))]
}

// A frame's top or bottom line, or a title rule: corners, the left part, a fill of ─, the right part. A gauge
// segment takes the room left, up to 48 cells; the right part goes first when the line is too narrow.
function borderLine(cornerLeft: string, cornerRight: string, left: Line, right: Line, width: number): Line {
  const start = `${cornerLeft}─`
  const end = `─${cornerRight}`
  const fixed = (line: Line) => line.reduce((n, s) => n + (s.gauge === undefined ? cells(s.text) : 0), 0) + (line.length > 0 ? 2 : 0)
  let rightPart = right
  let room = width - cells(start) - cells(end) - fixed(left) - fixed(right)
  if (room < 0 && right.length > 0) {
    room += fixed(right)
    rightPart = []
  }
  const gaugeWidth = Math.min(Math.max(room, 0), 48)
  const resolve = (line: Line) =>
    line.flatMap(s => (s.gauge === undefined ? [s] : gaugeWidth >= 4 ? gaugeSegs(s.gauge, gaugeWidth, s.color) : []))
  let leftPart = resolve(left)
  const rightResolved = resolve(rightPart)
  const padded = (line: Line) => (line.length > 0 ? lineCells(line) + 2 : 0)
  let fill = width - cells(start) - cells(end) - padded(leftPart) - padded(rightResolved)
  if (fill < 0) {
    leftPart = fit(leftPart, lineCells(leftPart) + fill)
    fill = 0
  }
  return [
    dim(start),
    ...(leftPart.length > 0 ? [dim(' '), ...leftPart, dim(' ')] : []),
    dim('─'.repeat(fill)),
    ...(rightResolved.length > 0 ? [dim(' '), ...rightResolved, dim(' ')] : []),
    dim(end),
  ]
}

// One row inside a frame (open at the sides) or under a title rule, exactly `width` cells, the right part flush right.
// A row inside a Button is one cell narrower: the terminal keeps the column at its left for the focus bar, and a
// line any wider wraps onto a blank-looking line of its own.
function bodyLine(left: Line, right: Line, width: number, isFramed: boolean, isInButton: boolean): Line {
  const margin = isFramed ? 2 : 1
  const inner = width - 2 * margin
  const rightPart = lineCells(right) + 4 > inner ? [] : right
  const rightWidth = lineCells(rightPart)
  const content = fit(left, inner - rightWidth - (rightWidth > 0 ? 1 : 0))
  const pad = inner - lineCells(content) - rightWidth
  const leftMargin = margin - (isInButton ? 1 : 0)
  return [
    ...(leftMargin > 0 ? [seg(' '.repeat(leftMargin))] : []),
    ...content,
    seg(' '.repeat(Math.max(0, pad))),
    ...rightPart,
    seg(' '.repeat(margin)),
  ]
}

// ── what the pane and the footer say ────────────────────────────────────────

type Row = {
  /** A row with a key is a button: pressing it shows or hides its details. */
  key?: string
  line: Line
  right?: Line
  notes?: Line[]
  details?: Line[]
  /** The tool call whose row in the transcript a press of this row brings into view. */
  transcriptId?: string
}

type Section = {
  title: string
  topRight?: Line
  bottomLeft?: Line
  /** What the title rule says when the pane is too short for frames. */
  ruleRight?: Line
  rows: Row[]
  /** One blank line between rows, so each row and its notes read as one group. */
  isSpaced?: boolean
}

const STATUS_ICON = { run: '⟳', ok: '✓', err: '✗', deny: '⊘', completed: '✓', failed: '✗', stopped: '■' } as const
const statusColor = (status: string) =>
  status === 'run' ? 'warning' : status === 'ok' || status === 'completed' ? 'success' : 'error'

const CATEGORY_NAMES: Record<string, string> = {
  system_prompt: 'system', system_tools: 'tools', mcp_tools: 'mcp', mcp_instructions: 'mcp info',
  custom_agents: 'agents', memory_files: 'memory', skills: 'skills', messages: 'messages',
}
const categoryName = (category: { id?: string; name: string }) =>
  (category.id && CATEGORY_NAMES[category.id]) ?? category.name.toLowerCase()

const RATE_LIMIT_NAMES: Record<string, string> = { five_hour: '5h', seven_day: '7d', spend_limit: 'spend' }

function tokensPerSecond(s: StepRow): number | undefined {
  // Generation time leaves out the wait for the first token and the time the API spent running server tools.
  const serverMs = s.serverTools.reduce((sum, t) => sum + (t.durationMs ?? 0), 0)
  const generatingMs = s.durationMs - (s.ttftMs ?? 0) - serverMs
  return generatingMs > 0 && s.output > 0 ? Math.round(s.output / (generatingMs / 1000)) : undefined
}
const promptOf = (s: { input: number; cacheRead: number; cacheWrite: number }) => s.input + s.cacheRead + s.cacheWrite

/** Why a tool call ran or did not, in a few words. */
function toolNote(t: ToolRow, now: number): Seg | undefined {
  const p = t.permission
  const auto = p?.judge && p.judge.decision !== 'ask' ? p.judge : undefined
  if (t.status === 'deny') {
    if (auto) return seg(`auto mode refused${auto.reason ? `: ${auto.reason}` : ''}`, { color: 'error' })
    if (p?.decision === 'ask') return seg(`refused when asked${p.reason ? `: ${p.reason}` : ''}`, { color: 'error' })
    return seg(p?.source ? `blocked by ${p.source}` : `blocked${t.denied ? `: ${t.denied}` : ''}`, { color: 'error' })
  }
  if (t.status === 'err' && t.error) return seg(t.error, { color: 'error' })
  if (p === undefined || (p.decision === 'allow' && auto === undefined)) return undefined
  if (t.ranAt === undefined) {
    if (t.status !== 'run') return undefined
    // No event says when an ask is answered: until the call ends, it was asked, and may be running.
    const who = auto || p.judge ? 'auto mode deciding' : p.approver === 'host' ? 'asked the host' : 'asked you'
    return seg(`${who} · ${secs(now - t.startedAt)}`, { color: 'warning' })
  }
  const waited = secs(t.ranAt - t.startedAt)
  // The classifier's stock phrase for a call it let through says no more than "ok".
  const autoReason = auto?.reason === undefined || /^\s*not flagged\b/i.test(auto.reason) ? 'ok' : auto.reason
  if (auto) return dim(`auto: ${autoReason} · waited ${waited}`)
  // With nobody to ask (a headless run) the mode settles the ask itself.
  const who = p.approver === 'host' ? 'host approved' : p.approver === 'person' ? 'you approved' : 'allowed when asked'
  return dim(`${who} · waited ${waited}`)
}

const detail = (label: string, value: string): Line => [dim(label.padEnd(9)), seg(value)]

function toolDetails(t: ToolRow, width: number, chatRefusal = ''): Line[] {
  const p = t.permission
  const waitedMs = t.ranAt === undefined ? undefined : t.ranAt - t.startedAt
  // A detail line has the frame's margins, its branch and its label before it.
  const input = wrap(`${t.tool} ${t.summary}`, Math.max(10, width - 19), INPUT_LINES)
  return [
    ...input.map((line, i): Line => (i === 0 ? detail('input', line) : [seg(' '.repeat(9)), seg(line)])),
    p && detail('check', [p.decision, p.source, p.reason].filter(Boolean).join(' · ')),
    p?.judge && detail('judge', [p.judge.decision, p.judge.reason].filter(Boolean).join(' · ')),
    waitedMs !== undefined && detail('waited', secs(waitedMs)),
    waitedMs !== undefined && t.durationMs !== undefined && detail('ran', secs(t.durationMs - waitedMs)),
    waitedMs === undefined && t.durationMs !== undefined && detail('took', secs(t.durationMs)),
    t.addedTokens !== undefined ? detail('context', `+${k(t.addedTokens)} tokens`)
    : t.resultChars !== undefined && detail('result', `${k(t.resultChars)} chars`),
    t.error && detail('error', t.error),
    t.denied && detail('refusal', t.denied),
    chatRefusal !== '' && detail('chat', `not moved: ${chatRefusal}`),
  ].filter((line): line is Line => Array.isArray(line))
}

type View = {
  a: Activity
  now: number
  width: number
  isFramed: boolean
  isRoomy: boolean
  who: (agentId?: string) => string
  agentById: Map<string, AgentRow>
  stalls: Stall[]
  churn: Churn[]
  /** The key of the row shown with its details; empty for none. */
  open: string
  /** Why the conversation did not move to the tool call last pressed; empty when it moved. */
  chatRefusal: string
}

// Stalls of loops still at work: the main thread while a turn runs, a subagent while it runs.
function activeStalls(a: Activity): Stall[] {
  const isTurnRunning = a.turnStartedAt !== undefined && a.turnEndedAt === undefined
  const agentById = new Map(a.agents.filter(ag => ag.agentId).map(ag => [ag.agentId!, ag]))
  return findStalls(a.tools).filter(stall => {
    if (stall.agentId === undefined) return isTurnRunning
    const agent = agentById.get(stall.agentId)
    return agent ? agent.status === 'run' : isTurnRunning
  })
}

const stallText = (stall: Stall, who: (agentId?: string) => string) =>
  `stuck? ${stall.agentId === undefined ? '' : `${who(stall.agentId)}: `}${stall.tool} ${stall.summary}`.trimEnd()
  + ` · same ${stall.error === undefined ? 'call' : 'error'} ${stall.count}×`

function turnSection(v: View): Section {
  const { a, now } = v
  // The turn's own share needs the cost as it stood when the turn began.
  const turnCost = a.sessionCostUsd !== undefined && a.turnStartCostUsd !== undefined && a.sessionCostUsd > a.turnStartCostUsd
    ? [seg(usd(a.sessionCostUsd - a.turnStartCostUsd)), dim(' of ')]
    : []
  const cost = a.sessionCostUsd === undefined ? [] : [dim(' · '), ...turnCost, seg(usd(a.sessionCostUsd))]
  const took = a.turnEndedAt === undefined || a.turnStartedAt === undefined ? '' : secs(a.turnEndedAt - a.turnStartedAt)
  const time = a.turnStartedAt === undefined ? []
    : a.turnEndedAt === undefined ? [seg(secs(now - a.turnStartedAt))]
    : a.turnEnd === 'error' ? [seg(`✗ ${a.turnError ?? 'API error'} after ${took}`, { color: 'error' })]
    : a.turnEnd === 'refusal' ? [seg(`⊘ refused after ${took}`, { color: 'error' })]
    : a.turnEnd === 'aborted' ? [dim(`interrupted after ${took}`)]
    : [dim(`done in ${took}`)]
  const topRight = [...time, ...cost]
  if (topRight[0]?.text === ' · ') topRight.shift()

  const liveRows: Row[] = a.live.slice(v.isRoomy ? -4 : v.isFramed ? -2 : -1).map(l => {
    const doing =
      l.phase === 'thinking' ? `thinking ${k(l.thinkingChars)}`
      : l.phase === 'writing' ? `writing ${k(l.textChars)}`
      : l.phase === 'calling' ? `calling ${l.tool ?? '?'}`
      : 'waiting'
    const model = shortModel(l.model) + (l.effort ? `·${l.effort}` : '')
    return {
      line: [seg('▶ ', { color: 'warning' }), seg(`${v.who(l.agentId)} #${l.index} `), dim(model), seg(`  ${doing}`)],
      right: [seg(secs(now - l.startedAt))],
    }
  })
  const idle: Row = {
    line: [dim(a.turnStartedAt === undefined ? 'no turns yet' : a.turnEndedAt === undefined ? 'between requests' : 'idle')],
  }
  const stallRows: Row[] = v.stalls.slice(0, 2).map((stall, i) => ({
    key: `stall:${i}`,
    line: [seg('▲ ', { color: 'warning' }), seg(stallText(stall, v.who), { color: 'warning' })],
    details: [
      detail('loop', v.who(stall.agentId)),
      detail('call', `${stall.tool} ${stall.summary}`),
      stall.error === undefined ? detail('repeats', `the same input ${stall.count}× in a row`) : detail('error', stall.error),
    ],
  }))

  const churnRows: Row[] = v.churn.slice(0, v.isRoomy ? 2 : v.isFramed ? 1 : 0).map(c => ({
    line: [
      seg('↻ ', { color: 'warning' }),
      seg(`${c.agentId === undefined ? '' : `${v.who(c.agentId)}: `}${c.kind} ${c.count}×  `),
      dim(c.summary),
    ],
  }))

  // The turn the frame's top line is about is left out.
  const earlier = a.turns.filter(t => t.turn !== a.turn).reverse()
  const spentIn = (t: TurnRow) => (t.costUsd === undefined ? secs(t.durationMs) : `${usd(t.costUsd)} ${secs(t.durationMs)}`)
  const turnRows: Row[] = earlier.length > 0 && v.isFramed
    ? [{
      key: 'turns',
      line: [dim(`earlier · ${earlier.map(t => `${t.turn}: ${spentIn(t)}`).join(' · ')}`)],
      details: earlier.slice(0, 10).map(t => detail(`Turn ${t.turn}`, `${spentIn(t)}${t.end === undefined || t.end === 'answer' ? '' : ` · ${t.end}`}`)),
    }]
    : []

  let bottomLeft: Line | undefined
  let cacheRule: Line = []
  const cache = a.cache
  if (cache) {
    const causes = cache.lastMissCauses?.length ? [dim(` · miss: ${cache.lastMissCauses.join(', ')}`)] : []
    const left = cache.expiresAt === undefined ? 0 : cache.expiresAt - now
    if (left > 0) {
      const color = left < 60_000 ? 'warning' : 'success'
      bottomLeft = [dim('cache '), { text: '', gauge: left / TTL_MS[cache.ttl], color }, seg(` ${countdown(left)} left`), ...causes]
      cacheRule = [dim(' · cache '), seg(countdown(left), { color })]
    } else {
      const rewrite = cache.recacheTokens ? [dim(` · next rewrites ${k(cache.recacheTokens)}`)] : []
      bottomLeft = [dim('cache '), seg('○ cold', { color: 'error' }), ...rewrite, ...causes]
      cacheRule = [dim(' · cache '), seg('cold', { color: 'error' })]
    }
  }
  return {
    title: a.turnStartedAt === undefined ? 'loopscope' : `Turn ${a.turn}`,
    topRight,
    bottomLeft,
    ruleRight: [...topRight, ...cacheRule],
    rows: [...(liveRows.length > 0 ? liveRows : [idle]), ...stallRows, ...churnRows, ...turnRows],
  }
}

function agentsSection(v: View): Section | undefined {
  const { a, now } = v
  const loopOf = (agentId?: string) => (agentId === undefined ? undefined : a.loops.find(l => l.agentId === agentId))
  const depthOf = (ag: AgentRow) => {
    let depth = 0
    for (let p = ag.parentAgentId; p !== undefined && depth < 4; p = v.agentById.get(p)?.parentAgentId) depth += 1
    return depth
  }
  const agentRows: Row[] = a.agents.slice(v.isRoomy ? -6 : v.isFramed ? -3 : -2).map(ag => {
    const spent = loopOf(ag.agentId)
    const prompt = spent ? promptOf(spent) : 0
    return {
      key: `agent:${ag.toolUseId}`,
      line: [
        seg(`${STATUS_ICON[ag.status === 'deny' ? 'deny' : ag.status]} `, { color: statusColor(ag.status) }),
        seg(`${'  '.repeat(depthOf(ag))}${ag.type}  `),
        seg(ag.description, { dim: ag.status !== 'run' }),
      ],
      right: [
        ...(ag.costUsd === undefined ? [] : [dim(`${usd(ag.costUsd)}  `)]),
        seg(secs(ag.durationMs ?? now - ag.startedAt), { dim: ag.status !== 'run' }),
      ],
      details: [
        detail('model', `${ag.model ? shortModel(ag.model) : '?'}${ag.isBackground ? ' · background' : ''}`),
        spent && detail('requests', `${spent.requests} · out ${k(spent.output)} · prompt ${k(prompt)} (${pct(spent.cacheRead, prompt)}% cached)`),
        spent && spent.tools > 0 && detail('tools', `${spent.tools}${spent.toolErrors > 0 ? `, ${spent.toolErrors} failed` : ''}`),
        ag.briefChars !== undefined && detail('handoff', `brief ${k(ag.briefChars)} chars${ag.reportChars === undefined ? '' : ` · report ${k(ag.reportChars)} chars`}`),
        detail('status', ag.status),
      ].filter((line): line is Line => Array.isArray(line)),
    }
  })
  const others: Row[] = a.loops.filter(l => !v.agentById.has(l.agentId)).slice(v.isRoomy ? -2 : v.isFramed ? -1 : 0)
    .map(l => ({ line: [dim(`· other ${l.agentId.slice(0, 6)}`)], right: [dim(`${l.requests} req`)] }))
  if (agentRows.length + others.length === 0) return undefined
  const main: Row[] = a.main.requests > 0
    ? [{ line: [seg('◆ ', { color: 'claude' }), seg('main')], right: [dim(`${a.main.requests} req · out ${k(a.main.output)}`)] }]
    : []
  const running = a.agents.filter(ag => ag.status === 'run').length
  const count = [seg(running > 0 ? `${running} running` : `${a.agents.length}`)]
  return { title: 'Agents', topRight: count, ruleRight: count, rows: [...main, ...agentRows, ...others] }
}

function requestsSection(v: View): Section | undefined {
  const { a } = v
  if (a.steps.length === 0) return undefined
  const measured = a.steps.filter(s => promptOf(s) > 0).slice(-SPARK_POINTS)
  const speeds = measured.map(tokensPerSecond).filter((n): n is number => n !== undefined)
  const hits = measured.map(s => pct(s.cacheRead, promptOf(s)))
  const sparkLine = (label: string, values: number[], unit: string): Line =>
    values.length === 0 ? []
    : [dim(`${label} `), ...(values.length > 1 ? [seg(`${spark(values)} `, { color: 'suggestion' })] : []), seg(`${values[values.length - 1]}${unit}`)]
  const speedLine = sparkLine('t/s', speeds, '')
  const rows: Row[] = a.steps.slice(v.isRoomy ? -4 : v.isFramed ? -2 : -1).map(s => {
    const rate = tokensPerSecond(s)
    const prompt = promptOf(s)
    const notes: Line[] = []
    if (s.askedModel !== undefined) notes.push([seg(`  ▲ fallback · asked for ${shortModel(s.askedModel)}`, { color: 'warning' })])
    if (s.typicalTtftMs !== undefined) notes.push([seg(`  ▲ slow start · typical ${secs(s.typicalTtftMs)}`, { color: 'warning' })])
    if (s.cacheMissTokens !== undefined) {
      notes.push(s.isAfterCompaction
        ? [dim(`  ⇣ after compaction · rewrote ${k(s.cacheMissTokens)}`)]
        : [seg(`  ▲ cache miss · rewrote ${k(s.cacheMissTokens)}`, { color: 'warning' })])
    }
    if (s.serverTools.length > 0 && v.isFramed) {
      notes.push([dim(`  server: ${s.serverTools.map(t => (t.durationMs === undefined ? t.name : `${t.name} ${secs(t.durationMs)}`)).join(', ')}`)])
    }
    return {
      key: `step:${s.key}`,
      line: [
        seg(`${s.agentId === undefined ? '' : `${v.who(s.agentId)} `}#${s.index} `),
        dim(shortModel(s.model)),
        // The request failed or was interrupted before a message: the turn's end says which.
        s.stop === NO_RESPONSE ? seg('  ✗ no response', { color: 'warning' })
        : seg(`${s.ttftMs === undefined ? '' : `  ttft ${secs(s.ttftMs)}`}  ${k(s.output)} out${rate === undefined ? '' : `  ${rate} t/s`}`),
      ],
      right: [...(s.costUsd === undefined ? [] : [dim(`${usd(s.costUsd)}  `)]), seg(secs(s.durationMs))],
      notes,
      details: [
        detail('prompt', `${k(prompt)} · new ${k(s.input)} · read ${k(s.cacheRead)} · wrote ${k(s.cacheWrite)}`),
        detail('output', `${k(s.output)} · stop ${s.stop}${s.effort ? ` · effort ${s.effort}` : ''}`),
        ...(s.costUsd === undefined ? [] : [detail('cost', usd(s.costUsd))]),
      ],
    }
  })
  return {
    title: 'Requests',
    topRight: speedLine,
    bottomLeft: sparkLine('hit', hits, '%'),
    ruleRight: speedLine,
    rows,
  }
}

/** How many more main-thread requests fit before auto-compaction, at the prompt's recent growth per request. */
export function requestsUntilCompaction(a: Activity): number | undefined {
  const context = a.context
  if (context?.compactAt === undefined || context.tokens === undefined) return undefined
  const prompts = a.steps.filter(s => s.agentId === undefined && promptOf(s) > 0).slice(-6).map(promptOf)
  // A prompt that shrank was compacted: only growth counts.
  const growths = prompts.slice(1).map((prompt, i) => prompt - prompts[i]!).filter(growth => growth > 0)
  if (growths.length < 2) return undefined
  const perRequest = growths.reduce((sum, growth) => sum + growth, 0) / growths.length
  return Math.max(0, Math.ceil((context.compactAt - context.tokens) / perRequest))
}

function contextSection(v: View): Section | undefined {
  const { a } = v
  const hogs = a.tools
    .filter(t => (t.addedTokens ?? 0) >= HOG_MIN_TOKENS)
    .sort((x, y) => y.addedTokens! - x.addedTokens!)
    .slice(0, v.isRoomy ? 3 : v.isFramed ? 2 : 0)
  const context = a.context
  if (context === undefined && hogs.length === 0 && a.compactions.length === 0) return undefined
  const categories = context?.categories ?? []
  const rows: Row[] = []
  if (categories.length > 0) {
    rows.push({
      key: 'context',
      line: [dim(categories.map(c => `${categoryName(c)} ${k(c.tokens)}`).join(' · '))],
      details: [
        ...categories.map(c => detail(categoryName(c), k(c.tokens))),
        ...(context?.attachments ?? []).map(at => [dim('in messages: '), seg(`${at.name} ${k(at.tokens)}`)]),
      ],
    })
  }
  const sources = context?.sources ?? []
  if (sources.length > 0 && v.isFramed) {
    const share = (source: { name: string; tokens: number }) => `${source.name} ${k(source.tokens)}`
    rows.push({
      key: 'sources',
      line: [seg(`baseline ${k(context?.baselineTokens ?? 0)}`), dim(` · ${sources.map(share).join(' · ')}`)],
      details: sources.map(source => [seg(k(source.tokens).padStart(5)), dim(`  ${source.name}`)]),
    })
  }
  const compactions = a.compactions
  const last = compactions[compactions.length - 1]
  if (last !== undefined && v.isFramed) {
    const sizes = (c: Compaction) =>
      c.tokensBefore === undefined || c.tokensAfter === undefined ? '' : ` ${k(c.tokensBefore)} → ${k(c.tokensAfter)}`
    rows.push({
      key: 'compactions',
      line: [
        seg('⇣ ', { color: 'suggestion' }),
        seg(`${last.agentId === undefined ? '' : `${v.who(last.agentId)}: `}compacted${sizes(last)}`),
        dim(` · ${last.trigger}${compactions.length > 1 ? ` · ${compactions.length}×` : ''}`),
      ],
      details: compactions.map(c => detail(v.who(c.agentId), `${c.trigger}${sizes(c)}`)),
    })
  }
  for (const t of hogs) {
    rows.push({
      key: `hog:${t.id}`,
      line: [
        seg(`+${k(t.addedTokens!)}`.padStart(5), { color: 'warning' }),
        seg(`  ${t.agentId === undefined ? '' : `${v.who(t.agentId)}: `}${t.tool} ${t.summary}`),
      ],
      details: toolDetails(t, v.width, v.chatRefusal),
      transcriptId: t.id,
    })
  }
  const percent = context?.percent
  const size = context?.tokens === undefined ? [] : [seg(`${k(context.tokens)} of ${k(context.window)}`)]
  const requestsLeft = requestsUntilCompaction(a)
  const forecast = requestsLeft === undefined || requestsLeft > COMPACT_FORECAST_REQUESTS ? []
    : [dim(requestsLeft === 0 ? ' · compacts next' : ` · compacts in ~${requestsLeft} req`)]
  return {
    title: 'Context',
    topRight: size,
    bottomLeft: percent === undefined ? undefined : [{ text: '', gauge: percent / 100, color: heat(percent) }, seg(` ${Math.round(percent)}%`), ...forecast],
    ruleRight: percent === undefined ? size : [seg(`${Math.round(percent)}%`, { color: heat(percent) }), ...size.map(s => ({ ...s, text: ` · ${s.text}` }))],
    rows,
  }
}

function hooksSection(v: View): Section | undefined {
  const hooks = [...v.a.hooks].sort((x, y) => y.ms - x.ms)
  if (hooks.length === 0) return undefined
  const total = [seg(`${hooks.reduce((n, h) => n + h.runs, 0)} runs · ${secs(hooks.reduce((n, h) => n + h.ms, 0))}`)]
  const rows: Row[] = hooks.slice(0, v.isRoomy ? 3 : v.isFramed ? 1 : 0).map(h => ({
    line: [
      seg(`${h.event}  `),
      dim(`${h.runs}×`),
      ...(h.injectedChars > 0 ? [dim(`  +${k(h.injectedChars)} chars`)] : []),
      ...(h.blocks > 0 ? [seg(`  blocked ${h.blocks}×`, { color: 'warning' })] : []),
    ],
    right: [seg(secs(h.ms))],
  }))
  return { title: 'Hooks', topRight: total, ruleRight: total, rows }
}

function toolsSection(v: View, room: number): Section {
  const { a, now } = v
  const all = [a.main, ...a.loops]
  const finished = all.reduce((n, t) => n + t.tools, 0)
  const failed = all.reduce((n, t) => n + t.toolErrors, 0)
  const running = a.tools.filter(t => t.status === 'run').length
  const count: Line = [seg(`${finished + running}`), ...(failed > 0 ? [seg(` · ${failed} failed`, { color: 'error' })] : [])]

  const [rule, approvals] = Object.entries(a.friction.approvals).sort((x, y) => y[1] - x[1])[0] ?? []
  const suggestion: Row[] = rule !== undefined && approvals! >= RULE_MIN_APPROVALS
    ? [{ line: [seg(`→ allow ${rule}? `, { color: 'suggestion' }), dim(`approved ${approvals}×`)] }]
    : []

  // Newest call first; the suggestion goes last, beside the time waited on you it would save.
  const rows: Row[] = []
  const costs: number[] = []
  let left = Math.max(v.isFramed ? 3 : 1, room - suggestion.length * (v.isRoomy ? 2 : 1))
  for (const t of [...a.tools].reverse()) {
    const gap = v.isRoomy && rows.length > 0 ? 1 : 0
    if (left < 1 + gap) break
    const note = toolNote(t, now)
    const key = `tool:${t.id}`
    const cost = 1 + gap + (note && left >= 2 + gap ? 1 : 0)
    rows.push({
      key,
      line: [
        seg(`${STATUS_ICON[t.status]} `, { color: statusColor(t.status) }),
        seg(`${t.agentId === undefined ? '' : `↳${v.who(t.agentId)} `}${t.tool.replace(/^mcp__/, '')}  `),
        seg(t.summary, { dim: t.status !== 'run' }),
      ],
      right: [seg(secs(t.durationMs ?? now - t.startedAt), { dim: t.status !== 'run' })],
      notes: note && left >= 2 + gap ? [[dim('  └ '), note]] : [],
      details: toolDetails(t, v.width, v.chatRefusal),
      transcriptId: t.id,
    })
    costs.push(cost)
    left -= cost
  }
  // An open row's details take their rows from the oldest calls drawn around it. What still does not fit is cut
  // from the end, the command first, and the cut is marked.
  const openRow = rows.find(row => row.key === v.open)
  if (openRow !== undefined) {
    const whole = openRow.details ?? []
    for (let i = rows.length - 1; i >= 0 && left < whole.length; i -= 1) {
      if (rows[i] === openRow) continue
      left += costs[i]!
      rows.splice(i, 1)
      costs.splice(i, 1)
    }
    if (left < whole.length) openRow.details = [...whole.slice(0, Math.max(0, left - 1)), [dim('…')]]
  }
  const f = a.friction
  const total = f.waitedOnPersonMs + f.ranMs
  const BAR = 10
  const waitCells = total > 0 ? Math.round((f.waitedOnPersonMs / total) * BAR) : 0
  const friction: Line | undefined = f.waitedOnPersonMs > 0
    ? [dim(`waited on you ${secs(f.waitedOnPersonMs)} `), dim('░'.repeat(waitCells)), seg('█'.repeat(BAR - waitCells), { color: 'suggestion' }), dim(` ran ${secs(f.ranMs)}`)]
    : f.ranMs > 0 ? [dim(`tools ran ${secs(f.ranMs)}`)] : undefined
  return {
    title: 'Tools',
    topRight: count,
    bottomLeft: friction,
    ruleRight: [...count, ...(f.waitedOnPersonMs > 0 ? [dim(` · waited on you ${secs(f.waitedOnPersonMs)}`)] : [])],
    rows: [...(rows.length > 0 ? rows : [{ line: [dim('no tools yet')] }]), ...suggestion],
    isSpaced: v.isRoomy,
  }
}

/** The footer's instruments, most important first: whatever does not fit is cut from the end. */
function footerBoxes(a: Activity, now: number, who: (agentId?: string) => string): Line[] {
  const anomalies: Line[] = activeStalls(a).slice(0, 1).map(stall => [
    seg(`▲ stuck ${stall.agentId === undefined ? '' : `${who(stall.agentId)}: `}${stall.tool} ×${stall.count}`, { color: 'warning' }),
  ])
  const cache = a.cache
  const cacheLeft = cache?.expiresAt === undefined ? 0 : cache.expiresAt - now
  let cacheBox: Line | undefined
  if (cache && cacheLeft > 0) cacheBox = [dim('cache '), seg('●', { color: cacheLeft < 60_000 ? 'warning' : 'success' }), seg(` ${countdown(cacheLeft)}`)]
  else if (cache) anomalies.push([dim('cache '), seg('○ cold', { color: 'error' }), ...(cache.recacheTokens ? [dim(` · rewrites ${k(cache.recacheTokens)}`)] : [])])

  const lastModel = [...a.live, ...a.steps].filter(s => s.agentId === undefined).map(s => s.model).pop()
  const context = a.context
  const limits = a.rateLimits.map(limit => {
    const name = RATE_LIMIT_NAMES[limit.kind] ?? limit.kind
    const reset = limit.resetsAt === undefined ? [] : [dim(` ${span(limit.resetsAt - now)}`)]
    return [dim(`${name} `), ...gaugeSegs(limit.percentUsed / 100, 8, heat(limit.percentUsed)), seg(` ${Math.round(limit.percentUsed)}%`), ...reset]
  })
  return [
    ...anomalies,
    ...(lastModel ? [[dim(shortModel(lastModel))]] : []),
    ...(context?.percent === undefined ? [] : [[
      dim('ctx '), ...gaugeSegs(context.percent / 100, 12, heat(context.percent)),
      seg(` ${Math.round(context.percent)}%`), ...(context.tokens === undefined ? [] : [dim(` ${k(context.tokens)}`)]),
    ]]),
    ...(cacheBox ? [cacheBox] : []),
    ...(a.sessionCostUsd === undefined ? [] : [[seg(usd(a.sessionCostUsd))]]),
    ...limits,
  ]
}

const sectionRows = (section: Section, isFramed: boolean, open: string) =>
  (isFramed ? 2 : 1)
  + section.rows.reduce((n, row) => n + 1 + (row.notes?.length ?? 0) + (row.key === open ? row.details?.length ?? 0 : 0), 0)

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'loopscope', description: 'Open the loopscope pane: the agent loop, request by request' })
    void $.ui.open({ id: PANE, title: 'loopscope' })
    let ticks = 0
    $.clock.every(1000, () => {
      ticks += 1
      if (isBusy()) {
        void quiet(update($, tick, n => n + 1))
        if (ticks % AGENT_REFRESH_TICKS === 0) void quiet(refreshAgents($))
        return
      }
      if (cacheExpiresAt === undefined || ticks % IDLE_REDRAW_TICKS !== 0) return
      void quiet((async () => {
        // One last redraw after expiry shows the cache cold, then the idle timer rests.
        if ((await $.clock.now()) > cacheExpiresAt!) cacheExpiresAt = undefined
        await update($, tick, n => n + 1)
      })())
    })
    return next(e)
  })

  on('command.run', { command: 'loopscope' }, async $ => {
    const opened = await $.ui.open({ id: PANE, title: 'loopscope' })
    return {
      text: opened.isPlaced ? 'loopscope pane opened.' : 'No room for the pane: widen the terminal.',
    }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      const now = await $.clock.now()
      await quiet(update($, activity, a => ({
        ...a, turn: a.turn + 1, turnStartedAt: now, turnEndedAt: undefined, turnEnd: undefined, turnError: undefined,
        turnStartCostUsd: a.sessionCostUsd,
      })))
      // Not awaited: the agent's first request waits for this hook.
      void quiet((async () => {
        let turn = 0
        await update($, activity, a => ((turn = a.turn), a))
        await priceTurnStart($, turn)
      })())
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const now = await $.clock.now()
    await quiet(update($, activity, a => {
      const closed = endOpenTools(a, e.agentId, now)
      if (e.agentId !== undefined) return closed
      const cost = closed.sessionCostUsd !== undefined && closed.turnStartCostUsd !== undefined
        ? Math.max(0, closed.sessionCostUsd - closed.turnStartCostUsd)
        : undefined
      const ended: TurnRow = { turn: closed.turn, durationMs: now - (closed.turnStartedAt ?? now), costUsd: cost, end: e.reason }
      return {
        ...closed, turnEndedAt: now, turnEnd: e.reason,
        turns: [...closed.turns.filter(t => t.turn !== ended.turn), ended].slice(-MAX_TURNS),
      }
    }))
    if (e.agentId === undefined) void quiet(refreshAgents($))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.measure', async ($, e, next) => {
    try {
      const pc = e.promptCache
      cacheExpiresAt = pc?.expiresAt
      const cache: CacheState | undefined = pc && {
        isWarm: pc.isWarm, expiresAt: pc.expiresAt, ttl: pc.ttl,
        lastMissCauses: pc.lastMissCauses ? [...pc.lastMissCauses] : undefined,
        recacheTokens: pc.recacheTokens,
      }
      const context: ContextState = { tokens: e.context.tokens, window: e.context.window, percent: e.context.percent }
      const rateLimits = e.rateLimits.map(limit => {
        const resetsAt = limit.resetsAt === undefined ? NaN : Date.parse(limit.resetsAt)
        return { kind: limit.kind, percentUsed: limit.percentUsed, resetsAt: Number.isFinite(resetsAt) ? resetsAt : undefined }
      })
      await update($, activity, a => ({
        ...a,
        cache: cache ?? a.cache,
        context: { ...context, categories: a.context?.categories },
        rateLimits,
        sessionCostUsd: e.cost?.usd ?? a.sessionCostUsd,
        // The measure after a turn carries that turn's last costs: the turn it belongs to is the one that ended.
        turns: e.cost === undefined || a.turnEndedAt === undefined || a.turnStartCostUsd === undefined
          ? a.turns
          : a.turns.map(t => (t.turn === a.turn ? { ...t, costUsd: Math.max(0, e.cost!.usd - a.turnStartCostUsd!) } : t)),
      }))
      if (e.changed.includes('context')) void quiet(refreshCategories($))
    } catch {}
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const key = `${e.agentId ?? 'main'}:${e.turnId}:${e.index}`
    const live: LiveStep = {
      key, index: e.index, agentId: e.agentId, model: e.model,
      effort: e.effort === undefined ? undefined : String(e.effort),
      startedAt: 0, phase: 'waiting', thinkingChars: 0, textChars: 0, inputChars: 0,
    }
    try {
      live.startedAt = await $.clock.now()
      liveSteps.add(key)
      const now = live.startedAt
      await update($, activity, a => ({
        ...endOpenTools(a, e.agentId, now),
        live: [...a.live.filter(l => l.key !== key), { ...live }].slice(-MAX_LIVE),
      }))
      // Not awaited: the request does not wait for it.
      void quiet(priceLoop($, e.agentId))
    } catch {}
    const startedAt = live.startedAt

    const stream = next(e)
    let isStreamDone = false
    try {
      let sinceFlush = 0
      let step = await stream.next()
      while (!step.done) {
        if (live.firstTokenAt === undefined && isContent(step.value)) {
          try { live.firstTokenAt = await $.clock.now() } catch {}
        }
        yield step.value // untouched: this mod only watches
        try {
          const isPhaseChange = observe(live, step.value)
          sinceFlush += 1
          if (isPhaseChange || sinceFlush >= FLUSH_EVERY_CHUNKS) {
            sinceFlush = 0
            const snapshot = { ...live }
            void quiet(update($, activity, a => ({ ...a, live: a.live.map(l => (l.key === key ? snapshot : l)) })))
          }
        } catch {}
        step = await stream.next()
      }
      isStreamDone = true
      const result = step.value
      try {
        const usage = result.usage
        const endedAt = await $.clock.now()
        const row: StepRow = {
          key, index: e.index, agentId: e.agentId,
          model: usage?.model ?? e.model, effort: live.effort,
          askedModel: usage != null && isOtherModel(usage.model, e.model) ? e.model : undefined,
          startedAt,
          durationMs: endedAt - startedAt,
          ttftMs: live.firstTokenAt === undefined ? undefined : live.firstTokenAt - startedAt,
          input: usage?.input_tokens ?? 0,
          output: usage?.output_tokens ?? 0,
          cacheRead: usage?.cache_read_input_tokens ?? 0,
          cacheWrite: usage?.cache_creation_input_tokens ?? 0,
          stop: String(result.stopReason ?? NO_RESPONSE),
          serverTools: (result.serverToolUses ?? []).map(use => ({
            name: use.name,
            durationMs: use.endedAt === undefined ? undefined : use.endedAt - use.startedAt,
          })),
        }
        await update($, activity, a => recordStep(a, row, usage != null))
        if (usage != null) void quiet(priceLoop($, e.agentId, key))
        if (e.agentId !== undefined) void quiet(refreshAgents($))
      } catch {}
      return result
    } finally {
      // Stopped early (Esc, an error thrown in): close the stream beneath too.
      if (!isStreamDone) await quiet(stream.return(undefined as never))
      liveSteps.delete(key)
      await quiet(update($, activity, a => ({ ...a, live: a.live.filter(l => l.key !== key) })))
    }
  })

  // A tool call is followed without `tool.call` or `tool.run`: a hook on either, even one that only passes the call
  // on, turns off for that tool the engine's move of a web fetch or search to the background and a call's live
  // output. The permission check opens the row; a classic event closes it (watchHooks).
  // The two permission events only watch: each returns exactly what the chain beneath decided, and a failure here
  // is skipped by the engine, leaving that decision in place.
  on('tool.check', async ($, e, next) => {
    const id = e.tool_use_id
    if (id) {
      try {
        const row = toolRow(String(e.tool), e.input, id, e.agentId, await $.clock.now())
        runningTools.add(id)
        await update($, activity, a => (a.tools.some(t => t.id === id) ? a : { ...a, tools: [...a.tools, row].slice(-MAX_TOOLS) }))
      } catch {}
    }
    const decided = await next(e)
    if (id) {
      try {
        const now = await $.clock.now()
        const permission: Permission = {
          decision: decided.decision,
          source: decided.rule ?? decided.hook ?? decided.setting ?? decided.plugin,
          reason: decided.reason,
          approver: e.approver,
        }
        await update($, activity, a => {
          const checked = changeTool(a, id, t => ({
            ...t,
            permission: { ...permission, judge: t.permission?.judge },
            ranAt: decided.decision === 'allow' ? now : t.ranAt,
          }))
          return decided.decision === 'deny' ? endTool(checked, id, now, { status: 'deny', text: decided.reason }) : checked
        })
      } catch {}
    }
    return decided
  })

  on('tool.judge', async ($, e, next) => {
    const verdict = await next(e)
    try {
      const now = await $.clock.now()
      const judge = { decision: verdict.decision, reason: verdict.reason, plugin: verdict.plugin }
      await update($, activity, a => changeTool(a, e.tool_use_id, t => ({
        ...t,
        permission: { ...(t.permission ?? { decision: 'ask' as const }), judge },
        ranAt: verdict.decision === 'allow' ? now : t.ranAt,
      })))
    } catch {}
    return verdict
  })

  on('agent.spawn', async ($, e, next) => {
    const startedAt = await $.clock.now()
    const spawned = await next(e)
    try {
      const row: AgentRow = {
        toolUseId: e.tool_use_id, agentId: spawned.agentId, parentAgentId: e.parentAgentId,
        type: e.fork ? 'fork' : spawned.teammateId ? 'teammate' : e.subagentType,
        description: e.description, model: spawned.model, isBackground: e.background, startedAt,
        briefChars: e.prompt.length,
        status: spawned.deny !== undefined ? 'deny' : 'run',
      }
      // A resumed agent spawns again under its old id: its row starts over in place.
      await update($, activity, a => ({
        ...a,
        agents: [...a.agents.filter(ag => row.agentId === undefined || ag.agentId !== row.agentId), row].slice(-MAX_AGENTS),
      }))
    } catch {}
    return spawned
  }).catch(($, e, next) => next(e))

  on('agent.report', async ($, e, next) => {
    // Snapshot the cost now: the engine drops a finished agent from its list later.
    await quiet(refreshAgents($))
    const reported = await next(e)
    try {
      const now = await $.clock.now()
      // What the parent receives is what the hooks beneath answered, not what the agent wrote.
      const reportChars = 'text' in reported && typeof reported.text === 'string' ? reported.text.length : undefined
      await update($, activity, a => ({
        ...a,
        agents: a.agents.map(ag =>
          ag.agentId === e.agentId
            ? { ...ag, status: e.status, durationMs: ag.durationMs ?? now - ag.startedAt, reportChars }
            : ag,
        ),
      }))
    } catch {}
    return reported
  })

  on('session.compact', async ($, e, next) => {
    const compacted = await next(e)
    // Work done ahead of time is not a compaction yet, and a skipped one never was.
    if (e.trigger !== 'precompute' && compacted.skip === undefined) {
      try {
        const row: Compaction = {
          at: await $.clock.now(), trigger: e.trigger, agentId: e.agentId,
          tokensBefore: compacted.tokensBefore, tokensAfter: compacted.tokensAfter,
        }
        await update($, activity, a => ({ ...a, compactions: [...a.compactions, row].slice(-MAX_COMPACTIONS) }))
      } catch {}
    }
    return compacted
  })

  on('classic.SessionStart', watchHooks)
  on('classic.UserPromptSubmit', watchHooks)
  on('classic.PostToolUse', watchHooks)
  on('classic.PostToolUseFailure', watchHooks)
  on('classic.PostToolBatch', watchHooks)
  on('classic.PermissionDenied', watchHooks)
  on('classic.Stop', watchHooks)
  on('classic.StopFailure', watchHooks)
  on('classic.SubagentStart', watchHooks)
  on('classic.SubagentStop', watchHooks)
  on('classic.PreCompact', watchHooks)
  on('classic.PostCompact', watchHooks)

  const whoIn = (a: Activity) => {
    const agentById = new Map(a.agents.filter(ag => ag.agentId).map(ag => [ag.agentId!, ag]))
    const who = (agentId?: string) =>
      agentId === undefined ? 'main' : (agentById.get(agentId)?.type ?? agentId.slice(0, 6))
    return { agentById, who }
  }

  // Only while a loop looks stuck: one row above the prompt, with a way to the pane.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const a = await read($, activity)
    const stall = activeStalls(a)[0]
    if (stall === undefined) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    return (
      <Box>
        <Text color="warning">▲ {stallText(stall, whoIn(a).who)}  </Text>
        <Button key="open-loopscope" label="open loopscope" onPress={() => void $.ui.open({ id: PANE, title: 'loopscope' })} />
      </Box>
    )
  })

  // The footer, when the person turns it on: the status line command's own output, then the instruments.
  if (options.footer === true) {
    on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
      if (e.props.maxRows < 1) return next(e)
      const { Box, Text } = $.ui.resolve(e)
      const a = await read($, activity)
      await read($, tick)
      const now = await $.clock.now()
      const boxes = footerBoxes(a, now, whoIn(a).who)
      // shortcut: on a narrow terminal the wrapped boxes can need more rows than maxRows; measure and drop boxes if that shows up live.
      const instruments = (
        <Box flexWrap="wrap" columnGap={3}>
          {boxes.map((line, i) => (
            <Text key={`box${i}`}>{line.map((s, j) => <Text key={`seg${j}`} color={s.color} dimColor={s.dim} bold={s.bold}>{s.text}</Text>)}</Text>
          ))}
        </Box>
      )
      const hasCommand = !e.props.isManaged && e.props.text !== null && e.props.text !== ''
      // One row only: the person's own status line keeps it.
      if (hasCommand && e.props.maxRows < 2) return next(e)
      // What is drawn beneath (the status line command's output, another mod's row) stays, first.
      const beneath = await next(e)
      return (
        <Box flexDirection="column">
          {hasCommand ? <Box><Text dimColor>╭ </Text>{beneath}</Box> : beneath}
          {hasCommand ? <Box><Text dimColor>╰ </Text>{instruments}</Box> : instruments}
        </Box>
      )
    })
  }

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const a = await read($, activity)
    await read($, tick) // redraw on the timer while something runs
    const open = await read($, expanded)
    const refusal = await read($, chatRefusal)
    const now = await $.clock.now()
    const width = Math.max(30, e.props.bodyColumns)
    const height = Math.max(12, e.props.scroll.bodyRows)
    const canFrame = height >= FRAMED_ROWS && e.props.placement !== 'inline'
    const { agentById, who } = whoIn(a)
    const stalls = activeStalls(a)
    // Churn is counted within the turn, and anew after a compaction: the loop no longer holds what it read before.
    // A stall already says its call repeats.
    const churn = findChurn(a.tools, Math.max(a.turnStartedAt ?? 0, ...a.compactions.map(c => c.at)))
      .filter(c => !stalls.some(stall => stall.agentId === c.agentId && stall.summary === c.summary))

    // The roomiest layout that leaves the Tools frame three rows: a full pane steps down, to title rules at last.
    const layouts = [
      ...(canFrame && height >= ROOMY_ROWS ? [{ isFramed: true, isRoomy: true }] : []),
      ...(canFrame ? [{ isFramed: true, isRoomy: false }] : []),
      { isFramed: false, isRoomy: false },
    ]
    let isFramed = false
    let sections: Section[] = []
    for (const layout of layouts) {
      const v: View = { a, now, width, ...layout, who, agentById, stalls, churn, open, chatRefusal: refusal }
      isFramed = layout.isFramed
      sections = [turnSection(v), agentsSection(v), requestsSection(v), contextSection(v), hooksSection(v)]
        .filter((section): section is Section => section !== undefined)
      const rowsOf = (openKey: string) => sections.reduce((n, section) => n + sectionRows(section, isFramed, openKey), 0)
      // Frames stand one blank line apart.
      const room = height - (isFramed ? 2 + sections.length : 1)
      // The layout is chosen with every row closed: a row's details, once opened, must not change the layout under
      // the press and take the row away with it.
      const fits = room - rowsOf('') >= 3
      sections.push(toolsSection(v, room - rowsOf(open)))
      if (fits) break
    }

    const lineElement = (line: Line, key: number) => (
      <Text key={`line${key}`}>{line.map((s, i) => <Text key={`seg${i}`} color={s.color} dimColor={s.dim} bold={s.bold}>{s.text}</Text>)}</Text>
    )
    const title = (text: string): Line => [seg(text, { bold: true, color: 'claude' })]
    const press = (row: Row, isOpen: boolean) => () => {
      void update($, expanded, current => (current === row.key ? '' : row.key!))
      // The person's own press may move the transcript to the call's row. Where none scrolls, or the row is in
      // another view (a subagent's), the engine says no and nothing moves.
      if (isOpen || row.transcriptId === undefined) return
      // Called in the press itself: the engine moves a transcript row only as the answer to the person's own input.
      const moving = $.ui.scroll({ to: { requestId: row.transcriptId }, block: 'center' })
      void update($, chatRefusal, () => '')
      const refused = moving.then(moved => moved.deny ?? '', error => (error instanceof Error ? error.message : String(error)))
      void quiet(refused.then(reason => update($, chatRefusal, () => reason)))
    }

    const drawSection = (section: Section, index: number) => {
      const top = isFramed
        ? borderLine('╭', '─', title(section.title), section.topRight ?? [], width)
        : borderLine('', '', title(section.title), section.ruleRight ?? section.topRight ?? [], width)
      const rows = section.rows.flatMap((row, i) => {
        const isButton = row.key !== undefined && (row.details?.length ?? 0) > 0
        const isOpen = isButton && row.key === open
        const details = isOpen ? row.details ?? [] : []
        const lines = [
          bodyLine(row.line, row.right ?? [], width, isFramed, isButton),
          ...(row.notes ?? []).map(note => bodyLine(note, [], width, isFramed, isButton)),
          ...details.map((d, j) => bodyLine([dim(j === details.length - 1 ? '  └ ' : '  ├ '), ...d], [], width, isFramed, isButton)),
        ]
        const drawn = <Box key={row.key ?? `row${i}`} flexDirection="column">{lines.map(lineElement)}</Box>
        const gap = section.isSpaced && i > 0 ? [<Text key={`gap${i}`}>{' '.repeat(width)}</Text>] : []
        return [...gap, isButton ? <Button key={row.key} plain onPress={press(row, isOpen)}>{drawn}</Button> : drawn]
      })
      return (
        <Box key={`section${index}`} flexDirection="column" marginTop={isFramed && index > 0 ? 1 : 0}>
          {lineElement(top, 0)}
          {rows}
          {isFramed && lineElement(borderLine('╰', '─', section.bottomLeft ?? [], [], width), 1)}
        </Box>
      )
    }
    return <Box flexDirection="column">{sections.map(drawSection)}</Box>
  })
}
