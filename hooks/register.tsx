import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextBreakdown, TurnStepChunk } from 'claude-code'

import type {
  Activity, AgentRow, Billing, Branch, CacheState, Compaction, ContextState, FileRow, Friction, HookCost, LiveStep, LoopTotals, OpenedDiff, Permission,
  Phase, RepositoryFiles, StationTotals, StepRow, ToolRow, Totals, TurnLanes, TurnRow,
} from '../types'
import { branchOf, changedFilesOf, foldersWritten, hunksOf, MAX_CHANGED_FILES, printable, signaturesOf, trackFiles, type ChangedFile } from './files'
import { errorKindOf, inputErrorOf } from './failures'
import { FIRST_STEP_MS, laneCells, markFailure, paintSpan, scaleMarks, type LaneKind, type TurnBounds } from './lanes'
import { limitBarCells, limitWindow, wholePercent, WINDOW_MS, type LimitWindow, type WindowState } from './limits'
import { byUrgency, isActive, isRow, keysToDelete, PEER_PREFIX, projectOf, stateKind, type PeerRow } from './sessions'

const PANE = 'loopscope'
const DIFF_PANE = 'loopscope-diff'
// Requests streaming at once that are kept: `main` and a turn's agents with a lane each paint theirs while they run.
const MAX_LIVE = 16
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
const LIMITS_REDRAW_TICKS = 60
// A loop that makes the same call, or meets the same error, this many times in a row looks stuck.
const STALL_REPEATS = 3
// Tool results that added fewer prompt tokens than this get no row under Context; this many is a big one.
const HOG_MIN_TOKENS = 2000
const BIG_RESULT_TOKENS = 15_000
// A person's approvals of one rule before it is suggested as an allow rule.
const RULE_MIN_APPROVALS = 3
// Pane heights below which the layout tightens: fewer rows per frame, then one title rule per frame.
const ROOMY_ROWS = 30
const FRAMED_ROWS = 20
const NO_RESPONSE = 'no response'
const MAX_COMPACTIONS = 5
// The curve in Context is of the latest this many moves of the fill.
const MAX_CONTEXT_FILLS = 400
const MAX_TURNS = 30
// A turn's lanes: `main` and its first agents, for the latest turns.
const MAX_LANE_AGENTS = 12
const MAX_LANE_TURNS = 10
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
// One hook run this long is a slow hook.
const SLOW_HOOK_MS = 1000
// With the footer off, a warm cache shows in Now only once less than this is left.
const WARM_CACHE_SHOWN_MS = 300_000

const NO_TOTALS: Totals = {
  requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tools: 0, toolErrors: 0,
  lastPromptTokens: 0, lastOutputTokens: 0, thinkMs: 0, writeMs: 0, toolsMs: 0,
}
const NO_FRICTION: Friction = { waitedOnPersonMs: 0, ranMs: 0, approvals: {} }
const EMPTY: Activity = {
  turn: 0, billing: 'unknown', notified: [], reqCounts: {}, live: [], steps: [], tools: [], stations: {}, outcomes: { ok: 0, err: 0, deny: 0 }, agents: [], main: NO_TOTALS, loops: [], rateLimits: [], friction: NO_FRICTION,
  compactions: [], contextFills: [], hooks: [], files: [], turns: [],
}
// Change the tag when Activity's fields change: an old stored value is declined.
const activity = atom({ plugin: 'loopscope', key: 'activity' } as const, EMPTY, { shape: 'activity-17' })
const tick = atom({ plugin: 'loopscope', key: 'tick' } as const, 0)
const peers = atom({ plugin: 'loopscope', key: 'peers' } as const, [] as PeerRow[])
const openedDiff = atom({ plugin: 'loopscope', key: 'openedDiff' } as const, null as OpenedDiff | null)
const expanded = atom({ plugin: 'loopscope', key: 'expanded' } as const, '')
const chatRefusal = atom({ plugin: 'loopscope', key: 'chatRefusal' } as const, '')

// What is running now, for the 1 s timer: only redraw while something moves.
// A running subagent keeps it going through its own steps and tools.
const liveSteps = new Set<string>()
const runningTools = new Set<string>()
const isBusy = () => liveSteps.size + runningTools.size > 0
// The main conversation's cache expiry, so the idle timer knows whether a countdown is on screen.
let cacheExpiresAt: number | undefined
// The last reset still to come among the windows Limits draws, so the idle timer knows their times move. Each drawing
// sets it anew; the timer clears it at each minute's redraw, so with the pane closed it rests after one write.
let limitsLastResetAt: number | undefined

// Bookkeeping never breaks the session: its failures are dropped.
const quiet = (work: Promise<unknown>) => work.catch(() => undefined)

// ── turns ───────────────────────────────────────────────────────────────────

const MAX_TITLE_CHARS = 80
const MIN_COLUMNS_FOR_MODEL = 40
// Hook events that come before the turn they belong to.
const BEFORE_TURN = new Set(['SessionStart', 'UserPromptSubmit'])

/**
 * A turn's title: the prompt's first line that has text, its spaces collapsed. A turn the engine began with a message
 * of its own (an agent's hand-back, a task's notification) opens with a tag: the tag's name stands for it; a slash
 * command, by the command as typed.
 */
export function turnTitle(text: string): string {
  const command = /<command-name>([^<]+)<\/command-name>/.exec(text)?.[1]
  if (command !== undefined) {
    const args = /<command-args>([^<]*)<\/command-args>/.exec(text)?.[1]?.trim()
    return (args ? `${command.trim()} ${args}` : command.trim()).replace(/\s+/g, ' ').slice(0, MAX_TITLE_CHARS)
  }
  const line = text.split('\n').map(part => part.replace(/\s+/g, ' ').trim()).find(part => part !== '') ?? ''
  const tag = /^<([a-z][\w-]*)[^>]*>/i.exec(line)?.[1]
  return tag === undefined ? line.slice(0, MAX_TITLE_CHARS) : `[${tag.replace(/[-_]/g, ' ')}]`
}

/** The main turn last begun, while it runs. */
function runningTurn(a: Activity): TurnRow | undefined {
  const last = a.turns.find(t => t.turn === a.turn)
  return last !== undefined && last.durationMs === undefined ? last : undefined
}

/** The row a nested row sits in: `turn:3/calls/tu-1`, `turn:3/calls`, `turn:3`, then none. */
export const parentPath = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

const withTurn = (a: Activity, turn: number, change: (t: TurnRow) => TurnRow): Activity =>
  a.turns.some(t => t.turn === turn) ? { ...a, turns: a.turns.map(t => (t.turn === turn ? change(t) : t)) } : a

/**
 * Each listed turn's spend: from its start to the next turn's start, the newest to the session's total. The column
 * adds up to the total less the oldest turn's start, which is what `earlier` shows.
 */
function turnCosts(a: Activity): Map<number, number | undefined> {
  return new Map(a.turns.map((t, i) => {
    const end = i + 1 < a.turns.length ? a.turns[i + 1]!.startCostUsd : a.sessionCostUsd
    return [t.turn, end === undefined || t.startCostUsd === undefined ? undefined : Math.max(0, end - t.startCostUsd)]
  }))
}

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

export function hashText(text: string): string {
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
  /** When the first of the repeated calls began. */
  firstAt: number
  /** The turn of its latest call and what repeats (the input or the error): what a notification is keyed on. */
  turn: number
  sameAs: string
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
    stalls.push({
      agentId, tool: last.tool, summary: last.summary, count, error: sameError >= sameCall ? last.error : undefined,
      firstAt: calls[calls.length - count]!.startedAt,
      turn: last.turn,
      sameAs: sameError >= sameCall ? `error:${hashText(last.error!)}` : last.callHash,
    })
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
      for (const [readKey, earlierRead] of reads) if (earlierRead.fileHash === t.fileHash) reads.delete(readKey)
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

const PHASE_OF_CHUNK: Partial<Record<TurnStepChunk['kind'], Phase>> = { thinking: 'thinking', text: 'writing', tool: 'calling' }

type PhaseSpan = { phase: Phase; from: number; to: number }

/**
 * Ends the live step's phase at `at`: thinking counts as think, text and tool calls as write, the rest as the wait.
 * The phase as it went, for its lane.
 */
function closePhase(live: LiveStep, at: number): PhaseSpan {
  const span = { phase: live.phase, from: live.phaseSince, to: at }
  const ms = Math.max(0, at - live.phaseSince)
  if (live.phase === 'thinking') live.thinkMs += ms
  else if (live.phase === 'writing' || live.phase === 'calling') live.writeMs += ms
  live.phaseSince = at
  return span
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

// A request is counted in the turn it began in: its tokens, and for the main thread its time.
function recordStep(a: Activity, row: StepRow, hasUsage: boolean): Activity {
  // With usage or not, as the turn counts it: the footer's totals are the turns' sum.
  const timed = withLoop(recordRequest(a, row, hasUsage), row.agentId, t => ({
    ...t, thinkMs: t.thinkMs + (row.thinkMs ?? 0), writeMs: t.writeMs + (row.writeMs ?? 0),
  }))
  return withTurn(timed, row.turn, t => ({
    ...t,
    requests: t.requests + 1,
    tokensIn: t.tokensIn + (hasUsage ? row.input + row.cacheRead + row.cacheWrite : 0),
    cacheReadTokens: t.cacheReadTokens + (hasUsage ? row.cacheRead : 0),
    tokensOut: t.tokensOut + (hasUsage ? row.output : 0),
    modelMs: t.modelMs + (row.agentId === undefined ? row.durationMs : 0),
    thinkMs: t.thinkMs + (row.agentId === undefined ? row.thinkMs ?? 0 : 0),
    writeMs: t.writeMs + (row.agentId === undefined ? row.writeMs ?? 0 : 0),
  }))
}

// A request with usage counts toward its loop; one cut short (no usage) is listed but adds nothing.
function recordRequest(a: Activity, row: StepRow, hasUsage: boolean): Activity {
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

// A person was asked: not the host, and not auto mode's classifier.
const isPersonAsk = (t: ToolRow) =>
  t.permission?.decision === 'ask' && t.permission.approver === 'person'
  && (t.permission.judge === undefined || t.permission.judge.decision === 'ask')
// A person answered the ask, and the call ran.
const isPersonApproval = (t: ToolRow) => t.ranAt !== undefined && isPersonAsk(t)

// ── lanes ──

const LANE_OF_PHASE: Record<Phase, LaneKind> = { waiting: 'w', thinking: 't', writing: 'o', calling: 'o' }

/** The turn a loop's lane is in: main's in the given one, an agent's in the one it belongs to; none for an unknown agent. */
const laneTurn = (a: Activity, agentId: string | undefined, turn: number): number | undefined =>
  agentId === undefined ? turn : a.agents.find(row => row.agentId === agentId)?.turn

/** A loop's row among a turn's lanes: `main`'s has no id. */
const laneRow = (lanes: TurnLanes, agentId: string | undefined): number => lanes.rows.findIndex(row => row.agentId === agentId)

/**
 * `paint` on a loop's lane, `main`'s up to its turn's end, an agent's past it too: one in the background goes on. The
 * activity as it was when the loop has no lane. It rides the update that counts a request or a call: a lane it cannot
 * paint is left as it was, and the count stands.
 */
function onLane(a: Activity, agentId: string | undefined, turn: number, paint: (lanes: TurnLanes, row: number, bounds: TurnBounds) => TurnLanes): Activity {
  try {
    const inTurn = laneTurn(a, agentId, turn)
    const t = a.turns.find(row => row.turn === inTurn)
    if (t?.lanes === undefined) return a
    const lanes = t.lanes
    const row = laneRow(lanes, agentId)
    if (row < 0) return a
    const bounds = { startedAt: t.startedAt, endsAt: row > 0 || t.durationMs === undefined ? undefined : t.startedAt + t.durationMs }
    return withTurn(a, t.turn, turnRow => ({ ...turnRow, lanes: paint(lanes, row, bounds) }))
  } catch {
    return a
  }
}

/** A request's phases on its loop's lane: the wait, thinking, and writing or a call's input as write. */
const paintRequest = (a: Activity, row: StepRow, spans: readonly PhaseSpan[]): Activity =>
  onLane(a, row.agentId, row.turn, (lanes, i, bounds) =>
    spans.reduce((painted, span) => paintSpan(painted, i, bounds, span.from, span.to, LANE_OF_PHASE[span.phase]), lanes))

/** A call on its loop's lane: a person's ask until it ran (or ended), its run as calling, a failure at its end. */
const paintCall = (a: Activity, t: ToolRow, endedAt: number): Activity =>
  onLane(a, t.agentId, t.turn, (lanes, i, bounds) => {
    const asked = isPersonAsk(t) ? paintSpan(lanes, i, bounds, t.startedAt, t.ranAt ?? endedAt, 'y') : lanes
    const ran = t.ranAt === undefined ? asked : paintSpan(asked, i, bounds, t.ranAt, endedAt, 'c')
    return t.status === 'err' ? markFailure(ran, i, bounds, endedAt) : ran
  })

/** A spawned agent's lane in its turn, among the first: one refused has none, one resumed in its own turn has its lane. */
const withAgentLane = (lanes: TurnLanes, ag: AgentRow): TurnLanes =>
  ag.agentId === undefined || laneRow(lanes, ag.agentId) >= 0 || lanes.rows.length >= 1 + MAX_LANE_AGENTS ? lanes
    : { ...lanes, rows: [...lanes.rows, { agentId: ag.agentId, samples: '' }] }

export function addFriction(f: Friction, t: ToolRow, durationMs: number): Friction {
  if (t.ranAt === undefined) return f
  const waitedMs = t.ranAt - t.startedAt
  const isPerson = isPersonApproval(t)
  const rule = isPerson ? t.suggestedRule : undefined
  return {
    waitedOnPersonMs: f.waitedOnPersonMs + (isPerson && !t.isWaitCounted ? waitedMs : 0),
    ranMs: f.ranMs + Math.max(0, durationMs - waitedMs),
    approvals: rule === undefined ? f.approvals : { ...f.approvals, [rule]: (f.approvals[rule] ?? 0) + 1 },
  }
}

function toolRow(tool: string, args: unknown, id: string, agentId: string | undefined, startedAt: number, turn: number): ToolRow {
  // The call's id rides along: a command that polls is told apart by it (hashCall).
  const input: Record<string, unknown> = { ...(typeof args === 'object' && args !== null ? args : {}), tool, tool_use_id: id }
  const path = input.file_path ?? input.notebook_path
  return {
    id, tool, summary: summarize(input).slice(0, MAX_SUMMARY_CHARS), agentId, turn, startedAt, status: 'run',
    callHash: hashCall(input), suggestedRule: suggestRule(input),
    fileHash: typeof path === 'string' ? hashText(path) : undefined,
  }
}

// Where a call's work went, by the tool's name alone: a shell command is shell whatever it runs, and an MCP server
// named for a browser is browser.
const STATION_OF: Record<string, string> = {
  Read: 'files', Write: 'files', Edit: 'files', NotebookEdit: 'files', Grep: 'files', Glob: 'files', LSP: 'files',
  Bash: 'shell', PowerShell: 'shell', Monitor: 'shell',
  WebFetch: 'web', WebSearch: 'web',
  Agent: 'agents', Workflow: 'agents', SendMessage: 'agents', TaskStop: 'agents',
  Skill: 'skills', ToolSearch: 'skills',
}
const BROWSER_SERVER = /chrome|browser|playwright|puppeteer/i
const STATIONS = ['files', 'shell', 'browser', 'web', 'mcp', 'agents', 'skills', 'other']
export function stationOf(tool: string): string {
  if (!tool.startsWith('mcp__')) return STATION_OF[tool] ?? 'other'
  return BROWSER_SERVER.test(tool.split('__')[1] ?? '') ? 'browser' : 'mcp'
}

const NO_STATION: StationTotals = { calls: 0, failed: 0, ranMs: 0 }
const withStation = (a: Activity, tool: string, change: (s: StationTotals) => StationTotals): Activity => {
  const station = stationOf(tool)
  return { ...a, stations: { ...a.stations, [station]: change(a.stations[station] ?? NO_STATION) } }
}

const addCall = (a: Activity, row: ToolRow): Activity => {
  const counted = row.agentId === undefined ? withStation(a, row.tool, s => ({ ...s, calls: s.calls + 1 })) : a
  return withTurn({ ...counted, tools: [...counted.tools, row].slice(-MAX_TOOLS) }, row.turn, t => ({ ...t, calls: t.calls + 1 }))
}

type ToolEnd = {
  status: 'ok' | 'err' | 'deny'
  /** The engine's own figure for the tool's run, without checks, hooks or a wait for approval. */
  ranMs?: number
  resultChars?: number
  /** The error or the refusal, as the model reads it. */
  text?: string
  /** The error's kind (errorKindOf). */
  kind?: string
  /** An error on the call's input: the tool never ran, whatever its check had said. */
  isInputError?: boolean
}

/** A call's end, as a classic event or its loop's next move told it. A call that already ended stays as it was. */
function endTool(a: Activity, id: string, now: number, end: ToolEnd): Activity {
  const before = a.tools.find(t => t.id === id)
  if (before === undefined || before.status !== 'run') return a
  runningTools.delete(id) // the same on a second run of this update
  const durationMs = now - before.startedAt
  const ranAt = end.isInputError ? undefined : end.ranMs === undefined ? before.ranAt : Math.max(before.startedAt, now - end.ranMs)
  // An error on a call that never ran, after a verdict other than allow, is a refusal.
  const isRefusal = end.status === 'err' && ranAt === undefined
    && before.permission !== undefined && before.permission.decision !== 'allow'
  const status = isRefusal ? 'deny' : end.status
  const done: ToolRow = {
    ...before, status, ranAt, durationMs, resultChars: end.resultChars,
    denied: status === 'deny' ? end.text : undefined,
    error: status === 'err' ? end.text : undefined,
    errorKind: status === 'err' ? end.kind : undefined,
  }
  // A station's failures, as `outcomes` counts them: whether or not the run's time is known.
  const counted = before.agentId === undefined && status === 'err' ? withStation(a, before.tool, s => ({ ...s, failed: s.failed + 1 })) : a
  const ended = paintCall(withLoop(
    { ...changeTool(counted, id, () => done), friction: addFriction(a.friction, done, durationMs), outcomes: { ...a.outcomes, [status]: a.outcomes[status] + 1 } },
    before.agentId,
    t => ({ ...t, tools: t.tools + 1, toolErrors: t.toolErrors + (status === 'err' ? 1 : 0) }),
  ), done, now)
  // The main thread's time split: a subagent's own calls count inside its Agent call.
  if (before.agentId !== undefined || ranAt === undefined) return ended
  const waitedMs = ranAt - before.startedAt
  const ranMs = Math.max(0, durationMs - waitedMs)
  const ran = withStation(ended, before.tool, s => ({ ...s, ranMs: s.ranMs + ranMs }))
  return withTurn(withLoop(ran, undefined, t => ({ ...t, toolsMs: t.toolsMs + ranMs })), before.turn, t => ({
    ...t,
    toolsMs: t.toolsMs + ranMs,
    youMs: t.youMs + (isPersonApproval(done) && !done.isWaitCounted ? waitedMs : 0),
  }))
}

const openAsks = (a: Activity) =>
  a.tools.filter(t => t.status === 'run' && t.permission?.decision === 'ask' && t.ranAt === undefined)
// The call a permission prompt is about: the newest one asked and not yet answered.
const openAsk = (a: Activity) => openAsks(a).pop()

// Every ask open across a wait is counted through the wait alone; whether one of them is the main thread's. An ask
// already counted had its prompt: an approved call still running stays open (no ranAt until it ends), and is not it.
// A wait that opens on no new ask is taken as the main thread's.
function markAsks(a: Activity, isOpening: boolean): { marked: Activity; hasMainAsk: boolean } {
  const asks = openAsks(a).filter(t => !t.isWaitCounted)
  const ids = new Set(asks.map(t => t.id))
  return {
    marked: asks.length === 0 ? a : { ...a, tools: a.tools.map(t => (ids.has(t.id) ? { ...t, isWaitCounted: true } : t)) },
    hasMainAsk: asks.some(t => t.agentId === undefined) || (isOpening && asks.length === 0),
  }
}

/**
 * The session waits on a permission prompt, or stops waiting: the wait, timed exactly, goes to the person's total and,
 * when a main-thread call was among those asked, to the running turn's `you`. Prompts that overlap are one wait, and
 * the calls asked are marked so their own figures are not added again.
 */
function trackWaiting(a: Activity, isPermissionWait: boolean, now: number): Activity {
  if (isPermissionWait) {
    if (a.waiting !== undefined) return a
    const { marked, hasMainAsk } = markAsks(a, true)
    return { ...marked, waiting: { since: now, hasMainAsk } }
  }
  if (a.waiting === undefined) return a
  const waitedMs = Math.max(0, now - a.waiting.since)
  const { marked, hasMainAsk } = markAsks(a, false)
  const counted: Activity = {
    ...marked,
    waiting: undefined,
    friction: { ...marked.friction, waitedOnPersonMs: marked.friction.waitedOnPersonMs + waitedMs },
  }
  const turn = runningTurn(counted)
  const isMain = hasMainAsk || a.waiting.hasMainAsk === true
  return turn !== undefined && isMain ? withTurn(counted, turn.turn, t => ({ ...t, youMs: t.youMs + waitedMs })) : counted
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
  source?: string
  session_title?: string
  cwd?: string
  tool_calls?: readonly { tool_name: string; tool_input: unknown; tool_use_id: string; tool_response?: unknown }[]
}

const sizeOf = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value) ?? '').length

function toolEndOf(e: ClassicEvent): ToolEnd | undefined {
  if (e.hook_event_name === 'PostToolUse') return { status: 'ok', ranMs: e.duration_ms, resultChars: sizeOf(e.tool_response) }
  if (e.hook_event_name === 'PostToolUseFailure') {
    return { status: 'err', ranMs: e.duration_ms, resultChars: sizeOf(e.error), text: firstSentence(String(e.error)), kind: errorKindOf(String(e.error)) }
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
    if (BEFORE_TURN.has(e.hook_event_name) && e.agent_id === undefined) {
      sessionName = e.session_title === undefined ? undefined : printable(e.session_title)
    }
    const end = toolEndOf(e)
    const id = e.tool_use_id
    if (end !== undefined && id !== undefined) {
      await update($, activity, a => {
        // A call no check announced (a mod's own, one sent straight to its server) is listed from its end.
        const row = toolRow(e.tool_name ?? '?', e.tool_input, id, e.agent_id, now - (e.duration_ms ?? 0), a.turn)
        const known = a.tools.some(t => t.id === id) ? a : addCall(a, row)
        return endTool(known, id, now, end)
      })
      await notifyNew($)
      startedAt = await $.clock.now()
    }
    // An input error (a string not found, an edit that changes nothing) has no check and no end of its own: the batch
    // alone tells of it, as a text that starts with the tag. A call that already ended stays as it was (endTool).
    const inputErrors = (e.tool_calls ?? []).flatMap(call => {
      const text = inputErrorOf(call.tool_response)
      return text === undefined ? [] : [{ call, text }]
    })
    if (inputErrors.length > 0) {
      await update($, activity, a => inputErrors.reduce((changed, { call, text }) => {
        const callId = call.tool_use_id
        const listed = changed.tools.some(t => t.id === callId) ? changed : addCall(changed, toolRow(call.tool_name, call.tool_input, callId, e.agent_id, now, changed.turn))
        return endTool(listed, callId, now, {
          status: 'err', resultChars: sizeOf(call.tool_response), text: firstSentence(text), kind: errorKindOf(text), isInputError: true,
        })
      }, a))
      await notifyNew($)
      startedAt = await $.clock.now()
    }
    // A batch of calls is back: what they wrote is on disk. git is asked only where a call that may have written ran,
    // and not awaited: the loop's next request waits for this hook.
    if (e.hook_event_name === 'PostToolBatch') {
      const mayHaveWritten = (e.tool_calls ?? []).filter(call => !readOnlyCalls.delete(call.tool_use_id))
      const folders = mayHaveWritten.flatMap(call => foldersWritten(call.tool_input, e.cwd ?? startFolder, homeFolder, repositoryOf.values()))
      if (folders.length > 0) void quiet(readFiles($, folders))
    }
    // An interrupt ends the main conversation's turn: who did it, and why, mark the turn.
    if (e.hook_event_name === 'Interrupt') {
      const stoppedBy = e.source as TurnRow['stoppedBy']
      const stopReason = e.reason as TurnRow['stopReason']
      await update($, activity, a => withTurn(a, a.turn, t => ({ ...t, stoppedBy, stopReason })))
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
          const errored = turnError === undefined ? a : withTurn(a, a.turn, t => ({ ...t, error: turnError }))
          if (!hasRun) return errored
          const turn = runningTurn(a) !== undefined || !BEFORE_TURN.has(e.hook_event_name) ? a.turn : a.turn + 1
          const found = a.hooks.find(hook => hook.turn === turn && hook.event === e.hook_event_name)
            ?? { turn, event: e.hook_event_name, runs: 0, ms: 0, maxMs: 0, injectedChars: 0, blocks: 0 }
          const counted = {
            ...found, runs: found.runs + 1, ms: found.ms + ms, maxMs: Math.max(found.maxMs, ms),
            injectedChars: found.injectedChars + injectedChars, blocks: found.blocks + blocks,
          }
          const hooks = [...a.hooks.filter(hook => hook !== found && hook.turn > a.turn - MAX_TURNS), counted]
          return e.agent_id === undefined
            ? withTurn({ ...errored, hooks }, turn, t => ({ ...t, hooksMs: t.hooksMs + ms }))
            : { ...errored, hooks }
        })
      }
    }
  } catch {}
  return answered
}

const FINISHED_TASK: { [taskStatus: string]: AgentRow['status'] | undefined } = { completed: 'completed', failed: 'failed', killed: 'stopped' }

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
      const finished = FINISHED_TASK[info.taskStatus]
      const isEnding = ag.status === 'run' && finished !== undefined
      return {
        ...ag,
        costUsd: info.cost?.usd ?? ag.costUsd,
        hasRow: info.hasRow,
        tokens: info.tokenCount,
        ...(isEnding ? { status: finished, durationMs: now - ag.startedAt } : {}),
      }
    }),
  }))
  await notifyNew($)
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
  // A figure already known at turn.start stands: this answer may come after the turn's first spend.
  await update($, activity, a => (a.turn === turn
    ? withTurn({ ...a, sessionCostUsd: Math.max(a.sessionCostUsd ?? 0, usd) }, turn, t => ({ ...t, startCostUsd: t.startCostUsd ?? usd }))
    : a))
}

// The engine's local estimate of what fills the context: no token-count requests.
async function refreshCategories($: EngineInterface) {
  const usage = await $.session.usage({ breakdown: 'summary' })
  const breakdown = usage.context.breakdown
  const used = (breakdown?.categories ?? []).filter(category => category.kind === 'used' && category.tokens > 0)
  const more: Partial<ContextState> = {
    baselineTokens: used.reduce((n, c) => n + (c.id === 'messages' || c.isDeferred ? 0 : c.tokens), 0),
    sources: contextSources(breakdown),
    compactAt: breakdown?.isAutoCompactEnabled ? breakdown.autoCompactThreshold : undefined,
  }
  await update($, activity, a => ({ ...a, context: a.context && { ...a.context, ...more } }))
}

// ── text ────────────────────────────────────────────────────────────────────

export const k = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k`
  : n >= 1e3 ? `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}k` : `${n}`
// Rounded before it is split, so 119.6 s reads 2m0s and not 1m60s; from an hour, in hours and minutes.
export function secs(ms: number): string {
  if (ms < 9_950) return `${(ms / 1000).toFixed(1)}s`
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60}s`
  const m = Math.round(s / 60)
  return `${Math.floor(m / 60)}h${m % 60}m`
}
const countdown = (ms: number) => (ms >= 120_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.ceil(ms / 1000)}s`)
const span = (ms: number) =>
  ms >= 86_400_000 ? `${Math.floor(ms / 86_400_000)}d`
  : ms >= 3_600_000 ? `${Math.floor(ms / 3_600_000)}h${Math.floor((ms % 3_600_000) / 60_000)}m`
  : ms >= 60_000 ? `${Math.floor(ms / 60_000)}m`
  : '<1m'
const usd = (n: number) =>
  n > 0 && n < 0.0005 ? '<$0.001' : `~$${n >= 10 ? n.toFixed(1) : n >= 0.1 || n === 0 ? n.toFixed(2) : n.toFixed(3)}`

/**
 * How the session is paid for. Plan windows mean a subscription, for the rest of the session: a later empty reading
 * cannot bring dollars back. A spend window alone means a gateway; no window once a response is in, an API key.
 */
export function billingOf(previous: Billing, rateLimits: readonly { kind: string }[], hasResponded: boolean): Billing {
  if (previous === 'plan') return 'plan'
  const kinds = new Set(rateLimits.map(limit => limit.kind))
  if (kinds.has('five_hour') || kinds.has('seven_day')) return 'plan'
  if (kinds.has('spend_limit')) return 'gateway'
  return rateLimits.length === 0 && hasResponded ? 'api' : previous
}

/** A spend in the unit the session is billed in: dollars with a key, tokens on a plan, nothing until that is known. */
export function spendText(billing: Billing, usdAmount: number | undefined, tokensIn: number, tokensOut: number): string {
  if (billing === 'plan') return `${k(tokensIn)} in · ${k(tokensOut)} out`
  if (billing === 'unknown') return ''
  return usdAmount === undefined ? '?' : usd(usdAmount)
}

/** On a plan, the engine's dollar estimate is no charge: said so wherever it shows. */
export const listPriceDetail = (usdAmount: number | undefined) =>
  usdAmount === undefined ? '?' : `${usd(usdAmount).replace(/^~/, '≈')} at API list price, not billed`

const isBilledInDollars = (billing: Billing) => billing === 'api' || billing === 'gateway'
const tokensIn = (s: { input: number, cacheRead: number, cacheWrite: number }) => s.input + s.cacheRead + s.cacheWrite

const firstSentence = (text: string) => (text.split(/(?<=\.)\s/)[0] ?? text).replace(/\s+/g, ' ')
const shortModel = (model: string) => model.replace(/^claude-/, '').replace(/-\d{8}$/, '')
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0)
const heat = (percent: number) => (percent >= 80 ? 'error' : percent >= 60 ? 'warning' : 'success')

// Terminal cells: wide East Asian characters and emoji take two, combining marks none.
const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u
const ZERO_WIDTH = /[\u0300-\u036f\u200b-\u200f\ufe00-\ufe0f]/u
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

// Cut to at most `max` cells, keeping the end behind an ellipsis: a path's last parts say which file it is.
function cutStart(text: string, max: number): string {
  if (cells(text) <= max) return text
  let out = ''
  let used = 0
  for (const ch of [...text].reverse()) {
    const width = charCells(ch)
    if (used + width > max - 1) break
    out = ch + out
    used += width
  }
  return '…' + out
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


// ── lines of colored segments ───────────────────────────────────────────────

type Style = { color?: string; dim?: boolean; bold?: boolean; inverse?: boolean }
/** A run of text in one style. */
type Seg = Style & { text: string }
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

/** Whether a title line has room for its right part beside the title. */
function fitsTitle(title: string, right: Line, width: number, isFramed: boolean): boolean {
  const room = width - (isFramed ? cells('╭─ ') + cells('──') : cells('─ ') + cells('─')) - 1
  return lineCells(fit([seg(title)], room)) + lineCells(right) + 2 <= room
}

// A box's top line, or a title rule: the title, a fill of ─, the right part, which goes first when the line is too
// narrow.
function titleLine(title: string, right: Line, width: number, isFramed: boolean): Line {
  const [start, end] = isFramed ? ['╭─ ', '──'] : ['─ ', '─']
  const room = width - cells(start) - 1 - cells(end)
  const name = fit([seg(title, { bold: true, color: 'claude' })], room)
  const isRightShown = right.length > 0 && fitsTitle(title, right, width, isFramed)
  const rightPart = isRightShown ? [dim(' '), ...right, dim(' ')] : []
  return [dim(start), ...name, dim(` ${'─'.repeat(room - lineCells(name) - lineCells(rightPart))}`), ...rightPart, dim(end)]
}

// A box's bottom line; where the box has something to say under its rows, that alone, with no line after it.
function closingLine(text: Line | undefined, width: number): Line {
  if (text === undefined) return [dim(`╰${'─'.repeat(width - 1)}`)]
  const line = fit([dim('╰─ '), ...text], width)
  return [...line, seg(' '.repeat(width - lineCells(line)))]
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
  /** The path a press opens, when it is not the row's own key: an item shown in Turns. */
  target?: string
  /** The path a press of the open row goes back to, when no row has its parent's: a turn's agent. */
  closedTo?: string
  /** A press opens rows under it rather than details. */
  opens?: boolean
  line: Line
  right?: Line
  notes?: Line[]
  details?: Line[]
  /** The tool call whose row in the transcript a press of this row brings into view. */
  transcriptId?: string
  /** The file whose changes a press of this row shows in the diff pane. */
  diffOf?: { root: string; file: FileRow }
  /** The agent whose transcript a press of this row shows in the main view. */
  viewAgentId?: string
}

type Section = {
  title: string
  topRight?: Line
  /** What the box says on its bottom line. */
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

const RATE_LIMIT_NAMES: Record<string, string> = { five_hour: '5h', seven_day: '7d', spend_limit: 'spend' }

function tokensPerSecond(s: StepRow): number | undefined {
  // Generation time leaves out the wait for the first token and the time the API spent running server tools.
  const serverMs = s.serverTools.reduce((sum, t) => sum + (t.durationMs ?? 0), 0)
  const generatingMs = s.durationMs - (s.ttftMs ?? 0) - serverMs
  return generatingMs > 0 && s.output > 0 ? Math.round(s.output / (generatingMs / 1000)) : undefined
}
const promptOf = (s: { input: number; cacheRead: number; cacheWrite: number }) => s.input + s.cacheRead + s.cacheWrite

/** Why a tool call ran or did not, in a few words. */
function toolNote(t: ToolRow): Seg | undefined {
  const p = t.permission
  const auto = p?.judge && p.judge.decision !== 'ask' ? p.judge : undefined
  if (t.status === 'deny') {
    if (auto) return seg(`auto mode refused${auto.reason ? `: ${auto.reason}` : ''}`, { color: 'error' })
    if (p?.decision === 'ask') return seg(`refused when asked${p.reason ? `: ${p.reason}` : ''}`, { color: 'error' })
    return seg(p?.source ? `blocked by ${p.source}` : `blocked${t.denied ? `: ${t.denied}` : ''}`, { color: 'error' })
  }
  if (t.status === 'err' && t.error) return seg(t.error, { color: 'error' })
  if (p === undefined || (p.decision === 'allow' && auto === undefined)) return undefined
  // A call still waiting on its answer is Now's to show.
  if (t.ranAt === undefined) return undefined
  const waited = secs(t.ranAt - t.startedAt)
  // The classifier's stock phrase for a call it let through says no more than "ok".
  const autoReason = isStockReason(auto?.reason) ? 'ok' : auto?.reason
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
    ...chatDetail(chatRefusal),
  ].filter((line): line is Line => Array.isArray(line))
}

type View = {
  a: Activity
  now: number
  width: number
  isFramed: boolean
  isRoomy: boolean
  /**
   * When Limits is drawn: whatever its windows say (the roomiest layout, with the footer off), while a window fills
   * early or is reached, or not at all (the last layout, where it does not fit).
   */
  limitsWhen: 'always' | 'filling' | 'never'
  who: (agentId?: string) => string
  agentById: Map<string, AgentRow>
  stalls: Stall[]
  churn: Churn[]
  /** The key of the row shown with its details; empty for none. */
  open: string
  /** The station of Now the open path is in: listed in every pass, so its call ending never moves the layout. */
  stationKept?: string
  /** Why the conversation did not move to the tool call last pressed; empty when it moved. */
  chatRefusal: string
  /** The footer shows the session's glance values: the pane leaves them out. */
  isFooterOn: boolean
  limits: AgentLimits
  /** Every active session of this machine, the most pressing first; empty while this is the only one. */
  sessions: PeerRow[]
  ownSessionId?: string
}

// Stalls of loops still at work: the main thread while a turn runs, a subagent while it runs.
// Whether each agent's row under the prompt is hidden, as its last AgentRow render said: the person's settings can
// hide a row the engine still holds. Kept in memory; a reload asks every row again.
const hiddenAgentRows = new Map<string, boolean>()

// An agent is shown live in Now only where Claude Code draws no row of its own for it.
const hasVisibleRow = (ag: AgentRow | undefined) =>
  ag?.agentId !== undefined && ag.hasRow === true && hiddenAgentRows.get(ag.agentId) !== true

const MAX_ROW_CALL_CHARS = 40
// An agent's call shows how long it has run once it has run this long.
const ROW_CALL_SHOWN_AFTER_MS = 60_000

// The engine shows an agent's transcript in the main view only for one its tasks list holds: one with a row.
const viewableAgent = (ag: AgentRow | undefined) => (ag?.hasRow === true ? ag.agentId : undefined)
const chatDetail = (chatRefusal: string) => (chatRefusal === '' ? [] : [detail('chat', `not moved: ${chatRefusal}`)])
const MAX_NOTIFIED = 50

/** The per-agent limits the person set: 0 is off. */
export type AgentLimits = { usd: number; tokens: number }
const NO_LIMITS: AgentLimits = { usd: 0, tokens: 0 }

/** An agent past its limit, in the unit the session is billed in: tokens as its row counts them on a plan, dollars with a key. */
export function overLimit(a: Pick<Activity, 'billing'>, ag: AgentRow, limits: AgentLimits): boolean {
  if (a.billing === 'plan') return limits.tokens > 0 && (ag.tokens ?? 0) > limits.tokens
  if (isBilledInDollars(a.billing)) return limits.usd > 0 && (ag.costUsd ?? 0) > limits.usd
  return false
}

const agentSpend = (a: Activity, ag: AgentRow) =>
  a.billing === 'plan' ? (ag.tokens === undefined ? '' : `${k(ag.tokens)} tokens`) : ag.costUsd === undefined ? '' : usd(ag.costUsd)

const nameOf = (a: Activity, agentId?: string) =>
  agentId === undefined ? 'main' : (a.agents.find(ag => ag.agentId === agentId)?.type ?? agentId.slice(0, 6))

/** Running agents past their limit. */
const agentsOverLimit = (a: Activity, limits: AgentLimits) =>
  a.agents.filter(ag => ag.status === 'run' && ag.agentId !== undefined && overLimit(a, ag, limits))

// Set by register from the person's options; module functions that end calls or read agents read it.
let notifySettings = { isOn: false, limits: NO_LIMITS }

/** A stuck loop or an agent past its limit, notified once each: the key is claimed in the same write. */
async function notifyNew($: EngineInterface) {
  if (!notifySettings.isOn) return
  let due: { key: string; text: string }[] = []
  await update($, activity, a => {
    const candidates = [
      ...activeStalls(a).map(stall => ({
        // not firstAt: the session keeps 120 calls, and a long stall's first repeats leave
        key: `stall:${stall.agentId ?? 'main'}:${stall.turn}:${stall.sameAs}`,
        text: `${nameOf(a, stall.agentId)} is stuck: ${stall.tool} ${stall.summary} ×${stall.count}`,
      })),
      ...agentsOverLimit(a, notifySettings.limits).map(ag => ({
        key: `limit:${ag.agentId}`, text: `${ag.type} passed its limit: ${agentSpend(a, ag)}`,
      })),
    ]
    due = candidates.filter(n => !a.notified.includes(n.key))
    return due.length === 0 ? a : { ...a, notified: [...a.notified, ...due.map(n => n.key)].slice(-MAX_NOTIFIED) }
  })
  // Not awaited: the person's Notification hooks run first, and the event that set it off must not wait on them.
  // One they deny rejects alone.
  for (const n of due) void quiet($.ui.notify(n.text, { title: 'loopscope', key: n.key }))
}

/** What loopscope adds to the engine's label on an agent's row: its open call, its stuck mark, its spend in dollars. */
export function agentRowLabel(a: Activity, agentId: string, engineLabel: string, now: number, limits: AgentLimits = NO_LIMITS): string {
  const open = a.tools.filter(t => t.agentId === agentId && t.status === 'run').pop()
  const callText = open && `${open.tool.replace(/^mcp__/, '')} ${open.summary}`
  const cut = callText && (cells(callText) > MAX_ROW_CALL_CHARS ? cutTo(callText, MAX_ROW_CALL_CHARS) : callText)
  // From a minute, in minutes: the label changes at most once a minute.
  const runMs = open === undefined ? 0 : now - open.startedAt
  const call = cut && (runMs >= ROW_CALL_SHOWN_AFTER_MS ? `${cut} for ${span(runMs)}` : cut)
  const stall = activeStalls(a).find(s => s.agentId === agentId)
  const ag = a.agents.find(x => x.agentId === agentId)
  return [
    engineLabel,
    call,
    stall && `▲ stuck ×${stall.count}`,
    ag !== undefined && overLimit(a, ag, limits) && '▲ over limit',
    ag?.costUsd !== undefined && isBilledInDollars(a.billing) && usd(ag.costUsd),
  ].filter(part => typeof part === 'string' && part !== '').join(' · ')
}

function activeStalls(a: Activity): Stall[] {
  const turn = runningTurn(a)
  const isTurnRunning = turn !== undefined
  const agentById = new Map(a.agents.filter(ag => ag.agentId).map(ag => [ag.agentId!, ag]))
  // A main-thread stall is counted within its turn: the next prompt starts clean.
  return findStalls(a.tools.filter(t => t.agentId !== undefined || t.turn === turn?.turn)).filter(stall => {
    if (stall.agentId === undefined) return isTurnRunning
    const agent = agentById.get(stall.agentId)
    return agent ? agent.status === 'run' : isTurnRunning
  })
}

const stallText = (stall: Stall, who: (agentId?: string) => string) =>
  `stuck ${stall.agentId === undefined ? '' : `${who(stall.agentId)} `}${stall.tool} ${stall.summary}`.trimEnd() + ` ×${stall.count}`

const phaseText = (l: LiveStep) =>
  l.phase === 'thinking' ? `thinking ${k(l.thinkingChars)}`
  : l.phase === 'writing' ? `writing ${k(l.textChars)}`
  : l.phase === 'calling' ? `calling ${l.tool ?? '?'}`
  : 'waiting'

// A call as its station's row names it: an MCP tool by its server and its own name, a browser's by its own alone.
function callText(t: ToolRow): string {
  const name = !t.tool.startsWith('mcp__') ? t.tool
    : stationOf(t.tool) === 'browser' ? t.tool.split('__').pop()!
    : t.tool.slice('mcp__'.length).replace('__', ' ')
  return `${name} ${t.summary}`.trimEnd()
}

export type SessionState = { label: string; color: string; phaseSince?: number; waitingFor?: string }

/**
 * What the session does now, the most pressing first: anything waiting on you, a stuck loop, the main thread's calls
 * running, then its model's phase; with no turn running, subagents still at work. Idle only when none of these holds.
 */
export function sessionState(a: Activity, stalls: readonly Stall[]): SessionState {
  if (a.personWait !== undefined) return { label: 'WAITING ON YOU', color: 'warning', waitingFor: a.personWait.waitingFor }
  if (a.waiting !== undefined) return { label: 'WAITING ON YOU', color: 'warning', waitingFor: 'permission prompt' }
  const stall = stalls[0]
  if (stall !== undefined) return { label: `STUCK ×${stall.count}`, color: 'error' }
  const calls = a.tools.filter(t => t.status === 'run' && t.agentId === undefined).length
  if (calls > 0) return { label: calls > 1 ? `CALLING ×${calls}` : 'CALLING', color: 'suggestion' }
  const step = a.live.filter(l => l.agentId === undefined).pop()
  if (step !== undefined) {
    const phaseSince = step.phaseSince
    // Writing a tool call is output too.
    return step.phase === 'thinking' ? { label: 'THINKING', color: 'claude', phaseSince }
      : step.phase === 'waiting' ? { label: 'WAITING', color: 'permission', phaseSince }
      : { label: 'WRITING', color: 'success', phaseSince }
  }
  if (runningTurn(a) !== undefined) return { label: 'WAITING', color: 'permission' }
  // Only while the engine says busy: an agent whose end went unheard would hold the state forever.
  const agents = a.engineStatus === 'busy' ? a.agents.filter(ag => ag.status === 'run').length : 0
  return agents > 0 ? { label: `AGENTS ×${agents}`, color: 'merged' } : { label: 'IDLE', color: 'inactive' }
}

/**
 * The pane's first line: the session's state, how long the model has been in its phase, and the last turn. Idle
 * carries no time: the timer rests while nothing runs, and a time would stand still.
 */
function stateLine(a: Activity, now: number, state: SessionState): { left: Line; right: Line } {
  const last = a.turns[a.turns.length - 1]
  return {
    left: [
      seg(` ${state.label} `, { color: state.color, inverse: true, bold: true }),
      ...(state.phaseSince === undefined ? [] : [seg(` ${secs(now - state.phaseSince)}`, { color: state.color })]),
    ],
    right: last === undefined ? [] : [dim(`turn ${last.turn} · ${secs(last.durationMs ?? now - last.startedAt)}`)],
  }
}

const NAME_CELLS = 8
// Narrower than this, a station's row leaves out its count: the call says more.
const MIN_COLUMNS_FOR_COUNT = 50

// From MIN_COLUMNS_FOR_COUNT, each station's last calls before its count, a cell each.
const STRIP_CELLS = 5
const OUTCOME_MARKS: Record<'ok' | 'err' | 'deny', Seg> = { ok: seg('▪', { color: 'success' }), err: seg('✗', { color: 'error' }), deny: seg('⊘', { color: 'error' }) }

/**
 * What runs now, station by station: you while a prompt waits on your answer, the main thread's model, then where its
 * calls went. What to look at sits under the station it concerns. A roomy pane lists every station used; a tighter
 * one, those at work or with something under them.
 */
function nowSection(v: View, itemRoom = Infinity): Section | undefined {
  const { a, now } = v
  const turn = runningTurn(a)
  const cap = v.isRoomy ? 4 : v.isFramed ? 2 : 1
  const warning = { color: 'warning' }
  const under = new Map<string, Row[]>()
  const putUnder = (station: string, row: Row) => under.set(station, [...(under.get(station) ?? []), row])
  // The call a prompt asks about is yours until it is answered.
  const asked = a.waiting === undefined ? undefined : openAsk(a)
  // Narrower than this, the model would cut the phase short: the phase says more. The footer shows it when on.
  const modelName = (model: string | undefined) =>
    model !== undefined && !v.isFooterOn && v.width >= MIN_COLUMNS_FOR_MODEL ? [dim(`${shortModel(model)}  `)] : []

  // Agents Claude Code draws no row for are live under agents; the call a prompt asks about is the you row's.
  const agentIds = new Set<string>()
  for (const l of a.live) if (l.agentId !== undefined) agentIds.add(l.agentId)
  for (const t of a.tools) if (t.status === 'run' && t.agentId !== undefined) agentIds.add(t.agentId)
  const agentRows: Row[] = []
  for (const agentId of agentIds) {
    if (hasVisibleRow(v.agentById.get(agentId))) continue
    const step = a.live.filter(l => l.agentId === agentId).pop()
    const call = a.tools.filter(t => t.status === 'run' && t.agentId === agentId && t !== asked).pop()
    if (step === undefined && call === undefined) continue
    const model = step?.model ?? a.steps.filter(s => s.agentId === agentId).pop()?.model
    agentRows.push({
      line: [seg('⟳ ', warning), seg(`${v.who(agentId)}  `), ...modelName(model), seg(step ? phaseText(step) : `calling ${call!.tool} ${call!.summary}`)],
      right: [seg(secs(now - (step?.startedAt ?? call!.startedAt)))],
    })
  }
  for (const row of agentRows.slice(0, cap)) putUnder('agents', row)

  v.stalls.slice(0, 2).forEach((stall, i) => {
    const since = a.steps.filter(s => s.agentId === stall.agentId && s.startedAt >= stall.firstAt)
    const spent = since.length === 0 ? '' : spendText(
      a.billing,
      since.some(s => s.costUsd === undefined) ? undefined : since.reduce((n, s) => n + s.costUsd!, 0),
      since.reduce((n, s) => n + tokensIn(s), 0),
      since.reduce((n, s) => n + s.output, 0),
    )
    putUnder(stall.agentId === undefined ? stationOf(stall.tool) : 'agents', {
      key: `stall:${i}`,
      line: [seg('▲ stuck', warning), seg(`  ${v.who(stall.agentId)}  `), seg(`${stall.tool} ${stall.summary}`)],
      right: [
        seg(`×${stall.count}`, warning),
        ...(spent === '' ? [] : [dim(`  ${spent}`)]),
        seg(`  ${secs(now - stall.firstAt)}`),
      ],
      details: [
        detail('agent', v.who(stall.agentId)),
        detail('call', `${stall.tool} ${stall.summary}`),
        stall.error === undefined ? detail('repeats', `the same input ${stall.count}× in a row`) : detail('error', stall.error),
        ...(stall.agentId === undefined ? [] : chatDetail(v.chatRefusal)),
      ],
      viewAgentId: stall.agentId === undefined ? undefined : viewableAgent(v.agentById.get(stall.agentId)),
    })
  })

  for (const ag of agentsOverLimit(a, v.limits)) {
    putUnder('agents', {
      key: `limit:${ag.agentId}`,
      line: [seg('▲ ', warning), seg(`${ag.type} over limit`), dim(`  ${ag.description}`)],
      right: [seg(agentSpend(a, ag))],
      details: chatDetail(v.chatRefusal),
      viewAgentId: viewableAgent(ag),
    })
  }

  const cache = a.cache
  if (cache !== undefined && !v.isFooterOn) {
    const left = cache.expiresAt === undefined ? 0 : cache.expiresAt - now
    const causes = cache.lastMissCauses?.length ? [detail('miss', cache.lastMissCauses.join(', '))] : []
    const atStake = a.context?.tokens === undefined ? [] : [dim(` · ${k(a.context.tokens)} at stake`)]
    if (left <= 0) {
      const rewrite = cache.recacheTokens ? [dim(` · next rewrites ${k(cache.recacheTokens)}`)] : []
      putUnder('model', { key: 'cache', line: [seg('▲ cache cold', warning), ...rewrite], details: causes })
    } else if (left < WARM_CACHE_SHOWN_MS) {
      putUnder('model', {
        key: 'cache',
        line: [seg('● ', { color: left < 60_000 ? 'warning' : 'success' }), seg(`cache ${countdown(left)} left`), ...atStake],
        details: causes,
      })
    }
  }

  // What happened in this turn: it stays until the turn ends, then lives in the turn's details.
  const events: { station: string; row: Row }[] = []
  if (turn !== undefined) {
    for (const s of a.steps.filter(s => s.turn === turn.turn).reverse()) {
      const station = s.agentId === undefined ? 'model' : 'agents'
      const where = dim(`  ${v.who(s.agentId)} req ${s.reqNo}`)
      const pointer = (kind: string) => ({ key: `now:${kind}:${s.key}`, target: `turn:${turn.turn}/requests/${s.key}` })
      if (s.stop === NO_RESPONSE) events.push({ station, row: { ...pointer('none'), line: [seg('✗ no response', { color: 'error' }), where] } })
      if (s.askedModel !== undefined) {
        events.push({ station, row: { ...pointer('fallback'), line: [seg('▲ fallback', warning), where], right: [dim(`${shortModel(s.model)} for ${shortModel(s.askedModel)}`)] } })
      }
      if (s.typicalTtftMs !== undefined && s.ttftMs !== undefined) {
        events.push({ station, row: { ...pointer('slow'), line: [seg('▲ slow start', warning), where], right: [dim(`${secs(s.ttftMs)} · typical ${secs(s.typicalTtftMs)}`)] } })
      }
      if (s.cacheMissTokens !== undefined && !s.isAfterCompaction) {
        events.push({ station, row: { ...pointer('rewrote'), line: [seg(`▲ rewrote ${k(s.cacheMissTokens)}`, warning), where] } })
      }
    }
    for (const hook of a.hooks.filter(hook => hook.turn === turn.turn && hook.maxMs >= SLOW_HOOK_MS)) {
      events.push({ station: 'hooks', row: { key: `now:hook:${hook.event}`, target: `turn:${turn.turn}/hooks`, line: [seg('▲ slow hook', warning), dim(`  ${hook.event}`)], right: [seg(secs(hook.maxMs))] } })
    }
    for (const c of v.churn) {
      events.push({
        station: c.agentId === undefined ? 'files' : 'agents',
        row: {
          line: [
            seg('↻ ', warning),
            seg(`${c.kind === 'edited' ? 're-edited' : 're-read'} ${c.count}×  `),
            dim(`${c.agentId === undefined ? '' : `${v.who(c.agentId)}: `}${c.summary}`),
          ],
        },
      })
    }
  }
  for (const { station, row } of events.slice(0, cap)) putUnder(station, row)

  const rows: Row[] = []
  const hasCount = v.width >= MIN_COLUMNS_FOR_COUNT
  // The right part: the station's last calls, its count and its time; padded to keep their columns. Without the count
  // the time stands flush right alone.
  const rightOf = (strip: Line, count: number | undefined, time: string, isAtWork: boolean): Line => hasCount
    ? [seg(' '.repeat(STRIP_CELLS - lineCells(strip))), ...strip, dim((count === undefined ? '' : String(count)).padStart(4)), isAtWork ? seg(time.padStart(7)) : dim(time.padStart(7))]
    : [isAtWork ? seg(time) : dim(time)]
  const stationRow = (glyph: Seg, name: string, text: Line, strip: Line, count: number | undefined, time: string, isAtWork: boolean): Row => ({
    line: [glyph, seg(` ${name.padEnd(NAME_CELLS)}`), ...text],
    right: rightOf(strip, count, time, isAtWork),
  })
  // What sits under a station is indented, so it reads as that station's; an open station's rows come first.
  const add = (station: string, row: Row, isAtWork: boolean, isUsed: boolean, opened: Row[] = []) => {
    const beneath = under.get(station) ?? []
    if (!isAtWork && beneath.length === 0 && !(v.isRoomy && isUsed) && station !== v.stationKept) return
    rows.push(row, ...opened, ...beneath.map(r => ({ ...r, line: [seg('  '), ...r.line] })))
  }

  if (a.waiting !== undefined) {
    const who = asked?.agentId === undefined ? '' : `${v.who(asked.agentId)}: `
    add('you', stationRow(seg('◷', warning), 'you', [seg(asked === undefined ? 'permission prompt' : `${who}${callText(asked)}`)], [], undefined, secs(now - a.waiting.since), true), true, true)
  }

  const step = a.live.filter(l => l.agentId === undefined).pop()
  const lastStep = a.steps.filter(s => s.agentId === undefined).pop()
  const requests = a.reqCounts.main
  // The output speed of the main thread's last requests, on the fastest of them.
  const rates = a.steps.filter(s => s.agentId === undefined).flatMap(s => tokensPerSecond(s) ?? []).slice(-STRIP_CELLS)
  const speeds = rates.length === 0 ? [] : [seg(rates.map(rate => EIGHTHS[Math.max(1, Math.round((rate / Math.max(...rates)) * 8))]).join(''), { color: 'success' })]
  // Where the row would be cut, the effort goes first, then the name: the phase says more.
  const modelText = (drawn: LiveStep | StepRow, phase: Seg, time: string, isAtWork: boolean): Line => {
    const room = v.width - (v.isFramed ? 4 : 2) - lineCells(rightOf(speeds, requests, time, isAtWork)) - 1 - (2 + NAME_CELLS)
    const name = modelName(drawn.model)
    const withEffort = name.length > 0 && drawn.effort !== undefined && hasCount ? [dim(`${shortModel(drawn.model)} ${drawn.effort}  `)] : name
    return [withEffort, name].map(first => [...first, phase]).find(line => lineCells(line) <= room) ?? [phase]
  }
  if (step !== undefined) {
    const time = secs(now - step.startedAt)
    add('model', stationRow(seg('●', { color: 'claude' }), 'model', modelText(step, seg(phaseText(step)), time, true), speeds, requests, time, true), true, (requests ?? 0) > 0)
  } else {
    const time = lastStep === undefined ? '' : secs(lastStep.durationMs)
    add('model', stationRow(
      lastStep?.stop === NO_RESPONSE ? seg('✗', { color: 'error' }) : dim('·'), 'model',
      lastStep === undefined ? [] : modelText(lastStep, dim(`${k(lastStep.output)} out`), time, false),
      speeds, requests, time, false,
    ), false, (requests ?? 0) > 0)
  }

  const mainCalls = a.tools.filter(t => t.agentId === undefined && t !== asked)
  for (const station of STATIONS) {
    const calls = mainCalls.filter(t => stationOf(t.tool) === station)
    const running = calls.filter(t => t.status === 'run')
    const shown = running[running.length - 1] ?? calls[calls.length - 1]
    const isAtWork = shown?.status === 'run'
    const glyph = isAtWork ? seg('●', { color: 'claude' })
      : shown?.status === 'err' ? seg('✗', { color: 'error' })
      : shown?.status === 'deny' ? seg('⊘', { color: 'error' })
      : dim('·')
    const time = shown === undefined ? '' : isAtWork ? secs(now - shown.startedAt) : shown.durationMs === undefined ? '' : secs(shown.durationMs)
    const text = shown === undefined ? [] : [isAtWork ? seg(callText(shown)) : dim(callText(shown))]
    // The station's last ended calls, the latest at the right.
    const strip = calls.flatMap(t => (t.status === 'run' ? [] : [OUTCOME_MARKS[t.status]])).slice(-STRIP_CELLS)
    const key = `station/${station}`
    const opened = isOnPath(key, v.open) ? stationItems(v, station, key, itemRoom) : []
    const row: Row = { ...stationRow(glyph, station, text, strip, a.stations[station]?.calls, time, isAtWork), key, opens: true }
    add(station, row, isAtWork, (a.stations[station]?.calls ?? 0) > 0, opened)
  }

  // shortcut: a.hooks keeps each event's totals per turn for the last turns, not single runs: no run in progress, no last
  // run's time, and the count covers the turns kept; keep runs with their times if this row should say more.
  const lastHook = a.hooks[a.hooks.length - 1]
  const hookRuns = a.hooks.reduce((n, hook) => n + hook.runs, 0)
  add('hooks', stationRow(dim('·'), 'hooks', lastHook === undefined ? [] : [dim(lastHook.event)], [], hookRuns > 0 ? hookRuns : undefined, '', false), false, hookRuns > 0)

  if (rows.length === 0) return undefined
  const calls = Object.values(a.stations).reduce((n, totals) => n + totals.calls, 0)
  const head = calls === 0 ? [] : [dim(`${calls} call${calls === 1 ? '' : 's'}`)]
  return { title: 'Now', topRight: head, ruleRight: head, rows }
}

const MIN_RUNS_FOR_TYPICAL = 3
const MIN_RUNS_FOR_SLOWEST = 2
const SLOWEST_SHOWN = 3

/** The slowest runs first; a pressed one not among them takes the place of the last, as an open group keeps its row. */
function slowestShown<T extends { ms: number }>(runs: T[], isPressed: (run: T) => boolean): T[] {
  const shown = [...runs].sort((x, y) => y.ms - x.ms).slice(0, SLOWEST_SHOWN)
  const pressed = runs.find(isPressed)
  return pressed === undefined || shown.includes(pressed) ? shown : [...shown.slice(0, SLOWEST_SHOWN - 1), pressed]
}

/** An open station: the session's failures and run in all, the typical run and the slowest calls of those kept. */
function stationItems(v: View, station: string, key: string, itemRoom: number): Row[] {
  const totals = v.a.stations[station] ?? NO_STATION
  const ended = v.a.tools.filter(t => t.agentId === undefined && stationOf(t.tool) === station && t.status !== 'run')
  if (ended.length === 0 && totals.failed === 0 && totals.ranMs === 0) return [{ line: [dim(`${ITEM}no call ended yet`)] }]
  // The tool's run, less its checks and the wait for an approval, as a turn's `tools` is; a refused call never ran.
  const runs = ended.flatMap(t => (t.status !== 'deny' && t.ranAt !== undefined && t.durationMs !== undefined ? [{ t, ms: t.startedAt + t.durationMs - t.ranAt }] : []))
  const sorted = runs.map(run => run.ms).sort((x, y) => x - y)
  const middle = Math.floor(sorted.length / 2)
  const typical = sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
  const said: Line[] = [
    ...(totals.failed > 0 ? [[seg(`${totals.failed} failed`, { color: 'error' })]] : []),
    ...(secs(totals.ranMs) !== secs(0) ? [[dim(`${secs(totals.ranMs)} in all`)]] : []),
    ...(sorted.length >= MIN_RUNS_FOR_TYPICAL ? [[dim(`typical ${secs(typical)}`)]] : []),
  ]
  // Calls ended with nothing else to say (one quick call, refusals alone): the run in all, so the press shows something.
  const parts = said.length > 0 || runs.length >= MIN_RUNS_FOR_SLOWEST ? said : [[dim(`${secs(totals.ranMs)} in all`)]]
  const inner = v.width - (v.isFramed ? 4 : 2)
  const summary = packedLines(parts, inner - cells(ITEM), ' · ').map((line): Row => ({ line: [seg(ITEM), ...line] }))
  const slowest: Row[] = runs.length < MIN_RUNS_FOR_SLOWEST ? [] : [
    { line: [dim(`${ITEM}slowest`)] },
    ...slowestShown(runs, run => isOnPath(`${key}/${run.t.id}`, v.open)).map(({ t, ms }): Row => ({
      key: `${key}/${t.id}`,
      line: [seg(`${ITEM}${secs(ms).padStart(6)}  `), seg(`${STATUS_ICON[t.status]} `, { color: statusColor(t.status) }), seg(callText(t))],
      right: [dim(clockTime(t.startedAt))],
      details: toolDetails(t, v.width, v.chatRefusal),
      transcriptId: t.id,
    })),
  ]
  const items = [...summary, ...slowest]
  // As an open turn's rows: a pressed call is never cut from under the press, and the cut is marked.
  return fitRows(items, itemRoom, v.open, [0, items.length])
}

const LIMIT_BAR_CELLS = 20
const LIMIT_BAR_CELLS_NARROW = 10
const MIN_LIMIT_BAR_CELLS = 4
// Narrower than this, a window's bar has 10 cells and its words are short.
const MIN_COLUMNS_FOR_LONG_LIMITS = 56
const LIMIT_COLOR: Record<WindowState, string | undefined> = {
  past: undefined, reached: 'error', unknown: 'success', measuring: 'success', fills: 'warning', 'resets first': 'success',
}

/** The windows Limits draws, 5h first; none on a plan with no reading, and none where the layout leaves them to Turns. */
function limitsShown(v: View): LimitWindow[] {
  if (v.a.billing !== 'plan') return []
  const windows = v.a.rateLimits.flatMap(limit => limitWindow(limit, v.now) ?? []).sort((x, y) => WINDOW_MS[x.kind] - WINDOW_MS[y.kind])
  return v.limitsWhen === 'always' || (v.limitsWhen === 'filling' && windows.some(w => w.state === 'fills' || w.state === 'reached')) ? windows : []
}

function limitWords(w: LimitWindow, isShort: boolean): Line {
  switch (w.state) {
    case 'past': return [dim(isShort ? 'passed' : 'reset passed')]
    case 'reached': return [seg(isShort ? 'full' : 'reached', { color: 'error' })]
    case 'unknown': return []
    case 'measuring': return [dim(isShort ? '…' : 'measuring')]
    case 'fills': {
      // `<1m` is already a bound: no tilde before it.
      const fullIn = span(w.fullInMs!)
      return [seg(`${isShort ? '' : 'full in '}${fullIn.startsWith('<') ? '' : '~'}${fullIn}`, { color: 'warning' })]
    }
    case 'resets first': return [dim(isShort ? 'ok' : 'resets first')]
  }
}

/** A window's row: its bar, its use, where it is going; when it resets at the right. */
function limitRow(w: LimitWindow, barCells: number, isShort: boolean): { line: Line; right: Line } {
  const { filled, mark } = limitBarCells(w, barCells)
  const style: Style = w.state === 'past' ? { dim: true } : { color: LIMIT_COLOR[w.state] }
  // The cells from `from` to `to`: those filled, then those empty.
  const cellsOf = (from: number, to: number): Line => {
    const full = Math.max(0, Math.min(filled, to) - from)
    return [seg('━'.repeat(full), style), dim('╌'.repeat(to - from - full))]
  }
  const bar = mark === undefined ? cellsOf(0, barCells) : [...cellsOf(0, mark), seg('┃', { bold: true }), ...cellsOf(mark + 1, barCells)]
  const words = limitWords(w, isShort)
  const resetsIn = w.state === 'past' ? undefined : w.resetsInMs
  return {
    line: [seg(`${RATE_LIMIT_NAMES[w.kind]} `), ...bar, seg(` ${String(wholePercent(w.usedShare * 100)).padStart(3)}%`), ...(words.length > 0 ? [seg('  '), ...words] : [])],
    right: resetsIn === undefined ? [] : [dim(isShort ? span(resetsIn) : `resets ${span(resetsIn)}`)],
  }
}

/** Each limit window: how much is used, how much of its time is gone, whether it fills before it resets. */
function limitsSection(v: View): Section | undefined {
  const windows = limitsShown(v)
  if (windows.length === 0) return undefined
  const inner = v.width - (v.isFramed ? 4 : 2)
  const isNarrow = v.width < MIN_COLUMNS_FOR_LONG_LIMITS
  const barCells = isNarrow ? LIMIT_BAR_CELLS_NARROW : LIMIT_BAR_CELLS
  const rowCells = (row: { line: Line; right: Line }) => lineCells(row.line) + (row.right.length > 0 ? 1 + lineCells(row.right) : 0)
  // The long words only where every row has them whole beside its reset: none is cut with an ellipsis.
  const long = windows.map(w => limitRow(w, barCells, false))
  const isShort = isNarrow || long.some(row => rowCells(row) > inner)
  const short = isShort ? windows.map(w => limitRow(w, barCells, true)) : long
  // Where the short words do not fit either (a 7d window in its last day, at 36 columns), both bars give up the cells.
  const missing = Math.max(...short.map(row => rowCells(row) - inner))
  const rows = missing > 0 ? windows.map(w => limitRow(w, Math.max(MIN_LIMIT_BAR_CELLS, barCells - missing), true)) : short
  const filling = windows.filter(w => w.state === 'fills').sort((x, y) => x.fullInMs! - y.fullInMs!)[0]
  const head = filling === undefined ? []
    : [seg(`${RATE_LIMIT_NAMES[filling.kind]} fills ${span(filling.resetsInMs! - filling.fullInMs!)} before its reset`, { color: 'warning' })]
  return { title: 'Limits', topRight: head, ruleRight: head, rows }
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

const clockTime = (at: number) => new Date(at).toTimeString().slice(0, 5)

const EIGHTHS = [' ', '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█']

/**
 * The context's fill over time, top row first: a column for each time it moved, on the scale of the window. With more
 * moves than columns each column keeps the highest of its own, so the peak before a compaction is never drawn lower
 * than it was. A row has the color of the fill it stands for.
 */
function contextCurve(fills: readonly number[], window: number, width: number, height: number, compactAt?: number): Line[] {
  // The row auto-compaction comes in, row 0 the top.
  const markRow = compactAt !== undefined && compactAt > 0 && compactAt <= window ? height - Math.ceil((compactAt / window) * height) : undefined
  const labels = Array.from({ length: height }, (_, row) => (row === markRow ? `⇣${k(compactAt!)}` : k((window * (height - row)) / height)))
  const labelCells = Math.max(...labels.map(cells))
  const columns = Math.min(fills.length, width - labelCells - 2)
  const highest = Array.from({ length: columns }, (_, i) =>
    Math.max(...fills.slice(Math.floor((i * fills.length) / columns), Math.floor(((i + 1) * fills.length) / columns))))
  return labels.map((label, i) => {
    const row = height - 1 - i
    const blocks = highest.map(tokens => EIGHTHS[Math.round(Math.min(1, Math.max(0, (tokens / window) * height - row)) * 8)]!)
    const color = heat(((row + 0.5) / height) * 100)
    if (i !== markRow) return [dim(`${label.padStart(labelCells)} ┤`), seg(blocks.join(''), { color })]
    // The mark's line runs to the row's end, so it shows with few requests too.
    const runs = blocks.join('').padEnd(width - labelCells - 2).match(/ +|[^ ]+/g) ?? []
    return [seg(label.padStart(labelCells), { color: 'suggestion' }), dim(' ┤'), ...runs.map(run => (run.startsWith(' ') ? dim('╌'.repeat(run.length)) : seg(run, { color })))]
  })
}

/** Parts in as many lines of `max` cells as they need, `separator` between two on one line, none broken. */
function packedLines(parts: readonly Line[], max: number, separator: string): Line[] {
  const lines: Line[] = []
  for (const part of parts) {
    const last = lines[lines.length - 1]
    if (last !== undefined && lineCells(last) + cells(separator) + lineCells(part) <= max) lines[lines.length - 1] = [...last, seg(separator), ...part]
    else lines.push([...part])
  }
  return lines
}

/**
 * A bar's cells shared among its parts: each its whole cells, and at least one for a part that is not zero. The cells
 * left go to the parts furthest below their share, the earlier first; cells over come from the largest, the later first.
 */
export function splitCells(parts: readonly number[], width: number): number[] {
  const sum = parts.reduce((n, part) => n + part, 0)
  if (sum <= 0) return parts.map(() => 0)
  const exact = parts.map(part => (part / sum) * width)
  const split = exact.map((share, i) => (parts[i]! > 0 ? Math.max(1, Math.floor(share)) : 0))
  const left = width - split.reduce((n, c) => n + c, 0)
  const furthestBelow = split.map((_, i) => i).filter(i => parts[i]! > 0).sort((x, y) => exact[y]! - split[y]! - (exact[x]! - split[x]!) || x - y)
  for (const i of furthestBelow.slice(0, Math.max(0, left))) split[i]! += 1
  for (let over = -left; over > 0; over -= 1) {
    const largest = split.reduce((at, c, i) => (c >= split[at]! ? i : at), 0)
    split[largest]! -= 1
  }
  return split
}

/** What fills the main conversation's context: the fixed part by source, the results that grew it, compactions. */
function contextSection(v: View): Section | undefined {
  const { a } = v
  const context = a.context
  // One row per call repeated: the same read three times grew the prompt three times.
  const merged = new Map<string, { newest: ToolRow; tokens: number; count: number }>()
  for (const t of a.tools) {
    if (t.addedTokens === undefined) continue
    const key = `${t.agentId ?? ''}:${t.callHash}`
    const before = merged.get(key)
    merged.set(key, { newest: t, tokens: (before?.tokens ?? 0) + t.addedTokens, count: (before?.count ?? 0) + 1 })
  }
  const results = [...merged.values()]
    .filter(r => r.tokens >= HOG_MIN_TOKENS)
    .sort((x, y) => y.tokens - x.tokens)
    .slice(0, v.isRoomy ? 3 : v.isFramed ? 2 : 0)
  if (context === undefined && results.length === 0 && a.compactions.length === 0) return undefined

  const rows: Row[] = []
  const sources = context?.sources ?? []
  const fixed = `fixed ${k(context?.baselineTokens ?? 0)}  `
  const inner = v.width - (v.isFramed ? 4 : 2)
  // Less the mark at the right of the first row and its space; less a detail's branch.
  const curve = v.isFramed && context !== undefined && a.contextFills.length > 0 ? contextCurve(a.contextFills, context.window, inner - 2, v.isRoomy ? 4 : 2, context.compactAt) : []
  // A name too long is cut, never its figure.
  const named = sources.map((x, i) => {
    const before = i === 0 ? fixed : ''
    const room = inner - 5 - cells(before) - cells(k(x.tokens))
    return `${before}${cells(x.name) <= room ? x.name : cutTo(x.name, room)} ${k(x.tokens)}`
  })
  const details = packedLines(named.map(name => [seg(name)]), inner - 4, ' · ')
  const right = sources.length > 0 ? [dim('▸')] : []
  if (curve.length > 0) rows.push({ key: 'sources', line: curve[0]!, right, notes: curve.slice(1), details })
  else if (sources.length > 0) rows.push({ key: 'sources', line: [seg(fixed), dim(sources.map(x => `${x.name} ${k(x.tokens)}`).join(' · '))], right, details })
  const compactions = [...a.compactions].reverse().slice(0, v.isRoomy ? MAX_COMPACTIONS : v.isFramed ? 1 : 0)
  // One blank line between the curve and what is listed beneath it, so the rows do not read as its last line.
  // Only where there is room: in a shorter pane the line would cost the frames.
  if (v.isRoomy && curve.length > 0 && results.length + compactions.length > 0) rows.push({ line: [] })
  for (const r of results) {
    const t = r.newest
    rows.push({
      key: `hog:${t.id}`,
      line: [
        r.tokens >= BIG_RESULT_TOKENS ? seg('▲ ', { color: 'warning' }) : seg('  '),
        seg(`+${k(r.tokens)}`, { color: 'warning' }),
        seg(`  ${t.agentId === undefined ? '' : `${v.who(t.agentId)}: `}${t.tool} ${t.summary}`),
      ],
      right: r.count > 1 ? [seg(`×${r.count}`)] : [],
      details: toolDetails(t, v.width, v.chatRefusal),
      transcriptId: t.id,
    })
  }
  const sizes = (c: Compaction) =>
    c.tokensBefore === undefined || c.tokensAfter === undefined ? '' : `  ${k(c.tokensBefore)} → ${k(c.tokensAfter)}`
  for (const c of compactions) {
    rows.push({
      line: [
        seg('⇣ ', { color: 'suggestion' }),
        seg(`${c.agentId === undefined ? '' : `${v.who(c.agentId)} `}compacted ${clockTime(c.at)}`),
        dim(sizes(c)),
      ],
    })
  }

  const percent = context?.percent
  const size: Line = context?.tokens === undefined ? [] : [
    seg(`${k(context.tokens)} of ${k(context.window)}`),
    ...(percent === undefined ? [] : [dim(' · '), seg(`${Math.round(percent)}%`, { color: heat(percent) })]),
  ]
  const requestsLeft = requestsUntilCompaction(a)
  const forecast = requestsLeft === undefined || requestsLeft > COMPACT_FORECAST_REQUESTS ? undefined
    : requestsLeft === 0 ? 'compacts next' : `compacts in ~${requestsLeft} req`
  // With the footer on, the fill is the footer's: the frame keeps only the forecast.
  if (v.isFooterOn) {
    const head = forecast === undefined ? [] : [dim(forecast)]
    return { title: 'Context', topRight: head, ruleRight: head, rows }
  }
  return {
    title: 'Context',
    topRight: size,
    bottomLeft: forecast === undefined ? undefined : [dim(forecast)],
    ruleRight: [...size, ...(forecast === undefined ? [] : [dim(` · ${forecast}`)])],
    rows,
  }
}

// The classifier's stock phrase for a call it let through says no more than "ok".
const isStockReason = (reason?: string) => reason === undefined || /^\s*not flagged\b/i.test(reason)
const autoVerdict = (t: ToolRow) => (t.permission?.judge && t.permission.judge.decision !== 'ask' ? t.permission.judge : undefined)

/** Who decided a call's permission, as Permissions names it. */
export function decider(t: ToolRow): string {
  const p = t.permission
  if (autoVerdict(t) !== undefined) return 'auto'
  if (p?.decision === 'ask') return p.approver === 'host' ? 'host' : 'you'
  if (p?.by === 'rule') return 'your rule'
  if (p?.by === 'hook') return 'hook'
  return p?.source ?? 'auto'
}

/** The rule or the reason under a decided call. */
function decisionNote(t: ToolRow): string | undefined {
  const p = t.permission
  const auto = autoVerdict(t)
  if (auto !== undefined) return auto.reason ?? t.denied
  if (p?.decision === 'ask') return t.ranAt === undefined ? p.reason ?? t.denied : `waited ${secs(t.ranAt - t.startedAt)}`
  return p?.source ?? t.denied
}

/** A call under its Permissions group: who decided it on the right, the rule or the reason beneath. */
function permissionItem(v: View, t: ToolRow, key: string, indent = ITEM): Row {
  const note = decisionNote(t)
  return {
    key,
    line: [
      seg(`${indent}${STATUS_ICON[t.status]} `, { color: statusColor(t.status) }),
      seg(`${t.agentId === undefined ? '' : `${v.who(t.agentId)}: `}${t.tool.replace(/^mcp__/, '')} `),
      seg(t.summary),
    ],
    right: [dim(decider(t))],
    notes: note === undefined ? [] : [[dim(`${indent}  └ `), seg(note, { dim: t.status !== 'deny' })]],
    details: toolDetails(t, v.width, v.chatRefusal),
    transcriptId: t.id,
  }
}

type FailureKind = { tool: string; kind: string; calls: ToolRow[]; lastEndedAt: number }

/** The failed calls kept, by tool and kind of error: the most calls first, then the latest; each kind's latest first. */
function failureKinds(calls: readonly ToolRow[]): FailureKind[] {
  const kinds = new Map<string, FailureKind>()
  for (const t of calls) {
    const kind = t.errorKind ?? 'no message'
    const endedAt = t.startedAt + (t.durationMs ?? 0)
    const found = kinds.get(`${t.tool}\0${kind}`) ?? { tool: t.tool, kind, calls: [], lastEndedAt: endedAt }
    kinds.set(`${t.tool}\0${kind}`, { ...found, calls: [t, ...found.calls], lastEndedAt: Math.max(found.lastEndedAt, endedAt) })
  }
  return [...kinds.values()].sort((x, y) => y.calls.length - x.calls.length || y.lastEndedAt - x.lastEndedAt)
}

/** The open failed group: a row per kind, the open kind's calls under it. */
function failureItems(v: View, calls: readonly ToolRow[], total: number): Row[] {
  const kinds = failureKinds(calls).map(k => ({
    k,
    row: {
      key: `perm/err/${hashText(`${k.tool}\0${k.kind}`)}`,
      opens: true,
      line: [seg(`${ITEM}✗ `, { color: 'error' }), seg(`${k.tool.replace(/^mcp__/, '')}  `), seg(k.kind)],
      right: [seg(`×${k.calls.length}`), dim(`  ${clockTime(k.lastEndedAt)}`)],
    } satisfies Row,
  }))
  return groupItems(kinds.map(({ row }) => row), v.open, total, calls.length).flatMap(row => {
    const k = kinds.find(({ row: kindRow }) => kindRow.key === row.key)?.k
    if (k === undefined || !isOnPath(row.key!, v.open)) return [row]
    return [row, ...groupItems(k.calls.map(t => permissionItem(v, t, `${row.key}/${t.id}`, `${ITEM}  `)), v.open, k.calls.length)]
  })
}

/** Every call of the session by outcome, one row per group, the open group's calls under it. */
function permissionsSection(v: View, isStuckOrWaiting: boolean, itemRoom = Infinity): Section | undefined {
  const { a, open } = v
  const [rule, approvals] = Object.entries(a.friction.approvals).sort((x, y) => y[1] - x[1])[0] ?? []
  const suggestion: Row[] = rule !== undefined && approvals! >= RULE_MIN_APPROVALS && !isStuckOrWaiting
    ? [{ line: [seg(`→ allow ${rule}? `, { color: 'suggestion' }), dim(`approved ${approvals}×`)] }]
    : []
  const waited = a.friction.waitedOnPersonMs
  const kept = (status: ToolRow['status']) => a.tools.filter(t => t.status === status)
  const waiting = openAsks(a)
  // The waiting are counted live; the rest by the session's counters, past the calls kept.
  const groups = [
    { key: 'ok', name: 'success', status: 'ok', count: a.outcomes.ok, calls: kept('ok') },
    { key: 'err', name: 'failed', status: 'err', count: a.outcomes.err, calls: kept('err') },
    { key: 'deny', name: 'refused', status: 'deny', count: a.outcomes.deny, calls: kept('deny') },
    { key: 'waiting', name: 'waiting', status: 'run', count: waiting.length, calls: waiting },
  ] as const
  const rows: Row[] = []
  // Without frames the pane is too short for calls that went fine: their rows go to an open call's details.
  for (const group of groups.filter(g => g.count > 0 && (g.key !== 'ok' || v.isFramed))) {
    const key = `perm/${group.key}`
    const kindCount = group.key === 'err' ? new Set(group.calls.map(t => `${t.tool}\0${t.errorKind ?? 'no message'}`)).size : 0
    rows.push({
      key, opens: true,
      line: [
        seg(`${STATUS_ICON[group.status]} `, { color: statusColor(group.status) }), seg(`${group.name} `), dim(`(${group.count})`),
        ...(kindCount > 1 ? [dim(`  ${kindCount} kinds`)] : []),
      ],
    })
    if (!isOnPath(key, open)) continue
    const items = group.key === 'err' ? failureItems(v, group.calls, group.count)
      : groupItems([...group.calls].reverse().map(t => permissionItem(v, t, `${key}/${t.id}`)), open, group.count)
    // As an open turn's rows: a pressed call is never cut from under the press, and the cut is marked.
    rows.push(...fitRows(items, itemRoom, open, [0, items.length]))
  }
  if (rows.length + suggestion.length === 0 && waited === 0) return undefined
  const asked = a.tools.filter(t => t.permission?.decision === 'ask').length
  // As the groups count: the session's, past the calls kept.
  const refused = a.outcomes.deny
  const counts = [asked > 0 ? `${asked} asked` : '', refused > 0 ? `${refused} refused` : ''].filter(Boolean).join(' · ')
  const head = counts === '' ? [] : [seg(counts)]
  const answered = waited > 0 ? [dim(`you answered in ${secs(waited)}`)] : undefined
  return {
    title: 'Permissions',
    topRight: head,
    bottomLeft: answered,
    ruleRight: [...head, ...(answered ? [dim(`${counts === '' ? '' : ' · '}you answered in ${secs(waited)}`)] : [])],
    rows: [...rows, ...suggestion],
  }
}

// A turn's group lists this many items, then says how many more.
const MAX_GROUP_ITEMS = 8
const GROUP = '  '
const ITEM = '    '
const NOTE = '      '

function requestItem(v: View, s: StepRow, key: string): Row {
  const rate = tokensPerSecond(s)
  const prompt = promptOf(s)
  const warning = { color: 'warning' }
  const notes: Line[] = []
  if (s.askedModel !== undefined) notes.push([seg(`${NOTE}▲ fallback · asked for ${shortModel(s.askedModel)}`, warning)])
  if (s.typicalTtftMs !== undefined) notes.push([seg(`${NOTE}▲ slow start · typical ${secs(s.typicalTtftMs)}`, warning)])
  if (s.cacheMissTokens !== undefined) {
    notes.push(s.isAfterCompaction
      ? [dim(`${NOTE}⇣ after compaction · rewrote ${k(s.cacheMissTokens)}`)]
      : [seg(`${NOTE}▲ rewrote ${k(s.cacheMissTokens)}`, warning)])
  }
  if (s.serverTools.length > 0 && v.isFramed) {
    notes.push([dim(`${NOTE}server: ${s.serverTools.map(t => (t.durationMs === undefined ? t.name : `${t.name} ${secs(t.durationMs)}`)).join(', ')}`)])
  }
  return {
    key,
    line: [
      seg(`${ITEM}${v.who(s.agentId)} req ${s.reqNo} `),
      dim(shortModel(s.model)),
      // The request failed or was interrupted before a message: the turn's end says which.
      s.stop === NO_RESPONSE ? seg('  ✗ no response', warning)
      : seg(`${s.ttftMs === undefined ? '' : `  ttft ${secs(s.ttftMs)}`}  ${k(s.output)} out${rate === undefined ? '' : `  ${rate} t/s`}`),
    ],
    // On a plan out is on the row already: the right side says what went in.
    right: v.a.billing === 'plan' ? [dim(`${k(prompt)} in`)] : isBilledInDollars(v.a.billing) ? [dim(s.costUsd === undefined ? '?' : usd(s.costUsd))] : [],
    notes,
    details: [
      detail('took', `${secs(s.durationMs)}${s.ttftMs === undefined ? '' : ` · ttft ${secs(s.ttftMs)}`}${rate === undefined ? '' : ` · ${rate} t/s`}`),
      detail('prompt', `${k(prompt)} · new ${k(s.input)} · read ${k(s.cacheRead)} · wrote ${k(s.cacheWrite)}`),
      detail('output', `${k(s.output)} · stop ${s.stop}${s.effort ? ` · effort ${s.effort}` : ''}`),
      ...(s.costUsd === undefined ? [] : [detail('cost', v.a.billing === 'plan' ? listPriceDetail(s.costUsd) : usd(s.costUsd))]),
    ],
  }
}

function callItem(v: View, t: ToolRow, key: string): Row {
  const note = toolNote(t)
  return {
    key,
    line: [
      seg(`${ITEM}${STATUS_ICON[t.status]} `, { color: statusColor(t.status) }),
      seg(`${t.agentId === undefined ? '' : `${v.who(t.agentId)}: `}${t.tool.replace(/^mcp__/, '')}  `),
      seg(t.summary, { dim: t.status !== 'run' }),
    ],
    right: [seg(secs(t.durationMs ?? v.now - t.startedAt), { dim: t.status !== 'run' })],
    notes: note === undefined ? [] : [[dim(`${NOTE}└ `), note]],
    details: toolDetails(t, v.width, v.chatRefusal),
    transcriptId: t.id,
  }
}

function agentItem(v: View, ag: AgentRow, key: string, line: Line, right: Line): Row {
  const spent = ag.agentId === undefined ? undefined : v.a.loops.find(l => l.agentId === ag.agentId)
  const prompt = spent ? promptOf(spent) : 0
  return {
    key,
    // Closed, back to its turn: the turn's agents are no group of their own.
    closedTo: parentPath(parentPath(key)),
    line,
    right,
    details: [
      // Its task first: the lane leaves no room for it on the row.
      detail('task', ag.description),
      detail('model', `${ag.model ? shortModel(ag.model) : '?'}${ag.isBackground ? ' · background' : ''}`),
      spent && detail('requests', `${spent.requests} · out ${k(spent.output)} · prompt ${k(prompt)} (${pct(spent.cacheRead, prompt)}% cached)`),
      // The engine's own count, the one the agent limit reads.
      ag.tokens !== undefined && detail('engine', `${k(ag.tokens)} tokens`),
      spent && spent.tools > 0 && detail('tools', `${spent.tools}${spent.toolErrors > 0 ? `, ${spent.toolErrors} failed` : ''}`),
      v.a.billing === 'plan' && ag.costUsd !== undefined && detail('cost', listPriceDetail(ag.costUsd)),
      ag.briefChars !== undefined && detail('handoff', `brief ${k(ag.briefChars)} chars${ag.reportChars === undefined ? '' : ` · report ${k(ag.reportChars)} chars`}`),
      detail('status', ag.status),
      ...(viewableAgent(ag) === undefined ? [] : chatDetail(v.chatRefusal)),
    ].filter((line): line is Line => Array.isArray(line)),
    viewAgentId: viewableAgent(ag),
  }
}

const hookItem = (hook: HookCost): Row => ({
  line: [
    seg(`${ITEM}${hook.event}  `),
    dim(`${hook.runs}×`),
    ...(hook.injectedChars > 0 ? [dim(`  +${k(hook.injectedChars)} chars`)] : []),
    ...(hook.blocks > 0 ? [seg(`  blocked ${hook.blocks}×`, { color: 'warning' })] : []),
  ],
  right: [seg(secs(hook.ms))],
})

const withGap = (text: string) => (text === '' ? [] : [seg(`  ${text}`)])

const isOnPath = (key: string, open: string) => open === key || open.startsWith(`${key}/`)

/**
 * An open group's items: the first few and the open one, how many more, and how many of `total` were not kept, of the
 * `kept` the items stand for.
 */
function groupItems(items: Row[], open: string, total: number, kept = items.length): Row[] {
  const openAt = items.findIndex(item => item.key !== undefined && isOnPath(item.key, open))
  const shown = openAt < MAX_GROUP_ITEMS ? items.slice(0, MAX_GROUP_ITEMS) : [...items.slice(0, MAX_GROUP_ITEMS - 1), items[openAt]!]
  const more = items.length - shown.length
  // The session keeps so many rows: an old one may be gone.
  const lost = total - kept
  return [
    ...shown,
    ...(more > 0 ? [{ line: [dim(`${ITEM}… ${more} more`)] }] : []),
    ...(lost > 0 ? [{ line: [dim(`${ITEM}… ${lost} not kept`)] }] : []),
  ]
}

// A turn's time, part by part, in the state line's colors.
const TIME_PARTS: readonly { name: string; style: Style }[] = [
  { name: 'wait', style: { dim: true } }, { name: 'think', style: { color: 'claude' } }, { name: 'write', style: { color: 'success' } },
  { name: 'tools', style: { color: 'suggestion' } }, { name: 'you', style: { color: 'warning' } }, { name: 'hooks', style: { color: 'merged' } },
]
// Below this share of the turn, its hooks are said only by their own row.
const MIN_HOOKS_SHARE = 0.05

/** A turn's time as one bar of `width` cells, its parts named beneath; nothing while every part is zero. */
function timeRows(t: TurnRow, width: number): Line[] {
  // A part that would read 0.0s is taken as none: named, it would say nothing.
  const ms = [Math.max(0, t.modelMs - t.thinkMs - t.writeMs), t.thinkMs, t.writeMs, t.toolsMs, t.youMs, t.hooksMs].map(part => (secs(part) === secs(0) ? 0 : part))
  const sum = ms.reduce((n, part) => n + part, 0)
  if (sum <= 0) return []
  if (t.hooksMs < sum * MIN_HOOKS_SHARE) ms[5] = 0
  const shares = splitCells(ms, width)
  const bar = TIME_PARTS.map((part, i) => seg('━'.repeat(shares[i]!), part.style))
  const names = TIME_PARTS.flatMap((part, i): Line[] => (ms[i]! > 0 ? [[seg(part.name, part.style), dim(` ${secs(ms[i]!)}`)]] : []))
  return [bar, ...packedLines(names, width, '  ')]
}

// A lane's name field, from this many columns with the agents' figures beside the lanes; the name and lane alone below.
const LANE_NAME_CELLS = 11
const LANE_NAME_CELLS_NARROW = 9
const MIN_COLUMNS_FOR_LANE_FIGURES = 56
// An agent started by another is drawn this many levels in at most.
const MAX_LANE_LEVELS = 3
const LANE_STYLE: Record<string, Style> = Object.fromEntries(['w', 't', 'o', 'c', 'y'].map((kind, i) => [kind, TIME_PARTS[i]!.style]))

/** A lane's cells drawn: `━` in the bar's colors, a failure `✗` in error. */
function laneSegs(laneText: string): Line {
  return (laneText.match(/(.)\1*/g) ?? []).map(run =>
    run[0] === 'x' ? seg('✗'.repeat(run.length), { color: 'error' })
    : run[0] === ' ' ? seg(run)
    : seg('━'.repeat(run.length), LANE_STYLE[run[0]!]))
}

/** An agent's figure: the engine's dollars when billed in dollars, else all its requests' tokens; none unknown. */
function agentFigure(v: View, ag: AgentRow): { value: number; text: string } | undefined {
  if (isBilledInDollars(v.a.billing)) return ag.costUsd === undefined ? undefined : { value: ag.costUsd, text: usd(ag.costUsd) }
  const loop = ag.agentId === undefined ? undefined : v.a.loops.find(l => l.agentId === ag.agentId)
  return loop === undefined ? undefined : { value: tokensIn(loop) + loop.output, text: k(tokensIn(loop) + loop.output) }
}

/**
 * A turn's agents in drawing order: each one started by another of the turn under it, a level further in. Siblings the
 * costliest first once the turn and its agents have ended, those with no figure last; while any runs, by start, so rows
 * keep their place: an agent in the background goes on after its turn.
 */
function turnAgents(v: View, t: TurnRow): { ag: AgentRow; level: number }[] {
  const agents = v.a.agents.filter(ag => ag.turn === t.turn)
  const ids = new Set(agents.flatMap(ag => (ag.agentId === undefined ? [] : [ag.agentId])))
  const figures = new Map(agents.map(ag => [ag, agentFigure(v, ag)?.value ?? -1]))
  const isSettled = t.durationMs !== undefined && !agents.some(ag => ag.status === 'run')
  const order = (x: AgentRow, y: AgentRow) => (isSettled ? figures.get(y)! - figures.get(x)! : 0) || x.startedAt - y.startedAt
  const under = (parent: string | undefined, level: number): { ag: AgentRow; level: number }[] => agents
    .filter(ag => (parent === undefined ? ag.parentAgentId === undefined || !ids.has(ag.parentAgentId) : ag.parentAgentId === parent))
    .sort(order)
    .flatMap(ag => [{ ag, level }, ...(ag.agentId === undefined ? [] : under(ag.agentId, Math.min(MAX_LANE_LEVELS, level + 1)))])
  return under(undefined, 0)
}

/**
 * A turn's lanes with what has not ended painted to now: each request as the phase it is in, each call at work as
 * calling, or as yours while it waits on your answer. A copy, drawn and never written. Once the turn has ended, only
 * its agents still running are painted.
 */
function liveLanes(v: View, t: TurnRow): TurnLanes | undefined {
  const { a, now } = v
  if (t.lanes === undefined) return undefined
  let lanes = t.lanes
  const paint = (agentId: string | undefined, turn: number, from: number, kind: LaneKind) => {
    if (laneTurn(a, agentId, turn) !== t.turn) return
    const isAtWork = agentId === undefined ? t.durationMs === undefined : a.agents.some(ag => ag.agentId === agentId && ag.status === 'run')
    if (!isAtWork) return
    const row = laneRow(lanes, agentId)
    if (row >= 0) lanes = paintSpan(lanes, row, { startedAt: t.startedAt }, from, now, kind)
  }
  for (const l of a.live) paint(l.agentId, l.turn, l.phaseSince, LANE_OF_PHASE[l.phase])
  const asked = new Set(a.waiting === undefined ? [] : openAsks(a).map(c => c.id))
  for (const c of a.tools.filter(c => c.status === 'run')) {
    if (asked.has(c.id)) paint(c.agentId, c.turn, c.startedAt, 'y')
    else paint(c.agentId, c.turn, c.ranAt ?? c.startedAt, 'c')
  }
  return lanes
}

/**
 * A turn's agents as rows, each its name, its lane, then its figure and time; with lanes, a scale with `main`'s lane
 * beneath it as one row, so the two are kept or cut together.
 */
function laneRows(v: View, t: TurnRow, lanes: TurnLanes | undefined): { head?: Row; agents: Row[] } {
  const inner = v.width - (v.isFramed ? 4 : 2)
  const hasFigures = v.width >= MIN_COLUMNS_FOR_LANE_FIGURES
  const field = hasFigures ? LANE_NAME_CELLS : LANE_NAME_CELLS_NARROW
  const ordered = turnAgents(v, t)
  const timeOf = (ag: AgentRow) => secs(ag.durationMs ?? v.now - ag.startedAt)
  // Widths over every agent of the turn, the rows not drawn too: opening one past eight moves no lane.
  const figures = ordered.map(({ ag }) => agentFigure(v, ag)?.text ?? '')
  const figureCells = Math.max(0, ...figures.map(cells))
  const timeCells = Math.max(0, ...ordered.map(({ ag }) => cells(timeOf(ag))))
  const figuresCells = hasFigures && ordered.length > 0 ? (figureCells > 0 ? figureCells + 2 : 0) + timeCells : 0
  const laneWidth = Math.max(0, inner - cells(GROUP) - field - (figuresCells > 0 ? figuresCells + 2 : 0))
  // To the last agent's end: one in the background goes on after the turn.
  const endOf = (ag: AgentRow) => (ag.status === 'run' ? v.now : ag.startedAt + (ag.durationMs ?? 0))
  const span = Math.max(1, t.durationMs ?? v.now - t.startedAt, ...ordered.map(({ ag }) => endOf(ag) - t.startedAt))
  const laneOf = (samples: string | undefined) =>
    laneSegs(lanes === undefined || samples === undefined ? ' '.repeat(laneWidth) : laneCells(samples, lanes.stepMs, span, laneWidth))
  // The name cut to its field less one cell: the field's last cell stays blank, and no name touches its lane.
  const nameField = (name: Line) => {
    const cut = fit(name, field - 1)
    return [...cut, seg(' '.repeat(field - lineCells(cut)))]
  }
  const rows = ordered.map(({ ag, level }, i): Row => {
    const icon = ag.status === 'failed' || ag.status === 'stopped' || ag.status === 'deny'
      ? [seg(`${STATUS_ICON[ag.status]} `, { color: statusColor(ag.status) })] : []
    const name = [seg(level === 0 ? '' : `${'  '.repeat(level - 1)}└ `), ...icon, seg(ag.type)]
    const line = [seg(GROUP), ...nameField(name), ...laneOf(ag.agentId === undefined ? undefined : lanes?.rows.find(row => row.agentId === ag.agentId)?.samples)]
    const right = figuresCells === 0 ? [] : [
      ...(figureCells > 0 ? [dim(`${figures[i]!.padStart(figureCells)}  `)] : []),
      seg(timeOf(ag).padStart(timeCells), { dim: ag.status !== 'run' }),
    ]
    // By the agent: a workflow's share one tool call, a fork may have none. One refused has no id.
    return agentItem(v, ag, `turn:${t.turn}/agents/${ag.agentId ?? ag.toolUseId}`, line, right)
  })
  const head = lanes === undefined ? undefined : {
    line: [seg(GROUP + ' '.repeat(field)), dim(scaleMarks(span, laneWidth))],
    notes: [[seg(GROUP), seg('main'.padEnd(field)), ...laneOf(lanes.rows[0]?.samples)]],
  }
  return { head, agents: groupItems(rows, v.open, t.agents) }
}

/**
 * An open turn's rows: its time as a bar, then a row per group, the open group's items under it. With agents, a row
 * each; with their lanes too, `main`'s lane stands in for the bar, and the bar's names follow the agents.
 */
function turnChildren(v: View, t: TurnRow): Row[] {
  const { a, open } = v
  const base = `turn:${t.turn}`
  const hooks = a.hooks.filter(hook => hook.turn === t.turn).sort((x, y) => y.ms - x.ms)
  const runs = hooks.reduce((n, hook) => n + hook.runs, 0)
  const failedFirst = (x: ToolRow, y: ToolRow) => Number(y.status === 'err' || y.status === 'deny') - Number(x.status === 'err' || x.status === 'deny')
  const groups = [
    { name: 'requests', count: t.requests, label: `${t.requests}`,
      items: () => a.steps.filter(s => s.turn === t.turn).map(s => requestItem(v, s, `${base}/requests/${s.key}`)) },
    { name: 'calls', count: t.calls, label: `${t.calls}`,
      items: () => a.tools.filter(c => c.turn === t.turn).reverse().sort(failedFirst).map(c => callItem(v, c, `${base}/calls/${c.id}`)) },
    { name: 'hooks', count: hooks.length, label: `${runs} runs · ${secs(hooks.reduce((n, hook) => n + hook.ms, 0))}`, items: () => hooks.map(hookItem) },
  ]
  const bar: Row[] = timeRows(t, v.width - (v.isFramed ? 4 : 2) - cells(GROUP)).map(line => ({ line: [seg(GROUP), ...line] }))
  const lanes = t.agents === 0 ? undefined : laneRows(v, t, liveLanes(v, t))
  const rows: Row[] = lanes === undefined ? bar
    : lanes.head === undefined ? [...bar, ...lanes.agents]
    : [lanes.head, ...lanes.agents, ...bar.slice(1)]
  // Only the latest requests are kept: the share is the turn's own counter's.
  const cached = t.tokensIn > 0 ? [dim(`  ${pct(t.cacheReadTokens, t.tokensIn)}% cached`)] : []
  for (const group of groups.filter(g => g.count > 0)) {
    const key = `${base}/${group.name}`
    rows.push({ key, opens: true, line: [seg(`${GROUP}${group.name} `), dim(`(${group.label})`), ...(group.name === 'requests' ? cached : [])] })
    if (!isOnPath(key, open)) continue
    const items = group.items()
    rows.push(...groupItems(items, open, group.name === 'hooks' ? items.length : group.count))
  }
  return rows
}

/**
 * Cut rows to the room, never more than it from a room of one: turns outside the open one go first, the oldest first;
 * then the open turn's rows that are not on the open path, from its end; then the open row's details, the cut marked.
 * Where a row or two is all the room, the cut's mark goes too, then the rows above the pressed one from the top: the
 * pressed row is the last, its notes and details cut to the room.
 */
function fitRows(rows: Row[], room: number, open: string, block?: [number, number]): Row[] {
  const limit = Math.max(1, room)
  const cost = (row: Row) => 1 + (row.notes?.length ?? 0) + (row.key === open ? row.details?.length ?? 0 : 0)
  const sum = (list: Row[]) => list.reduce((n, row) => n + cost(row), 0)
  if (sum(rows) <= limit) return rows
  if (block === undefined) {
    const out: Row[] = []
    for (const row of rows) {
      if (out.length > 0 && sum([...out, row]) > limit) break
      out.push(row)
    }
    return sum(out) <= limit ? out : [squeezed(out[0]!, limit, open)]
  }
  let above = rows.slice(0, block[0])
  let inside = rows.slice(block[0], block[1])
  let below = rows.slice(block[1])
  while (below.length > 0 && sum([...above, ...inside, ...below]) > limit) below = below.slice(0, -1)
  while (above.length > 0 && sum([...above, ...inside]) > limit) above = above.slice(1)
  let isCut = false
  while (sum([...above, ...inside]) + (isCut ? 1 : 0) > limit) {
    let i = inside.length - 1
    while (i > 0 && inside[i]!.key !== undefined && isOnPath(inside[i]!.key!, open)) i -= 1
    if (i <= 0) break
    inside = [...inside.slice(0, i), ...inside.slice(i + 1)]
    isCut = true
  }
  const mark: Row = { line: [dim(`${ITEM}…`)] }
  const fitted = [...above, ...inside, ...(isCut ? [mark] : []), ...below]
  const over = sum(fitted) - limit
  let cut = over <= 0 ? fitted : fitted.map(row => {
    if (row.key !== open || row.details === undefined) return row
    return { ...row, details: [...row.details.slice(0, Math.max(0, row.details.length - over - 1)), [dim('…')]] }
  })
  if (sum(cut) > limit) cut = cut.filter(row => row !== mark)
  while (sum(cut) > limit && cut.length > 1 && cut[0]!.key !== open) cut = cut.slice(1)
  return sum(cut) <= limit ? cut : [squeezed(cut[0]!, limit, open), ...cut.slice(1)]
}

/** A row alone in a room too small for it: its notes and, open, its details, cut to the room. */
function squeezed(row: Row, limit: number, open: string): Row {
  const notes = (row.notes ?? []).slice(0, limit - 1)
  const details = row.key === open ? (row.details ?? []).slice(0, limit - 1 - notes.length) : row.details
  return { ...row, notes, details }
}

const STOPPED_BY = { user: 'you', session: 'another session', system: 'Claude Code' } as const

/** Each main-thread turn, newest first, with its spend; an open turn shows where its time went and what it did. */
function turnsSection(v: View, room: number): Section {
  const { a, now, open } = v
  const costs = turnCosts(a)
  const rows: Row[] = []
  let block: [number, number] | undefined
  for (const t of [...a.turns].reverse()) {
    const isLive = t.durationMs === undefined
    const key = `turn:${t.turn}`
    const spent = costs.get(t.turn)
    const end = t.end === 'error' ? [seg(`✗ ${t.error ?? 'error'}  `, { color: 'error' })]
      : t.end === 'refusal' ? [seg('⊘ refusal  ', { color: 'error' })]
      : t.stopReason === 'rewind' ? [seg('↶ rewind  ')]
      : t.stopReason === 'permission_denied' ? [seg('⊘ permission denied  ', { color: 'error' })]
      : t.stoppedBy !== undefined ? [seg(`■ ${STOPPED_BY[t.stoppedBy]} stopped it  `)]
      : t.end === 'aborted' ? [seg('■ stopped  ')]
      : []
    const start = rows.length
    rows.push({
      key,
      opens: true,
      line: [seg(isLive ? '▶ ' : '  ', { color: 'warning' }), seg(`${t.turn}  `), seg(t.title, { dim: !isLive })],
      right: [...end, dim(secs(t.durationMs ?? now - t.startedAt)), ...withGap(spendText(a.billing, spent, t.tokensIn, t.tokensOut))],
    })
    if (isOnPath(key, open)) {
      rows.push(...turnChildren(v, t))
      block = [start, rows.length]
    }
  }
  // Spend before the oldest turn listed: turns this mod never saw, or past the ones kept. In dollars, from where the
  // engine's estimate stood; in tokens, what the loops counted beyond the listed turns.
  const earlierUsd = a.turns[0]?.startCostUsd
  const counted = [a.main, ...a.loops].reduce((n, l) => ({ in: n.in + tokensIn(l), out: n.out + l.output }), { in: 0, out: 0 })
  const listed = a.turns.reduce((n, t) => ({ in: n.in + t.tokensIn, out: n.out + t.tokensOut }), { in: 0, out: 0 })
  const earlier = a.billing === 'plan'
    ? (counted.in > listed.in || counted.out > listed.out ? spendText('plan', undefined, counted.in - listed.in, counted.out - listed.out) : '')
    : earlierUsd !== undefined && earlierUsd >= 0.0005 ? spendText(a.billing, earlierUsd, 0, 0) : ''
  if (earlier !== '') rows.push({ line: [dim(`${GROUP}earlier`)], right: [seg(earlier)] })
  if (rows.length === 0) rows.push({ line: [dim('no turns yet')] })
  const windows = a.rateLimits.filter(limit => limit.kind !== 'spend_limit')
    .map(limit => `${RATE_LIMIT_NAMES[limit.kind] ?? limit.kind} ${wholePercent(limit.percentUsed)}%`).join(' · ')
  // One home per fact: the windows are the footer's, or Limits', or else this header's.
  const head = v.isFooterOn || limitsShown(v).length > 0 ? [seg(`${a.turn} ${a.turn === 1 ? 'turn' : 'turns'}`)]
    : a.billing === 'plan' ? (windows === '' ? [] : [seg(windows)])
    : isBilledInDollars(a.billing) && a.sessionCostUsd !== undefined ? [dim('session '), seg(usd(a.sessionCostUsd))]
    : []
  return { title: 'Turns', topRight: head, ruleRight: head, rows: fitRows(rows, room, open, block) }
}

// A name keeps at least this many cells, whatever stands beside it.
const MIN_PEER_NAME_CELLS = 10
// Without frames, this many folders, then how many more.
const MAX_FOLDERS_UNFRAMED = 2

/** What to call another session: the name the person gave it, else its last turn's title, else its id's first part. */
const peerName = (p: PeerRow) => p.name ?? (p.title || p.sessionId.slice(0, 8))

/**
 * Rows of sessions: each its label and `count`, its state, how long it has been in it. The labels share a column, cut
 * only where the widest state and time would not fit beside it; what a session waits on is cut before its state is.
 */
function peerRows(v: View, indent: string, entries: readonly { label: string; count: string; peer: PeerRow }[]): Row[] {
  const widest = (texts: string[]) => Math.max(...texts.map(cells))
  const time = (p: PeerRow) => secs(v.now - p.since)
  const inner = v.width - (v.isFramed ? 4 : 2)
  const beside = indent.length + 2 + widest(entries.map(e => (e.peer.waitingFor === undefined ? e.peer.state : `${e.peer.state}…`))) + 1 + widest(entries.map(e => time(e.peer)))
  const room = Math.max(MIN_PEER_NAME_CELLS, inner - beside)
  const labels = entries.map(({ label, count }) => (cells(label + count) <= room ? label : cutTo(label, room - cells(count))))
  const column = widest(labels.map((label, i) => label + entries[i]!.count))
  return entries.map(({ count, peer: p }, i) => ({
    line: [
      seg(`${indent}${labels[i]!}`), dim(count), seg(' '.repeat(column - cells(labels[i]! + count) + 2)),
      seg(p.state, { color: p.color }),
      ...(p.waitingFor === undefined ? [] : [dim(` · ${p.waitingFor}`)]),
    ],
    right: [dim(time(p))],
  }))
}

/**
 * The sessions of this machine by folder, one row each, the ones waiting on you first: a folder's row says what
 * its most pressing session does, and opens to every session in it by its name.
 */
function sessionsSection(v: View, itemRoom = Infinity): Section | undefined {
  const { sessions: running, open } = v
  if (running.length === 0) return undefined
  // The sessions come the most pressing first, so the folders do too, and so does each folder's own list.
  const folders = [...new Set(running.map(p => p.project))].map(project => ({ project, sessions: running.filter(p => p.project === project) }))
  const shown = v.isFramed ? folders : folders.slice(0, MAX_FOLDERS_UNFRAMED)
  const needsYou = (p: PeerRow) => v.isRoomy && (p.state === 'WAITING ON YOU' || p.state.startsWith('STUCK'))
  const folderRows = peerRows(v, '', shown.map(f => ({ label: f.project, count: ` (${f.sessions.length})`, peer: f.sessions[0]! })))
  const rows: Row[] = shown.flatMap(({ project, sessions }, i) => {
    const key = `peers/${project}`
    const folder: Row = { ...folderRows[i]!, key, opens: true }
    const first = sessions[0]!
    // Closed, the folder still says which of its sessions needs you.
    if (!isOnPath(key, open)) return [{ ...folder, notes: needsYou(first) ? [[dim(`${ITEM}${peerName(first)}`)]] : [] }]
    const items = peerRows(v, ITEM, sessions.map(p => ({ label: peerName(p), count: p.sessionId === v.ownSessionId ? ' (this)' : '', peer: p }))).map((row, j) => {
      const p = sessions[j]!
      // A session with no name has its title for one already.
      return { ...row, notes: needsYou(p) && p.name !== undefined && p.title !== '' ? [[dim(`${NOTE}└ ${p.title}`)]] : [] }
    })
    if (fitRows(items, itemRoom, open).length === items.length) return [folder, ...items]
    // Every session that fits, then how many more: none is left out unsaid.
    const kept = fitRows(items, itemRoom - 1, open)
    return [folder, ...kept, { line: [dim(`${ITEM}… ${items.length - kept.length} more`)] }]
  })
  if (shown.length < folders.length) rows.push({ line: [dim(`… ${folders.length - shown.length} more`)] })
  const head = [seg(`${running.length} active`)]
  return { title: 'Sessions', topRight: head, ruleRight: head, rows }
}

// How many rows Files has before it says how many more: in a roomy pane, in a framed one, under a title rule.
const FILES_SHOWN_ROOMY = 6
const FILES_SHOWN_FRAMED = 4
const FILES_SHOWN_UNFRAMED = 2
const LETTER_COLOR: Record<FileRow['letter'], string> = { M: 'warning', A: 'success', D: 'error', R: 'warning', U: 'error' }
// From this width each file has a bar of this many cells, its figures in columns.
const MIN_COLUMNS_FOR_FILE_BAR = 56
const FILE_BAR_CELLS = 12
const BRANCH_CELLS = 24

/** A branch as Files says it: its name, then how far it is ahead of its upstream and behind; cut, the arrows stay. */
function branchText(branch: Branch): string {
  const arrows = `${branch.ahead ? ` ↑${branch.ahead}` : ''}${branch.behind ? ` ↓${branch.behind}` : ''}`
  const room = BRANCH_CELLS - cells(arrows)
  return `${cells(branch.name) <= room ? branch.name : cutTo(branch.name, room)}${arrows}`
}

/** Each file's figures in columns as wide as the widest drawn, then a bar scaled on the largest change drawn. */
function barredFigures(files: readonly FileRow[]): (f: FileRow) => Line {
  const largest = Math.max(0, ...files.map(f => f.added + f.removed))
  const plusCells = Math.max(0, ...files.map(f => (f.added > 0 ? cells(`+${k(f.added)}`) : 0)))
  const minusCells = Math.max(0, ...files.map(f => (f.removed > 0 ? cells(`−${k(f.removed)}`) : 0)))
  const barOf = (n: number) => (n === 0 ? 0 : Math.max(1, Math.round((n / largest) * FILE_BAR_CELLS)))
  return f => {
    // An untracked file has no figures at all, git counting no lines for it.
    if (f.added + f.removed === 0) return []
    let added = barOf(f.added)
    let removed = barOf(f.removed)
    const over = added + removed - FILE_BAR_CELLS
    if (over > 0 && added >= removed) added -= over
    else if (over > 0) removed -= over
    // A file git no longer lists keeps the last figures it had, dim.
    const style = (color: string): Style => (f.isInDiff ? { color } : { dim: true })
    return [
      ...(plusCells > 0 ? [seg((f.added > 0 ? `+${k(f.added)}` : '').padStart(plusCells), style('success'))] : []),
      ...(plusCells > 0 && minusCells > 0 ? [seg(' ')] : []),
      ...(minusCells > 0 ? [seg((f.removed > 0 ? `−${k(f.removed)}` : '').padStart(minusCells), style('error'))] : []),
      seg('  '), seg('━'.repeat(added), style('success')), seg('━'.repeat(removed), style('error')),
      seg(' '.repeat(FILE_BAR_CELLS - added - removed)),
    ]
  }
}

/**
 * The files git says changed since the conversation began, each with git's own figures: the repository changed last
 * first, and in it the latest change. A repository is named once there is one to tell from the session's own.
 */
function filesSection(v: View): Section | undefined {
  const newest = (repository: RepositoryFiles) => repository.rows[0]?.changedAt ?? 0
  const repositories = v.a.files.filter(r => r.rows.length > 0 || r.unknown !== undefined).sort((x, y) => newest(y) - newest(x))
  if (repositories.length === 0) return undefined
  // A zero is left out: an untracked file has no figures at all, git counting no lines for it.
  const figures = (added: number, removed: number, isDim = false): Line => [
    ...(added > 0 ? [seg(`+${k(added)}`, isDim ? { dim: true } : { color: 'success' })] : []),
    ...(removed > 0 ? [seg(`${added > 0 ? ' ' : ''}−${k(removed)}`, isDim ? { dim: true } : { color: 'error' })] : []),
  ]
  // A row's room, as bodyLine lays it out: the margins, the letter and its space, the figures and theirs.
  const inner = v.width - (v.isFramed ? 4 : 2)
  const isNamed = repositories.length > 1 || !repositories[0]!.isStart
  // The files each repository draws, first: the bars are scaled on all of them.
  let room = v.isRoomy ? FILES_SHOWN_ROOMY : v.isFramed ? FILES_SHOWN_FRAMED : FILES_SHOWN_UNFRAMED
  const drawn: { repository: RepositoryFiles; shown: FileRow[] }[] = []
  for (const repository of repositories) {
    // A name with nothing beneath it would say less than one more in the count below.
    if (room < (isNamed ? 2 : 1)) break
    // The name and the reason take their rows from the files: the box is no taller for them.
    const shown = repository.rows.slice(0, room - (isNamed ? 1 : 0) - (repository.unknown === undefined ? 0 : 1))
    drawn.push({ repository, shown })
    room -= shown.length + (isNamed ? 1 : 0) + (repository.unknown === undefined ? 0 : 1)
  }
  const shownFiles = drawn.flatMap(({ shown }) => shown)
  // A file git no longer lists (committed, or put back) keeps the last figures it had, dim.
  const rightOf = v.width >= MIN_COLUMNS_FOR_FILE_BAR ? barredFigures(shownFiles) : (f: FileRow) => figures(f.added, f.removed, !f.isInDiff)
  const rows: Row[] = []
  for (const { repository: { root, unknown, branch }, shown } of drawn) {
    if (isNamed) {
      // With one repository listed its branch is in the header; beside a name, only where the name stays whole.
      const name = printable(projectOf(root))
      const text = branch === undefined || repositories.length === 1 ? '' : branchText(branch)
      const right = text !== '' && cells(name) + 1 + cells(text) <= inner ? [dim(text)] : []
      rows.push({ line: [dim(cutStart(name, inner))], right })
    }
    for (const f of shown) {
      const right = rightOf(f)
      const path = cutStart(f.path, inner - 2 - lineCells(right) - (right.length > 0 ? 1 : 0))
      rows.push({ key: `file/${root}/${f.path}`, diffOf: { root, file: f }, line: f.isInDiff ? [seg(f.letter, { color: LETTER_COLOR[f.letter] }), seg(` ${path}`)] : [dim(`${f.letter} ${path}`)], right })
    }
    if (unknown !== undefined) rows.push({ line: [dim(`not read: ${unknown}`)] })
  }
  const shownCount = shownFiles.length
  const all = repositories.flatMap(repository => repository.rows)
  if (shownCount < all.length) rows.push({ line: [dim(`… ${all.length - shownCount} more`)] })
  const total = figures(all.reduce((n, f) => n + f.added, 0), all.reduce((n, f) => n + f.removed, 0))
  const head: Line = all.length === 0 ? [] : [
    seg(`${all.length} ${all.length === 1 ? 'file' : 'files'}`), ...(total.length > 0 ? [dim(' · '), ...total] : []),
  ]
  // Where the branch does not fit the header goes without it, never without its figures.
  const branch = repositories.length === 1 ? repositories[0]!.branch : undefined
  const headOf = (isFramed: boolean): Line => {
    if (branch === undefined || head.length === 0) return head
    const withBranch = [seg(branchText(branch)), dim(' · '), ...head]
    return fitsTitle('Files', withBranch, v.width, isFramed) ? withBranch : head
  }
  return { title: 'Files', topRight: headOf(true), ruleRight: headOf(false), rows }
}

// This session's part in the store, for an interactive session only: undefined for a -p run or an SDK script, and
// once the session ends.
let sharing: { project: string; lastKey?: string; label?: string; since: number } | undefined
// The name the person gave this session, as its last start or prompt said it: no call of the engine answers it.
let sessionName: string | undefined

type Run = { running?: Promise<void>; isAsked: boolean }

/** One run of `work` at a time: one asked while another runs follows it, so the newest state is the last written. */
function oneAtATime(run: Run, work: () => Promise<void>): Promise<void> {
  if (run.running !== undefined) {
    run.isAsked = true
    return run.running
  }
  run.running = (async () => {
    do {
      run.isAsked = false
      await quiet(work())
    } while (run.isAsked)
  })().finally(() => { run.running = undefined })
  return run.running
}

// These two stay in this file: Anthropic's directory follows `$` only into a function declared where the hooks are.
/** Every session row in the store, by key. A plain read: a versioned one may write. */
async function readRows($: EngineInterface): Promise<Record<string, PeerRow>> {
  const keys = (await $.store.keys()).filter(key => key.startsWith(PEER_PREFIX))
  const values = await Promise.all(keys.map(key => $.store.get(key)))
  // A value this mod did not write is left out, not read.
  return Object.fromEntries(keys.flatMap((key, i) => (isRow(values[i]) ? [[key, values[i] as PeerRow]] : [])))
}

async function deleteKeys($: EngineInterface, keys: readonly string[]): Promise<void> {
  for (const key of keys) if (key.startsWith(PEER_PREFIX)) await $.store.delete(key)
}

const beatRun: Run = { isAsked: false }
function beat($: EngineInterface): Promise<void> {
  return oneAtATime(beatRun, () => beatOnce($))
}

/** This session's own row, as it is now. */
function ownRow(a: Activity, now: number, sessionId: string, shared: NonNullable<typeof sharing>): PeerRow {
  const state = sessionState(a, activeStalls(a))
  const isSameState = shared.label !== undefined && stateKind(state.label) === stateKind(shared.label)
  return {
    sessionId, name: sessionName, project: shared.project, title: a.turns[a.turns.length - 1]?.title ?? '',
    state: state.label, color: state.color, waitingFor: state.waitingFor, since: isSameState ? shared.since : now, beatAt: now,
    // Absent rather than empty, so a reader tells "not heard yet" from "none".
    ...(a.context?.tokens === undefined ? {} : { context: { tokens: a.context.tokens, window: a.context.window, ...(a.context.compactAt === undefined ? {} : { compactAt: a.context.compactAt }) } }),
    ...(a.rateLimits.length === 0 ? {} : { limits: a.rateLimits }),
  }
}

/** Write this session's row, and read the others' into `peers`. */
async function beatOnce($: EngineInterface): Promise<void> {
  if (sharing === undefined) return
  const [a, now, id] = await Promise.all([read($, activity), $.clock.now(), $.session.id()])
  // The session may have ended while this read.
  if (sharing === undefined) return
  const row = ownRow(a, now, id, sharing)
  sharing = { ...sharing, since: row.since, label: row.state }
  const key = `${PEER_PREFIX}${id}`
  // A /clear or a resume goes on under another id, and no session.start says so.
  if (sharing.lastKey !== undefined && sharing.lastKey !== key) await $.store.delete(sharing.lastKey)
  sharing = { ...sharing, lastKey: key }
  // A write not made (the lock not had in time) does not keep this session from reading the others.
  await quiet($.store.set(key, row))
  const others = byUrgency(Object.entries(await readRows($)).filter(([k, r]) => k !== key && isActive(r, now)).map(([, r]) => r))
  // Written while any other runs, so its time on the pane moves with the beat.
  if (others.length > 0 || (await read($, peers)).length > 0) await update($, peers, () => others)
}

// Files' own state, kept here and not in `$.state`: a reload or a new process starts it anew, and the rows already
// listed stay.
// When the conversation began, for an interactive session while it runs; undefined, git is asked nothing.
let filesSince: number | undefined
let startFolder = ''
let homeFolder: string | undefined
// The repository of each folder asked about, by the folder; a folder in none is asked about again.
const repositoryOf = new Map<string, string>()
// What was already changed in a repository when the conversation began, by path: a file is listed once it differs.
const filesBaselines = new Map<string, Record<string, string>>()
// The calls the engine marked read-only at their permission check, until their batch is back.
const readOnlyCalls = new Set<string>()
const GIT_TIMEOUT_MS = 5000
// No lock taken, so that a session's own `git commit` never fails on ours; no file monitor started; a path is a path.
const READING_GIT = ['git', '--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false']

const foldersToRead = new Set<string>()
let isEveryRepositoryAsked = false
const filesRun: Run = { isAsked: false }
/** Ask git what changed in the repositories of `folders`; without them, in the start folder's and every one met since. */
function readFiles($: EngineInterface, folders?: readonly string[]): Promise<void> {
  if (filesSince === undefined) return Promise.resolve()
  if (folders === undefined) isEveryRepositoryAsked = true
  for (const folder of folders ?? [startFolder]) foldersToRead.add(folder)
  return oneAtATime(filesRun, () => readFilesOnce($))
}

async function readFilesOnce($: EngineInterface): Promise<void> {
  const folders = [...foldersToRead]
  const isEveryRepository = isEveryRepositoryAsked
  foldersToRead.clear()
  isEveryRepositoryAsked = false
  const roots = new Set<string>()
  for (const folder of folders) {
    const root = await findRepository($, folder)
    if (root !== undefined) roots.add(root)
  }
  if (isEveryRepository) for (const { root } of (await read($, activity)).files) roots.add(root)
  for (const root of roots) await quiet(readRepository($, root))
}

/** The root of the working copy a folder is in; undefined for a folder in none, gone, or on a machine with no git. */
async function findRepository($: EngineInterface, folder: string): Promise<string | undefined> {
  const known = repositoryOf.get(folder)
  if (known !== undefined) return known
  const found = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd: folder, timeoutMs: GIT_TIMEOUT_MS }).catch(() => undefined)
  const root = found?.exitCode === 0 ? found.stdout.replace(/\r?\n$/, '') : ''
  if (root === '') return undefined
  repositoryOf.set(folder, root)
  return root
}

/**
 * git's list for one repository, or why there is none. Programs a repository's settings name are left out (a file
 * monitor, an external diff, a text conversion), but a clean filter runs as it does for any `git status`.
 */
async function listChanged($: EngineInterface, root: string): Promise<{ files: ChangedFile[]; branch?: Branch } | { unknown: string }> {
  // A worktree taken away has nothing changed: its rows stay, dim.
  if (!(await $.fs.exists(root))) return { files: [] }
  const [status, numstat] = await Promise.all([
    $.process.run([...READING_GIT, 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--ignore-submodules=dirty'], { cwd: root, timeoutMs: GIT_TIMEOUT_MS }),
    $.process.run([...READING_GIT, 'diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--numstat', '-z', '-M', 'HEAD'], { cwd: root, timeoutMs: GIT_TIMEOUT_MS }),
  ])
  if (status.exitCode !== 0) return { unknown: printable(status.stderr.split('\n')[0] || 'git gave no reason') }
  // With no commit yet there is no HEAD to count lines against: the files are listed without.
  const files = changedFilesOf(status.stdout, numstat.exitCode === 0 ? numstat.stdout : '')
  return status.isStdoutTruncated || files.length > MAX_CHANGED_FILES ? { unknown: `more than ${MAX_CHANGED_FILES} changed files` } : { files, branch: branchOf(status.stdout) }
}

// The engine draws no more than 100,000 characters in one drawing.
const MAX_DIFF_CHARS = 95_000

/** One file's hunks against HEAD, or why there are none to draw. Read-only, as `listChanged`. */
async function diffOfFile($: EngineInterface, root: string, file: FileRow): Promise<{ hunks: string } | { unknown: string }> {
  const at = { cwd: root, timeoutMs: GIT_TIMEOUT_MS }
  const tracked = await $.process.run([...READING_GIT, 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=dirty', '-M', 'HEAD', '--', ...(file.renamedFrom === undefined ? [] : [file.renamedFrom]), file.path], at)
  let diff = tracked
  if (tracked.stdout === '') {
    // git compares nothing for a file it does not track: such a one is held against an empty file.
    const untracked = await $.process.run([...READING_GIT, 'ls-files', '--others', '--exclude-standard', '-z', '--', file.path], at)
    if (untracked.stdout === '') return { unknown: tracked.exitCode === 0 ? 'no change against HEAD now: committed, or put back' : printable(tracked.stderr.split('\n')[0] || 'git gave no reason') }
    diff = await $.process.run([...READING_GIT, 'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--', '/dev/null', file.path], at)
  }
  const hunks = hunksOf(diff.stdout)
  if (hunks === '') return { unknown: 'no lines to show: empty, binary, or only its mode or name changed' }
  return hunks.length > MAX_DIFF_CHARS ? { unknown: `too long to draw: ${k(hunks.split('\n').length)} lines` } : { hunks }
}

// The text of the diff pane. Not in `$.state`, which outlives the process: a file's content is kept nowhere.
let openedHunks: string | undefined
let diffsAsked = 0

/** Put one file's changes in the diff pane, which the press has opened. */
async function showDiff($: EngineInterface, root: string, file: FileRow): Promise<void> {
  const asked = (diffsAsked += 1)
  openedHunks = undefined
  await update($, openedDiff, () => ({ root, path: file.path }))
  const answer = await diffOfFile($, root, file).catch(() => ({ unknown: 'git did not answer' }))
  const readAt = await $.clock.now()
  // Another file pressed meanwhile is the one to show.
  if (asked !== diffsAsked) return
  openedHunks = 'hunks' in answer ? answer.hunks : undefined
  await update($, openedDiff, () => ({ root, path: file.path, readAt, ...('unknown' in answer ? { unknown: answer.unknown } : {}) }))
}

/** When a changed file was last touched. A deletion or a rename leaves no time on the file: the folder that held it has it. */
async function touchedAt($: EngineInterface, root: string, file: ChangedFile): Promise<number> {
  const own = await $.fs.stat(`${root}/${file.path}`).catch(() => undefined)
  if (own !== undefined && file.letter !== 'D' && file.letter !== 'R') return own.mtimeMs
  for (let path = file.path; path !== '';) {
    path = path.slice(0, Math.max(0, path.lastIndexOf('/')))
    const folder = await $.fs.stat(`${root}/${path}`).catch(() => undefined)
    if (folder !== undefined) return Math.max(folder.mtimeMs, file.letter === 'R' ? own?.mtimeMs ?? 0 : 0)
  }
  return 0
}

async function readRepository($: EngineInterface, root: string): Promise<void> {
  const since = filesSince
  const listed = await listChanged($, root).catch(() => ({ unknown: 'git did not answer' }))
  const changedNow = 'files' in listed ? listed.files : []
  // A repository is often met through the command that has just written in it: at its first read, what was there
  // before the conversation is told by its time.
  const isFirstRead = 'files' in listed && !filesBaselines.has(root)
  const times = isFirstRead ? await Promise.all(changedNow.map(file => touchedAt($, root, file))) : []
  const now = await $.clock.now()
  await update($, activity, a => {
    const found = a.files.find(repository => repository.root === root) ?? { root, isStart: root === repositoryOf.get(startFolder), rows: [] }
    let changed: RepositoryFiles
    if ('unknown' in listed) changed = { ...found, unknown: listed.unknown }
    else {
      let baseline = filesBaselines.get(root)
      if (baseline === undefined) {
        // A read that began before a /clear and lands after it lists nothing: all it found is from before.
        const isSameConversation = isFirstRead && since !== undefined && since === filesSince
        baseline = signaturesOf(isSameConversation ? changedNow.filter((_, i) => times[i]! < since) : changedNow)
        filesBaselines.set(root, baseline)
      }
      changed = { root, isStart: found.isStart, rows: trackFiles(found.rows, baseline, changedNow, now), ...(listed.branch === undefined ? {} : { branch: listed.branch }) }
    }
    return { ...a, files: a.files.includes(found) ? a.files.map(repository => (repository === found ? changed : repository)) : [...a.files, changed] }
  })
}

/** The footer's instruments: model, ctx, the windows each with its reset, spend, cache, the main thread's time, then a stuck loop. */
function footerBoxes(a: Activity, now: number, who: (agentId?: string) => string): Line[] {
  // Last, so the steady boxes keep their places when it comes and goes.
  const stuck: Line[] = activeStalls(a).slice(0, 1).map(stall => [
    seg(`▲ stuck ${stall.agentId === undefined ? '' : `${who(stall.agentId)} `}${stall.tool} ×${stall.count}`, { color: 'warning' }),
  ])
  const cache = a.cache
  const cacheLeft = cache?.expiresAt === undefined ? 0 : cache.expiresAt - now
  const cacheBox: Line | undefined = !cache ? undefined
    : cacheLeft > 0 ? [dim('cache '), seg('●', { color: cacheLeft < 60_000 ? 'warning' : 'success' }), seg(` ${countdown(cacheLeft)}`)]
    : [dim('cache '), seg('○ cold', { color: 'error' }), ...(cache.recacheTokens ? [dim(` · rewrites ${k(cache.recacheTokens)}`)] : [])]

  const lastModel = [...a.live, ...a.steps].filter(s => s.agentId === undefined).map(s => s.model).pop()
  const context = a.context
  const nameOf = (kind: string) => RATE_LIMIT_NAMES[kind] ?? kind
  // Used, not left: the glossary's reading of a window; its reset beside it, when it has one.
  const windows: Line[] = a.rateLimits.map(limit => [
    dim(`${nameOf(limit.kind)} `), ...gaugeSegs(limit.percentUsed / 100, 8, heat(limit.percentUsed)), seg(` ${wholePercent(limit.percentUsed)}% used`),
    ...(limit.resetsAt === undefined ? [] : [dim(` · ${span(limit.resetsAt - now)}`)]),
  ])
  // The main thread's since the session began: a subagent's time is inside its Agent call.
  const time = a.main
  return [
    ...(lastModel ? [[dim(shortModel(lastModel))]] : []),
    ...(context?.percent === undefined ? [] : [[
      dim('ctx '), ...gaugeSegs(context.percent / 100, 12, heat(context.percent)),
      seg(` ${Math.round(context.percent)}%`), ...(context.tokens === undefined ? [] : [dim(` ${k(context.tokens)}`)]),
    ]]),
    ...windows,
    ...(a.sessionCostUsd === undefined || !isBilledInDollars(a.billing) ? [] : [[seg(usd(a.sessionCostUsd))]]),
    ...(cacheBox ? [cacheBox] : []),
    ...(time.thinkMs + time.toolsMs + time.writeMs === 0 ? [] : [[
      dim('tt '), seg(secs(time.thinkMs)), dim(' · ttu '), seg(secs(time.toolsMs)), dim(' · ot '), seg(secs(time.writeMs)),
    ]]),
    ...stuck,
  ]
}

const sectionRows = (section: Section, isFramed: boolean, open: string) =>
  (isFramed ? 2 : 1)
  + section.rows.reduce((n, row) => n + 1 + (row.notes?.length ?? 0) + (row.key === open ? row.details?.length ?? 0 : 0), 0)

export const register: Register = (on, options) => {
  const limitOf = (value: unknown) => (typeof value === 'number' && value > 0 ? value : 0)
  notifySettings = {
    isOn: options.notify !== false,
    limits: { usd: limitOf(options.agentLimitUsd), tokens: limitOf(options.agentLimitTokens) },
  }
  // A /clear or a resume in this process starts another conversation: its turns, and the pane's, start over.
  on('session.end', async ($, e, next) => {
    const wasSharing = sharing !== undefined
    // No beat may write the row back once it is gone; a /clear or a resume goes on sharing under its new id.
    if (e.reason !== 'clear' && e.reason !== 'resume') {
      sharing = undefined
      filesSince = undefined
    }
    const answered = await next(e)
    if (e.reason === 'clear' || e.reason === 'resume') {
      // Dropped before the pane starts over: what changed before the clear is not the new conversation's.
      if (filesSince !== undefined) filesSince = await $.clock.now()
      filesBaselines.clear()
      await quiet(update($, activity, () => EMPTY))
      void quiet(readFiles($))
    }
    // The last session to end clears the store; with another active, only its own row goes.
    if (wasSharing) {
      await quiet((async () => {
        // Its own row first: the scan after it may not finish inside the engine's bound.
        const own = `${PEER_PREFIX}${e.sessionId}`
        await $.store.delete(own)
        const now = await $.clock.now()
        await deleteKeys($, keysToDelete(await readRows($), own, now, true))
      })())
    }
    return answered
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'loopscope', description: 'Open the loopscope pane: the agent loop, request by request' })
    void $.ui.open({ id: PANE, title: 'loopscope' })
    sharing = undefined
    if (e.isInteractive) {
      const now = await $.clock.now()
      filesSince = now
      startFolder = e.cwd
      homeFolder = await $.env.get('HOME').catch(() => undefined)
      void quiet(readFiles($))
      sharing = { project: projectOf(e.cwd), since: now }
      // The first session to start with none other active clears the store; otherwise only the stale rows go.
      void quiet((async () => {
        const id = await $.session.id()
        await deleteKeys($, keysToDelete(await readRows($), `${PEER_PREFIX}${id}`, now, false))
        await beat($)
      })())
    }
    let ticks = 0
    $.clock.every(1000, () => {
      ticks += 1
      // Busy or idle: the other sessions drop a row not written for 30 s.
      if (ticks % AGENT_REFRESH_TICKS === 0) void quiet(beat($))
      if (isBusy()) {
        void quiet(update($, tick, n => n + 1))
        if (ticks % AGENT_REFRESH_TICKS === 0) void quiet(refreshAgents($))
        return
      }
      const isCacheDue = cacheExpiresAt !== undefined && ticks % IDLE_REDRAW_TICKS === 0
      const isLimitsDue = limitsLastResetAt !== undefined && ticks % LIMITS_REDRAW_TICKS === 0
      if (!isCacheDue && !isLimitsDue) return
      void quiet((async () => {
        // One last redraw after expiry shows the cache cold, or a window's reset passed; then the idle timer rests.
        const now = await $.clock.now()
        if (isCacheDue && cacheExpiresAt !== undefined && now > cacheExpiresAt) cacheExpiresAt = undefined
        if (isLimitsDue) limitsLastResetAt = undefined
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
      await quiet(update($, activity, a => {
        const turn = a.turn + 1
        const started: TurnRow = {
          turn, title: turnTitle(e.text), startedAt: now, startCostUsd: a.sessionCostUsd,
          tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, modelMs: 0, thinkMs: 0, writeMs: 0, toolsMs: 0, youMs: 0, requests: 0, calls: 0, agents: 0,
          // Hooks heard before the turn began (UserPromptSubmit) are its own.
          hooksMs: a.hooks.filter(hook => hook.turn === turn).reduce((ms, hook) => ms + hook.ms, 0),
          lanes: { stepMs: FIRST_STEP_MS, rows: [{ samples: '' }] },
        }
        // Only the latest turns keep their lanes.
        const kept = a.turns.map(({ lanes, ...t }) => (lanes === undefined || t.turn <= turn - MAX_LANE_TURNS ? t : { ...t, lanes }))
        return { ...a, turn, turns: [...kept, started].slice(-MAX_TURNS) }
      }))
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
      return withTurn(closed, closed.turn, t => ({ ...t, durationMs: now - t.startedAt, end: e.reason }))
    }))
    if (e.agentId === undefined) {
      readOnlyCalls.clear()
      void quiet(refreshAgents($))
      void quiet(readFiles($))
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.state', async ($, e, next) => {
    try {
      const now = await $.clock.now()
      const isPermissionWait = e.status === 'waiting' && e.waitingFor === 'permission prompt'
      // Every wait for the chip, kept apart from the permission wait the figures time.
      const waitingFor = e.status === 'waiting' ? e.waitingFor ?? 'input needed' : undefined
      await update($, activity, a => ({
        ...trackWaiting(a, isPermissionWait, now),
        engineStatus: e.status,
        personWait: waitingFor === undefined ? undefined
          : a.personWait?.waitingFor === waitingFor ? a.personWait : { waitingFor, since: now },
      }))
      // A wait reaches the other sessions now, not at the next beat.
      void quiet(beat($))
    } catch {}
    return next(e)
  })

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
        // What fills it is kept until the next breakdown.
        context: { ...a.context, ...context },
        contextFills: e.changed.includes('context') && context.tokens !== undefined ? [...a.contextFills, context.tokens].slice(-MAX_CONTEXT_FILLS) : a.contextFills,
        rateLimits,
        // A positive estimate is a response billed already: a resumed session with a key is known at once.
        billing: billingOf(a.billing, rateLimits, a.steps.length > 0 || (e.cost?.usd ?? 0) > 0),
        sessionCostUsd: e.cost?.usd ?? a.sessionCostUsd,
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
      startedAt: 0, turn: 0, reqNo: 0, phase: 'waiting', thinkingChars: 0, textChars: 0, inputChars: 0,
      phaseSince: 0, thinkMs: 0, writeMs: 0,
    }
    try {
      live.startedAt = await $.clock.now()
      live.phaseSince = live.startedAt
      liveSteps.add(key)
      const now = live.startedAt
      const loop = e.agentId ?? 'main'
      await update($, activity, a => {
        // The same values on a second run of this update.
        live.turn = a.turn
        live.reqNo = (a.reqCounts[loop] ?? 0) + 1
        return {
          ...endOpenTools(a, e.agentId, now),
          reqCounts: { ...a.reqCounts, [loop]: live.reqNo },
          live: [...a.live.filter(l => l.key !== key), { ...live }].slice(-MAX_LIVE),
        }
      })
      // Not awaited: the request does not wait for it.
      void quiet(priceLoop($, e.agentId))
    } catch {}
    const startedAt = live.startedAt
    // The request's phases, for its lane.
    const spans: PhaseSpan[] = []

    const stream = next(e)
    let isStreamDone = false
    try {
      let sinceFlush = 0
      let step = await stream.next()
      while (!step.done) {
        if (live.firstTokenAt === undefined && isContent(step.value)) {
          try { live.firstTokenAt = await $.clock.now() } catch {}
        }
        // Read before the piece is passed on, as the first token is: the clock once a phase.
        const entered = PHASE_OF_CHUNK[step.value.kind]
        if (entered !== undefined && entered !== live.phase) {
          try { spans.push(closePhase(live, await $.clock.now())) } catch {}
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
        spans.push(closePhase(live, endedAt))
        const row: StepRow = {
          key, index: e.index, agentId: e.agentId, turn: live.turn, reqNo: live.reqNo,
          model: usage?.model ?? e.model, effort: live.effort,
          askedModel: usage != null && isOtherModel(usage.model, e.model) ? e.model : undefined,
          startedAt,
          durationMs: endedAt - startedAt,
          ttftMs: live.firstTokenAt === undefined ? undefined : live.firstTokenAt - startedAt,
          thinkMs: live.thinkMs,
          writeMs: live.writeMs,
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
        await update($, activity, a => paintRequest(recordStep(a, row, usage != null), row, spans))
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
        const startedAt = await $.clock.now()
        runningTools.add(id)
        if (e.isReadOnly) readOnlyCalls.add(id)
        await update($, activity, a =>
          (a.tools.some(t => t.id === id) ? a : addCall(a, toolRow(String(e.tool), e.input, id, e.agentId, startedAt, a.turn))))
      } catch {}
    }
    const decided = await next(e)
    if (id) {
      try {
        const now = await $.clock.now()
        const permission: Permission = {
          decision: decided.decision,
          source: decided.rule ?? decided.hook ?? decided.setting ?? decided.plugin,
          by: decided.rule !== undefined ? 'rule' : decided.hook !== undefined ? 'hook'
            : decided.setting !== undefined ? 'setting' : decided.plugin !== undefined ? 'plugin' : undefined,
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
        description: e.description, model: spawned.model, isBackground: e.background, turn: 0, startedAt,
        briefChars: e.prompt.length,
        status: spawned.deny !== undefined ? 'deny' : 'run',
      }
      // A resumed agent spawns again under its old id: its row starts over in place.
      await update($, activity, a => {
        // One started by a background agent in a later turn is in its parent's turn, under it.
        const parentTurn = laneTurn(a, e.parentAgentId, a.turn)
        const turn = a.turns.some(t => t.turn === parentTurn) ? parentTurn! : a.turn
        return withTurn({
          ...a,
          agents: [...a.agents.filter(ag => row.agentId === undefined || ag.agentId !== row.agentId), { ...row, turn }]
            .slice(-MAX_AGENTS),
        }, turn, t => ({ ...t, agents: t.agents + 1, ...(t.lanes === undefined ? {} : { lanes: withAgentLane(t.lanes, row) }) }))
      })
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
  on('classic.Interrupt', watchHooks)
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
  // Every surface: the label is plain words.
  on('ui.render', { component: 'AgentRow' }, async ($, e, next) => {
    hiddenAgentRows.set(e.props.id, e.props.isHidden)
    try {
      // the tick is read so the row is drawn again as its call's time passes
      const [a, now] = await Promise.all([read($, activity), $.clock.now(), read($, tick)])
      return next({ ...e, props: { ...e.props, label: agentRowLabel(a, e.props.id, e.props.label, now, notifySettings.limits) } })
    } catch {
      return next(e)
    }
  })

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
    const shownPeers = await read($, peers)
    const now = await $.clock.now()
    // Rows gone stale since the last read: a session whose reads fail would keep them otherwise.
    const others = shownPeers.filter(row => isActive(row, now))
    // This session is one of them, as it is now and not as its last beat said: the state line above is as live.
    const own = others.length === 0 || sharing?.lastKey === undefined ? undefined : ownRow(a, now, sharing.lastKey.slice(PEER_PREFIX.length), sharing)
    const sessions = own === undefined ? others : byUrgency([own, ...others])
    const width = Math.max(30, e.props.bodyColumns)
    const height = Math.max(12, e.props.scroll.bodyRows)
    const canFrame = height >= FRAMED_ROWS && e.props.placement !== 'inline'
    const { agentById, who } = whoIn(a)
    const stalls = activeStalls(a)
    // Churn is counted within the turn, and anew after a compaction: the loop no longer holds what it read before.
    // A stall already says its call repeats.
    const churn = findChurn(a.tools, Math.max(a.turns.find(t => t.turn === a.turn)?.startedAt ?? 0, ...a.compactions.map(c => c.at)))
      .filter(c => !stalls.some(stall => stall.agentId === c.agentId && stall.summary === c.summary))

    // The roomiest layout that leaves the Tools frame three rows: a full pane steps down, to title rules at last.
    // Limits goes first: a roomy pane is tried without it before the layout steps down, and title rules are tried
    // without it last.
    const isRoomyPossible = canFrame && height >= ROOMY_ROWS
    const layouts: { isFramed: boolean; isRoomy: boolean; limitsWhen: View['limitsWhen'] }[] = [
      ...(isRoomyPossible && options.footer !== true ? [{ isFramed: true, isRoomy: true, limitsWhen: 'always' as const }] : []),
      ...(isRoomyPossible ? [{ isFramed: true, isRoomy: true, limitsWhen: 'filling' as const }] : []),
      ...(canFrame ? [{ isFramed: true, isRoomy: false, limitsWhen: 'filling' as const }] : []),
      { isFramed: false, isRoomy: false, limitsWhen: 'filling' },
      { isFramed: false, isRoomy: false, limitsWhen: 'never' },
    ]
    let isFramed = false
    let sections: Section[] = []
    let windowsDrawn: LimitWindow[] = []
    for (const layout of layouts) {
      const stationKept = open.startsWith('station/') ? open.split('/')[1] : undefined
      const v: View = { a, now, width, ...layout, who, agentById, stalls, churn, open, stationKept, chatRefusal: refusal, isFooterOn: options.footer === true, limits: notifySettings.limits, sessions, ownSessionId: own?.sessionId }
      isFramed = layout.isFramed
      const isStuckOrWaiting = stalls.length > 0 || a.waiting !== undefined || a.personWait !== undefined
      const present = (list: (Section | undefined)[]) => list.filter((section): section is Section => section !== undefined)
      const rowsOf = (list: Section[], openKey: string) => list.reduce((n, section) => n + sectionRows(section, isFramed, openKey), 0)
      const sectionsOf = (view: View, itemRoom?: number) => present([
        nowSection(view, itemRoom), sessionsSection(view, itemRoom), limitsSection(view), contextSection(view), permissionsSection(view, isStuckOrWaiting, itemRoom),
      ])
      // The layout is chosen with every row closed, a folder of Sessions and a Permissions group too: a row opened
      // must not change the layout under the press and take the row away with it.
      const files = present([filesSection(v)])
      const closed = [...sectionsOf({ ...v, open: '' }), ...files]
      // The state line is one line; frames stand one blank line apart.
      const room = height - 1 - (isFramed ? 2 + closed.length : 1)
      const spare = room - rowsOf(closed, '')
      const fits = spare >= 3
      // What an open group lists takes the room Turns can spare.
      const above = sectionsOf(v, Math.max(1, spare - 3))
      sections = [...above, turnsSection(v, room - rowsOf([...above, ...files], open)), ...files]
      windowsDrawn = limitsShown(v)
      if (fits) break
    }
    const resets = windowsDrawn.flatMap(w => (w.resetsInMs !== undefined && w.resetsInMs > 0 ? [now + w.resetsInMs] : []))
    limitsLastResetAt = resets.length === 0 ? undefined : Math.max(...resets)

    const lineElement = (line: Line, key: number) => (
      <Text key={`line${key}`}>{line.map((s, i) => <Text key={`seg${i}`} color={s.color} dimColor={s.dim} bold={s.bold} inverse={s.inverse}>{s.text}</Text>)}</Text>
    )
    const press = (row: Row, isOpen: boolean) => () => {
      if (row.diffOf !== undefined) {
        // Opened in the press itself, as the person's own, and filled once git has answered.
        void $.ui.open({ id: DIFF_PANE, title: 'diff', focus: true, closeOnEscape: true })
        void quiet(showDiff($, row.diffOf.root, row.diffOf.file))
        return
      }
      const path = row.target ?? row.key!
      void update($, expanded, current => (current === path ? row.closedTo ?? parentPath(path) : path))
      // The person's own press may move the transcript to the call's row. Where none scrolls, or the row is in
      // another view (a subagent's), the engine says no and nothing moves.
      if (isOpen) return
      // Called in the press itself: the engine moves the view only as the answer to the person's own input.
      const moving = row.viewAgentId !== undefined ? $.ui.view({ agentId: row.viewAgentId })
        : row.transcriptId !== undefined ? $.ui.scroll({ to: { requestId: row.transcriptId }, block: 'center' })
        : undefined
      if (moving === undefined) return
      void update($, chatRefusal, () => '')
      const refused = moving.then(moved => moved.deny ?? '', error => (error instanceof Error ? error.message : String(error)))
      void quiet(refused.then(reason => update($, chatRefusal, () => reason)))
    }

    const drawSection = (section: Section, index: number) => {
      const top = titleLine(section.title, (isFramed ? section.topRight : section.ruleRight ?? section.topRight) ?? [], width, isFramed)
      const rows = section.rows.flatMap((row, i) => {
        const isButton = row.key !== undefined
          && ((row.details?.length ?? 0) > 0 || row.target !== undefined || row.opens === true || row.viewAgentId !== undefined || row.diffOf !== undefined)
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
          {isFramed && lineElement(closingLine(section.bottomLeft, width), 1)}
        </Box>
      )
    }
    const state = stateLine(a, now, sessionState(a, stalls))
    return (
      <Box flexDirection="column">
        {lineElement(bodyLine(state.left, state.right, width, false, false), -1)}
        {sections.map(drawSection)}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: DIFF_PANE }, async ($, e) => {
    const { Box, Code, Text } = $.ui.resolve(e)
    const shown = await read($, openedDiff)
    const width = Math.max(30, e.props.bodyColumns)
    const isRead = shown?.readAt !== undefined
    return (
      <Box flexDirection="column">
        <Text bold>{shown === null ? 'No file pressed yet.' : cutStart(printable(`${projectOf(shown.root)}/${shown.path}`), width)}</Text>
        <Text dimColor wrap="truncate-end">{isRead ? `against HEAD at ${clockTime(shown.readAt!)} · esc closes` : shown === null ? ' ' : 'reading…'}</Text>
        {isRead && openedHunks === undefined && <Text>{shown.unknown ?? 'press the file again to read it'}</Text>}
        {isRead && openedHunks !== undefined && <Box flexDirection="column" overflowY="scroll"><Code format="diff" path={shown.path} source={openedHunks} /></Box>}
      </Box>
    )
  })
}
