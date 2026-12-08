import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, TurnStepChunk } from 'claude-code'

import type {
  Activity, AgentRow, CacheState, LiveStep, LoopTotals, Permission, Phase, StepRow, ToolRow, Totals,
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

const NO_TOTALS: Totals = {
  requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tools: 0, toolErrors: 0, lastPromptTokens: 0,
}
const EMPTY: Activity = { turn: 0, live: [], steps: [], tools: [], agents: [], main: NO_TOTALS, loops: [] }
// Change the tag when Activity's fields change: an old stored value is declined.
const activity = atom({ plugin: 'loopscope', key: 'activity' } as const, EMPTY, {
  shape: 'activity-3',
})
const tick = atom({ plugin: 'loopscope', key: 'tick' } as const, 0)

// What is running now, for the 1 s timer: only redraw while something moves.
// A running subagent keeps it going through its own steps and tools.
const liveSteps = new Set<string>()
const runningTools = new Set<string>()
const isBusy = () => liveSteps.size + runningTools.size > 0
// The main conversation's cache expiry, so the idle timer knows whether a countdown is on screen.
let cacheExpiresAt: number | undefined

// Bookkeeping never breaks the session: its failures are dropped.
const quiet = (work: Promise<unknown>) => work.catch(() => undefined)

// shortcut: temporary probe of the real window, pane and footer sizes, shown on the pane's first line;
// delete once the 0.2 layout is calibrated.
const sizes: { window?: string; pane?: string; footer?: string } = {}
function recordSize(part: 'window' | 'pane' | 'footer', text: string): boolean {
  if (sizes[part] === text) return false
  sizes[part] = text
  return true
}
const windowText = (viewport?: { columns: number; rows: number; isFullscreen?: boolean }) =>
  viewport === undefined ? 'unknown'
  : `${viewport.columns}×${viewport.rows}${viewport.isFullscreen === undefined ? '' : viewport.isFullscreen ? ' fullscreen' : ' main screen'}`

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

// A request with usage counts toward its loop; one cut short (no usage) is listed but adds nothing.
function recordStep(a: Activity, row: StepRow, hasUsage: boolean): Activity {
  if (!hasUsage) return { ...a, steps: [...a.steps, row].slice(-MAX_STEPS) }
  const before = loopTotals(a, row.agentId)
  const isMiss = before.requests > 0 && row.cacheRead < before.lastPromptTokens * CACHE_MISS_SHARE
  const done = isMiss ? { ...row, cacheMissTokens: before.lastPromptTokens - row.cacheRead } : row
  return withLoop({ ...a, steps: [...a.steps, done].slice(-MAX_STEPS) }, row.agentId, t => ({
    ...t,
    requests: t.requests + 1,
    input: t.input + row.input,
    output: t.output + row.output,
    cacheRead: t.cacheRead + row.cacheRead,
    cacheWrite: t.cacheWrite + row.cacheWrite,
    lastStop: row.stop,
    lastPromptTokens: row.input + row.cacheRead + row.cacheWrite,
  }))
}

const changeTool = (a: Activity, id: string, change: (t: ToolRow) => ToolRow): Activity => ({
  ...a,
  tools: a.tools.map(t => (t.id === id ? change(t) : t)),
})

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

export const k = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${n}`
export const secs = (ms: number) =>
  ms < 10_000 ? `${(ms / 1000).toFixed(1)}s`
  : ms < 60_000 ? `${Math.round(ms / 1000)}s`
  : `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`
const countdown = (ms: number) => (ms >= 120_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.ceil(ms / 1000)}s`)
const usd = (n: number) => `~$${n < 10 ? n.toFixed(2) : n.toFixed(1)}`
const clip = (text: string, width: number) =>
  text.length > width ? text.slice(0, Math.max(1, width - 1)) + '…' : text
const firstSentence = (text: string) => text.split(/(?<=\.)\s/)[0] ?? text
const shortModel = (model: string) => model.replace(/^claude-/, '').replace(/-\d{8}$/, '')
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0)

function totalsText(t: Totals): string {
  const prompt = t.input + t.cacheRead + t.cacheWrite
  return `${t.requests} req${t.lastStop ? ` · ${t.lastStop}` : ''} · out ${k(t.output)} · prompt ${k(prompt)} (${pct(t.cacheRead, prompt)}% cached)`
    + (t.tools > 0 ? ` · ${t.tools} tools${t.toolErrors > 0 ? `, ${t.toolErrors} failed` : ''}` : '')
}

function cacheLine(cache: CacheState, now: number): { text: string; color: string } {
  const cause = cache.lastMissCauses?.length ? ` · last miss: ${cache.lastMissCauses.join(', ')}` : ''
  const left = cache.expiresAt === undefined ? 0 : cache.expiresAt - now
  if (left > 0) {
    return { text: `Cache warm · ${cache.ttl} · cold in ${countdown(left)}${cause}`, color: left < 60_000 ? 'warning' : 'success' }
  }
  const rewrite = cache.recacheTokens ? ` · next request rewrites ${k(cache.recacheTokens)}` : ''
  return { text: `Cache cold${rewrite}${cause}`, color: 'error' }
}

function permissionLine(t: ToolRow, now: number): string | undefined {
  const p = t.permission
  const judge = p?.judge
  const verdict = judge && judge.decision !== 'ask'
    ? `auto mode ${judge.decision === 'allow' ? 'allowed' : 'denied'}${judge.reason ? `: ${judge.reason}` : ''}`
    : undefined
  if (t.status === 'deny') {
    if (verdict !== undefined) return verdict
    if (p?.decision === 'ask') return `refused when asked${p.reason ? `: ${p.reason}` : ''}`
    const why = t.denied ?? p?.reason
    return `${p?.source ? `denied by ${p.source}` : 'denied'}${why ? `: ${why}` : ''}`
  }
  if (p === undefined || (p.decision === 'allow' && verdict === undefined)) return undefined
  const approver = verdict ?? (p.approver === 'host' ? 'host' : 'you')
  if (t.ranAt === undefined) {
    return t.status === 'run' ? `awaiting ${verdict ? 'auto mode' : approver} · ${secs(now - t.startedAt)}` : undefined
  }
  const ran = t.durationMs === undefined ? '' : ` · ran ${secs(t.durationMs - (t.ranAt - t.startedAt))}`
  const asked = verdict ?? `${approver} approved${p.source ? ` (asked by ${p.source})` : ''}`
  return `${asked} · waited ${secs(t.ranAt - t.startedAt)}${ran}`
}

export const register: Register = on => {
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
      await quiet(update($, activity, a => ({ ...a, turn: a.turn + 1, turnStartedAt: now, turnEndedAt: undefined })))
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      const now = await $.clock.now()
      await quiet(update($, activity, a => ({ ...a, turnEndedAt: now })))
      void quiet(refreshAgents($))
    }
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
      await update($, activity, a => ({ ...a, cache: cache ?? a.cache, sessionCostUsd: e.cost?.usd ?? a.sessionCostUsd }))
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
      await update($, activity, a => ({ ...a, live: [...a.live.filter(l => l.key !== key), { ...live }].slice(-MAX_LIVE) }))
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
          durationMs: endedAt - startedAt,
          ttftMs: live.firstTokenAt === undefined ? undefined : live.firstTokenAt - startedAt,
          input: usage?.input_tokens ?? 0,
          output: usage?.output_tokens ?? 0,
          cacheRead: usage?.cache_read_input_tokens ?? 0,
          cacheWrite: usage?.cache_creation_input_tokens ?? 0,
          stop: String(result.stopReason ?? 'no response'),
          serverTools: (result.serverToolUses ?? []).map(use => ({
            name: use.name,
            durationMs: use.endedAt === undefined ? undefined : use.endedAt - use.startedAt,
          })),
        }
        await update($, activity, a => recordStep(a, row, usage != null))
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

  on('tool.call', async ($, e, next) => {
    let startedAt: number | undefined
    try {
      startedAt = await $.clock.now()
      const row: ToolRow = {
        id: e.tool_use_id, tool: String(e.tool),
        summary: summarize(e as unknown as Record<string, unknown>),
        agentId: e.agentId, startedAt, status: 'run',
      }
      runningTools.add(row.id)
      await update($, activity, a => ({ ...a, tools: [...a.tools.filter(t => t.id !== row.id), row].slice(-MAX_TOOLS) }))
    } catch {}

    let ran: Awaited<ReturnType<typeof next>>
    try {
      ran = await next(e)
    } finally {
      runningTools.delete(e.tool_use_id)
    }

    try {
      if (startedAt !== undefined) {
        const durationMs = (await $.clock.now()) - startedAt
        // The engine reports a refusal at the permission check as an error result, not a `deny`:
        // a call that never reached tool.run after a verdict other than allow was refused.
        const errorText = ran.isError && 'text' in ran && typeof ran.text === 'string' ? firstSentence(ran.text) : undefined
        const statusOf = (t?: ToolRow): ToolRow['status'] =>
          ran.deny !== undefined ? 'deny'
          : !ran.isError ? 'ok'
          : t?.ranAt === undefined && t?.permission !== undefined && t.permission.decision !== 'allow' ? 'deny'
          : 'err'
        await update($, activity, a => {
          const status = statusOf(a.tools.find(t => t.id === e.tool_use_id))
          return withLoop(
            changeTool(a, e.tool_use_id, t => ({ ...t, durationMs, status, denied: ran.deny ?? (status === 'deny' ? errorText : undefined) })),
            e.agentId,
            t => ({ ...t, tools: t.tools + 1, toolErrors: t.toolErrors + (status === 'err' ? 1 : 0) }),
          )
        })
      }
    } catch {}
    return ran
  }).catch(($, e, next) => next(e))

  // The three permission events below only watch: each returns exactly what the chain beneath decided,
  // and a failure here is skipped by the engine, leaving that decision in place.
  on('tool.check', async ($, e, next) => {
    const decided = await next(e)
    const id = e.tool_use_id
    if (id) {
      try {
        const permission: Permission = {
          decision: decided.decision,
          source: decided.rule ?? decided.hook ?? decided.setting ?? decided.plugin,
          reason: decided.reason,
          approver: e.approver,
        }
        await update($, activity, a => changeTool(a, id, t => ({ ...t, permission: { ...permission, judge: t.permission?.judge } })))
      } catch {}
    }
    return decided
  })

  on('tool.judge', async ($, e, next) => {
    const verdict = await next(e)
    try {
      const judge = { decision: verdict.decision, reason: verdict.reason, plugin: verdict.plugin }
      await update($, activity, a => changeTool(a, e.tool_use_id, t => ({
        ...t, permission: { ...(t.permission ?? { decision: 'ask' as const }), judge },
      })))
    } catch {}
    return verdict
  })

  on('tool.run', async ($, e, next) => {
    try {
      const ranAt = await $.clock.now()
      await update($, activity, a => changeTool(a, e.tool_use_id, t => ({ ...t, ranAt })))
    } catch {}
    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const startedAt = await $.clock.now()
    const spawned = await next(e)
    try {
      const row: AgentRow = {
        toolUseId: e.tool_use_id, agentId: spawned.agentId, parentAgentId: e.parentAgentId,
        type: e.fork ? 'fork' : spawned.teammateId ? 'teammate' : e.subagentType,
        description: e.description, model: spawned.model, isBackground: e.background, startedAt,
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
    try {
      // Snapshot the cost now: the engine drops a finished agent from its list later.
      await quiet(refreshAgents($))
      const now = await $.clock.now()
      await update($, activity, a => ({
        ...a,
        agents: a.agents.map(ag =>
          ag.agentId === e.agentId
            ? { ...ag, status: e.status, durationMs: ag.durationMs ?? now - ag.startedAt }
            : ag,
        ),
      }))
    } catch {}
    return next(e)
  }).catch(($, e, next) => next(e))

  // Probe only: the status line is drawn exactly as the engine would.
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    try {
      const isWindowNew = recordSize('window', windowText(e.viewport))
      const isFooterNew = recordSize('footer', `${e.props.columns} cols · ${e.props.maxRows} rows${e.props.isManaged ? ' · managed' : ''}${e.props.text === null ? ' · no command output' : ''}`)
      // the pane shows the footer's size: redraw it when that changes
      if (isWindowNew || isFooterNew) void quiet(update($, tick, n => n + 1))
    } catch {}
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const a = await read($, activity)
    await read($, tick) // redraw on the timer while something runs
    const now = await $.clock.now()
    const width = Math.max(30, e.props.bodyColumns)
    const height = Math.max(12, e.props.scroll.bodyRows)
    const isRoomy = height >= 30
    recordSize('window', windowText(e.viewport))
    recordSize('pane', `${e.props.bodyColumns}×${e.props.scroll.bodyRows} ${e.props.placement}`)
    const sizesLine = `sizes · window ${sizes.window} · pane ${sizes.pane} · footer ${sizes.footer ?? 'not drawn yet'}`

    const agentById = new Map(a.agents.filter(ag => ag.agentId).map(ag => [ag.agentId!, ag]))
    const who = (agentId?: string) =>
      agentId === undefined ? 'main' : (agentById.get(agentId)?.type ?? agentId.slice(0, 6))

    const row = (icon: string, color: string, text: string, isDone = false) => (
      <Box>
        <Text color={color}>{icon} </Text>
        <Text dimColor={isDone}>{clip(text, width - 2)}</Text>
      </Box>
    )
    const note = (text: string, color?: string) =>
      color ? <Text color={color}>{clip(`    ${text}`, width)}</Text> : <Text dimColor>{clip(`    ${text}`, width)}</Text>
    const title = (text: string) => <Text bold color="claude">{text}</Text>

    const cost = a.sessionCostUsd === undefined ? '' : ` · ${usd(a.sessionCostUsd)} session`
    const turnLine =
      a.turnStartedAt === undefined ? 'No turns yet'
      : a.turnEndedAt === undefined ? `Turn ${a.turn} · running ${secs(now - a.turnStartedAt)}${cost}`
      : `Turn ${a.turn} · done in ${secs(a.turnEndedAt - a.turnStartedAt)}${cost}`
    const cache = a.cache && cacheLine(a.cache, now)

    const liveRows = a.live.slice(-4).map(l => {
      const what =
        l.phase === 'thinking' ? `thinking ${k(l.thinkingChars)} chars`
        : l.phase === 'writing' ? `writing ${k(l.textChars)} chars`
        : l.phase === 'calling' ? `calling ${l.tool ?? '?'} (${k(l.inputChars)} chars of args)`
        : 'waiting for the response'
      const model = shortModel(l.model) + (l.effort ? `·${l.effort}` : '')
      return row('▶', 'warning', `${who(l.agentId)} #${l.index} ${model}  ${what} · ${secs(now - l.startedAt)}`)
    })

    // Agents: the main thread, each subagent indented under its parent, then loops no spawn announced
    // (engine forks, workflow agents) with what they spent.
    const depthOf = (ag: AgentRow) => {
      let depth = 0
      for (let p = ag.parentAgentId; p !== undefined && depth < 4; p = agentById.get(p)?.parentAgentId) depth += 1
      return depth
    }
    const loopOf = (agentId?: string) => (agentId === undefined ? undefined : a.loops.find(l => l.agentId === agentId))
    const agentRows = a.agents.slice(isRoomy ? -6 : -3).map(ag => {
      const icon = { run: '⟳', completed: '✓', failed: '✗', stopped: '■', deny: '⊘' }[ag.status]
      const color = ag.status === 'run' ? 'warning' : ag.status === 'completed' ? 'success' : 'error'
      const took = secs(ag.durationMs ?? now - ag.startedAt)
      const spent = loopOf(ag.agentId)
      const stats = spent ? ` · ${totalsText(spent)}` : ''
      const price = ag.costUsd === undefined ? '' : ` · ${usd(ag.costUsd)}`
      const indent = '  '.repeat(depthOf(ag))
      return row(icon, color, `${indent}${ag.type} · ${ag.description}${stats}${price} · ${took}`, ag.status !== 'run')
    })
    const unannounced = a.loops.filter(l => !agentById.has(l.agentId)).slice(-2)
      .map(l => row('·', 'suggestion', `other ${l.agentId.slice(0, 6)} · ${totalsText(l)}`, true))
    const hasAgents = agentRows.length + unannounced.length > 0
    const mainRow = hasAgents && a.main.requests > 0
      ? [row('◆', 'claude', `main · ${totalsText(a.main)}`, true)]
      : []

    // Two lines each: what came out first, what went in second.
    const stepRows = a.steps.slice(isRoomy ? -4 : -2).flatMap(s => {
      // Generation time leaves out the wait for the first token and the time the API spent running server tools.
      const serverMs = s.serverTools.reduce((sum, t) => sum + (t.durationMs ?? 0), 0)
      const genMs = s.durationMs - (s.ttftMs ?? 0) - serverMs
      const rate = genMs > 0 && s.output > 0 ? ` · ${Math.round(s.output / (genMs / 1000))} t/s` : ''
      const ttft = s.ttftMs === undefined ? '' : ` · ttft ${secs(s.ttftMs)}`
      const server = s.serverTools.length > 0
        ? ` · server: ${s.serverTools.map(t => (t.durationMs === undefined ? t.name : `${t.name} ${secs(t.durationMs)}`)).join(', ')}`
        : ''
      const miss = s.cacheMissTokens === undefined ? '' : ` · ⚠ cache miss: rewrote ${k(s.cacheMissTokens)}`
      return [
        row('•', 'suggestion', `${who(s.agentId)} #${s.index} ${shortModel(s.model)}${ttft} · out ${k(s.output)}${rate} · ${s.stop} · ${secs(s.durationMs)}`, true),
        note(`in ${k(s.input)} · cache ↓${k(s.cacheRead)} ↑${k(s.cacheWrite)}${miss}${server}`, miss ? 'warning' : undefined),
      ]
    })

    const fixed = 1 + (cache ? 1 : 0) + 2 + liveRows.length
      + (hasAgents ? 1 + mainRow.length + agentRows.length + unannounced.length : 0)
      + (stepRows.length > 0 ? 1 + stepRows.length : 0) + 1
    // Newest tools first fill the room left, each with its permission note when it has one.
    let room = Math.max(3, height - fixed)
    const toolLines: JSX.Element[][] = []
    for (const t of [...a.tools].reverse()) {
      if (room <= 0) break
      const icon = { run: '⟳', ok: '✓', err: '✗', deny: '⊘' }[t.status]
      const color = t.status === 'run' ? 'warning' : t.status === 'ok' ? 'success' : 'error'
      const took = secs(t.durationMs ?? now - t.startedAt)
      const sub = t.agentId ? `↳${who(t.agentId)} ` : ''
      const lines = [row(icon, color, `${sub}${t.tool.replace(/^mcp__/, '')}  ${t.summary} · ${took}`, t.status !== 'run')]
      const why = permissionLine(t, now)
      if (why !== undefined && room >= 2) lines.push(note(why, t.status === 'deny' ? 'error' : undefined))
      room -= lines.length
      toolLines.unshift(lines)
    }

    return (
      <Box flexDirection="column">
        <Text dimColor wrap="wrap">{sizesLine}</Text>
        <Text bold>{clip(turnLine, width)}</Text>
        {cache && <Text color={cache.color}>{clip(cache.text, width)}</Text>}
        {title('Now')}
        {liveRows.length === 0 ? <Text dimColor>Idle</Text> : liveRows}
        {hasAgents && title('Agents')}
        {hasAgents && mainRow}
        {hasAgents && agentRows}
        {hasAgents && unannounced}
        {stepRows.length > 0 && title('Model requests')}
        {stepRows}
        {title('Tools')}
        {toolLines.length === 0 ? <Text dimColor>No tools yet</Text> : toolLines.flat()}
      </Box>
    )
  })
}
