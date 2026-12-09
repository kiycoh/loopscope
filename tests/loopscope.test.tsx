import type { AgentInfo, TurnUsage } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { addFriction, cells, contextSources, findChurn, findStalls, hashCall, requestsUntilCompaction, suggestRule, wrap } from '../hooks/register'

const WIDTH = 60
const pane = (columns = WIDTH, rows = 40, placement: 'dock' | 'inline' | 'full' = 'dock') => ({
  plugin: 'loopscope',
  component: 'Pane',
  requestId: 'loopscope',
  surface: 'terminal',
  props: { title: 'loopscope', isFocused: false, bodyColumns: columns, placement, scroll: { offset: 0, bodyRows: rows }, view: {} },
} as const)

type Mounted = { findAll: (query: { type: string; text?: RegExp | string }) => Promise<{ text?: string }[]> }
// The pane's whole lines: each is one Text holding the colored runs of a frame line or a row. A pressable row is one
// cell narrower, the terminal keeping the column at its left for the focus bar.
const linesOf = async (ui: Mounted, width = WIDTH) =>
  (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '').filter(text => cells(text) === width || cells(text) === width - 1)
const lineWith = async (ui: Mounted, pattern: RegExp, width = WIDTH) => (await linesOf(ui, width)).find(line => pattern.test(line))

const usage = (input: number, output: number, cacheRead: number, cacheWrite: number, model = 'claude-opus-5-5'): TurnUsage => ({
  input_tokens: input, output_tokens: output,
  cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite, model,
})

type Session = {
  tool: { call: (input: never) => Promise<unknown> }
  classic: { PostToolUse: (e: never) => Promise<unknown>; PostToolUseFailure: (e: never) => Promise<unknown> }
}
let toolCalls = 0
// A tool call as a session makes it: the permission check opens it, the classic event after the run ends it.
const callTool = async ($: Session, input: Record<string, unknown>, ending: { response?: unknown; error?: string; ms?: number } = {}) => {
  const tool_use_id = typeof input.tool_use_id === 'string' ? input.tool_use_id : `tu-auto-${(toolCalls += 1)}`
  await $.tool.call({ ...input, tool_use_id } as never)
  const { tool, tool_use_id: _, agentId, ...tool_input } = input
  const ended = { tool_name: tool, tool_input, tool_use_id, duration_ms: ending.ms, agent_id: agentId }
  if (ending.error !== undefined) await $.classic.PostToolUseFailure({ ...ended, error: ending.error } as never)
  else await $.classic.PostToolUse({ ...ended, tool_response: ending.response ?? '' } as never)
}

test('a streamed request shows ttft and generation speed, tool calls show, chunks pass untouched', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('command.register', () => ({ value: { command: 'loopscope' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  on('turn.step', async function* (_, e) {
    await clock.advance(1000) // the wait for the first token
    yield { kind: 'thinking', index: 0, text: 'hmm' }
    await clock.advance(2000)
    yield { kind: 'text', index: 1, text: 'ciao' }
    return {
      turnId: e.turnId, index: e.index, answer: 'ciao', toolUses: [], stopReason: 'end_turn',
      usage: usage(1200, 800, 208_000, 3100),
    }
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await callTool($, { tool: 'Bash', command: 'git status' })
  await callTool($, { tool: 'Edit', file_path: '/a/b/c.ts', old_string: 'x', new_string: 'y', replace_all: false }, { error: 'String to replace not found.' })

  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 3 })
  const seen: string[] = []
  let step = await stream.next()
  while (!step.done) {
    seen.push(step.value.kind)
    step = await stream.next()
  }
  expect(seen).toEqual(['thinking', 'text'])
  // the response reaches the caller whole: usage, stop reason and answer
  expect(step.value).toMatchObject({ answer: 'ciao', stopReason: 'end_turn', usage: { output_tokens: 800 } })

  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /Bash {2}git status/)).toBeDefined()
  expect(await lineWith(ui, /✗ Edit {2}b\/c\.ts/)).toBeDefined()
  // 800 tokens over the 2 s after the first token, not over the whole 3 s
  expect(await lineWith(ui, /#0/)).toMatch(/^ #0 opus-5-5 {2}ttft 1\.0s {2}800 out {2}400 t\/s +3\.0s  $/)
  expect(await lineWith(ui, /^╭─ loopscope/)).toBeDefined()
  expect(await lineWith(ui, /no turns yet/)).toBeDefined()
  // frame lines are exactly as wide as the pane; a pressable row leaves the Button's own column, so it never wraps
  for (const line of await linesOf(ui)) expect(cells(line)).toBe(/^[╭╰]/.test(line) || line.trim() === '' || line.includes('no turns yet') ? WIDTH : WIDTH - 1)

  await ui.press({ key: 'step:main:t1:0' })
  expect(await lineWith(ui, /prompt/)).toMatch(/├ prompt {3}212k · new 1k · read 208k · wrote 3k/)
  expect(await lineWith(ui, /output/)).toMatch(/└ output {3}800 · stop end_turn/)
  await ui.unmount()
})

test('an empty session draws placeholders', async ($, on) => {
  mock.clock(on)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /no turns yet/)).toBeDefined()
  expect(await lineWith(ui, /no tools yet/)).toBeDefined()
  await ui.unmount()
})

test('parallel tool calls each keep their row and finish', async ($, on) => {
  const clock = mock.clock(on)
  on('tool.call', async () => {
    await clock.advance(1)
    return { result: {} }
  })
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  await Promise.all([
    callTool($, { tool: 'Bash', command: 'echo uno' }),
    callTool($, { tool: 'Bash', command: 'echo due' }),
    callTool($, { tool: 'Read', file_path: '/x/y/z.md' }),
  ])
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /echo uno/)).toBeDefined()
  expect(await lineWith(ui, /echo due/)).toBeDefined()
  expect(await lineWith(ui, /y\/z\.md/)).toBeDefined()
  expect(await lineWith(ui, /⟳/)).toBeUndefined()
  expect(await lineWith(ui, /^╭─ Tools ─+ 3 ──$/)).toBeDefined()
  await ui.unmount()
})

test('a response stopped early closes the stream beneath and leaves no live row', async ($, on) => {
  mock.clock(on)
  let isBeneathClosed = false
  on('turn.step', async function* (_, e) {
    try {
      yield { kind: 'thinking', index: 0, text: 'uno' }
      yield { kind: 'thinking', index: 0, text: 'due' }
      return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
    } finally {
      isBeneathClosed = true
    }
  })
  const stream = $.turn.step({ turnId: 't2', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  await stream.next()
  await stream.return(undefined as never)
  expect(isBeneathClosed).toBe(true)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /▶/)).toBeUndefined()
  await ui.unmount()
})

test('a follow-up request that rewrites the cache is flagged, and the cache countdown runs out', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const replies = [usage(100, 50, 0, 50_000), usage(200, 60, 1_000, 52_000), usage(100, 70, 53_200, 500)]
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'ok' }
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: replies[e.index]! }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('session.measure', () => ({ changed: ['promptCache', 'cost'] }))

  await $.turn.start({ text: 'go', turnId: 't3' })
  for (const index of [0, 1, 2]) {
    const stream = $.turn.step({ turnId: 't3', index, model: 'claude-opus-5-5', messageCount: 1 + index })
    while (!(await stream.next()).done) {}
  }
  await $.session.measure({
    changed: ['promptCache', 'cost'], context: { window: 200_000 }, rateLimits: [], cost: { usd: 1.234 },
    promptCache: { isWarm: true, expiresAt: 1_000_000 + 3_600_000, ttl: '1h', lastMissCauses: ['tools_changed'] },
  })

  const ui = await $.ui.mount(pane())
  // the second request read 1k of the 50k the first one cached
  const misses = (await linesOf(ui)).filter(line => /cache miss/.test(line))
  expect(misses).toHaveLength(1)
  expect(misses[0]).toMatch(/^ {3}▲ cache miss · rewrote 49k + $/)
  expect(await lineWith(ui, /^╰─ cache/)).toMatch(/^╰─ cache ━+ 60m left · miss: tools_changed ─+$/)
  expect(await lineWith(ui, /^╭─ Turn 1/)).toMatch(/~\$1\.23 ──$/)
  // cache hit per request: 0%, 2%, then 99%
  expect(await lineWith(ui, /^╰─ hit/)).toMatch(/^╰─ hit ▁▁█ 99% ─+$/)
  await ui.unmount()

  await clock.advance(3_600_001)
  const later = await $.ui.mount(pane())
  expect(await lineWith(later, /^╰─ cache/)).toMatch(/^╰─ cache ○ cold · miss: tools_changed ─+$/)
  await later.unmount()
})

test('generation speed leaves out the time the API spent running server tools', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'ok' }
    await clock.advance(5000)
    return {
      turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(10, 1000, 0, 900),
      serverToolUses: [{ name: 'advisor', input: {}, startedAt: 1_000_000, endedAt: 1_003_000 }],
    } as never
  })
  const stream = $.turn.step({ turnId: 't6', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  while (!(await stream.next()).done) {}
  const ui = await $.ui.mount(pane())
  // 1000 tokens over the 2 s left after the advisor's 3 s
  expect(await lineWith(ui, /#0/)).toMatch(/ {2}1k out {2}500 t\/s +5\.0s  $/)
  expect(await lineWith(ui, /server: advisor 3\.0s/)).toBeDefined()
  await ui.unmount()
})

test('while idle, the cache countdown moves on the open pane and stops once the cache is cold', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('command.register', () => ({ value: { command: 'loopscope' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.measure', () => ({ changed: ['promptCache'] }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.measure({
    changed: ['promptCache'], context: { window: 200_000 }, rateLimits: [],
    promptCache: { isWarm: true, expiresAt: 1_000_000 + 100_000, ttl: '5m' },
  })
  const ui = await $.ui.mount(pane())
  const cacheLine = () => lineWith(ui, /^╰─ cache/)
  expect(await cacheLine()).toMatch(/ 100s left ─+$/)
  await clock.advance(15_000)
  expect(await cacheLine()).toMatch(/ 85s left ─+$/)
  await clock.advance(90_000)
  expect(await cacheLine()).toMatch(/^╰─ cache ○ cold ─+$/)
  await ui.unmount()
})

test('subagents nest under their parent with their own totals, cost and status', async ($, on) => {
  mock.clock(on)
  const agentIds: Record<string, string> = { 'find auth': 'agent-aaaa', 'read docs': 'agent-bbbb' }
  on('agent.spawn', (_, e) => ({ model: 'claude-sonnet-5-5', agentId: agentIds[e.description]! }))
  on('agent.report', () => ({ text: 'done' }))
  on('agent.list', () => ({
    value: [{ id: 'agent-aaaa', taskStatus: 'completed', cost: { usd: 0.214 } }] as unknown as AgentInfo[],
  }))
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'ok' }
    const reply = e.agentId === 'agent-aaaa' ? usage(1000, 300, 0, 20_000, 'claude-sonnet-5-5') : usage(10, 5, 0, 900)
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: reply }
  })

  const spawn = (description: string, parentAgentId?: string) => $.agent.spawn({
    tool_use_id: `tu-${description}`, prompt: description, description, subagentType: 'Explore',
    parentModel: 'claude-opus-5-5', background: false, fork: false, parentAgentId,
  } as never)
  await spawn('find auth')
  await spawn('read docs', 'agent-aaaa')
  for (const agentId of [undefined, 'agent-aaaa', 'fork-zzzz']) {
    const stream = $.turn.step({ turnId: 't4', index: 0, model: 'claude-opus-5-5', messageCount: 1, agentId })
    while (!(await stream.next()).done) {}
  }
  await $.agent.report({ agentId: 'agent-aaaa', subagentType: 'Explore', status: 'completed', text: 'found it' } as never)

  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /find auth/)).toMatch(/^ ✓ Explore {2}find auth +~\$0\.21 {2}\d/)
  expect(await lineWith(ui, /read docs/)).toMatch(/^ ⟳ {3}Explore {2}read docs/)
  expect(await lineWith(ui, /◆ main/)).toMatch(/1 req · out 5  $/)
  expect(await lineWith(ui, /other fork-z/)).toMatch(/1 req  $/)
  expect(await lineWith(ui, /Explore #0/)).toMatch(/^ Explore #0 sonnet-5-5 /)

  await ui.press({ key: 'agent:tu-find auth' })
  expect(await lineWith(ui, /requests/)).toMatch(/├ requests 1 · out 300 · prompt 21k \(0% cached\)/)
  // what went in is the task as given, what came back is the report as the hooks beneath left it
  expect(await lineWith(ui, /handoff/)).toMatch(/├ handoff {2}brief 9 chars · report 4 chars/)
  await ui.unmount()
})

test('a tool row says who allowed or refused it, and how long it waited before running', async ($, on) => {
  const clock = mock.clock(on)
  // The engine runs its own permission chain under $.tool.call: tool.check, then tool.run for an allow.
  on('turn.complete', () => ({ text: 'done' }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  on('tool.check', async (_, e) => {
    const command = String((e.input as { command: string }).command)
    if (command.startsWith('git push')) return { decision: 'deny', rule: 'Bash(git push:*)' }
    if (command.startsWith('rm')) return { decision: 'ask', reason: 'Bash needs approval' }
    // Stands in for auto mode, which a test cannot turn on: the classifier judges while the call waits.
    await $.tool.judge(e as never)
    await clock.advance(5000)
    return { decision: 'allow' }
  })
  on('tool.judge', () => ({ decision: 'allow', reason: 'builds only touch dist/' }))
  on('tool.run', async () => {
    await clock.advance(400)
    return { result: 'built' }
  })

  // the engine's own figure for the run, 0.4 s, leaves 5 s of the call's time as the wait
  await callTool($, { tool: 'Bash', command: 'npm run build', tool_use_id: 'tu-build' }, { ms: 400 })
  await $.tool.call({ tool: 'Bash', command: 'git push --force', tool_use_id: 'tu-push' } as never)
  // an ask with nobody to answer it, as in a test, is refused: no event says so, the turn's end does
  await $.tool.call({ tool: 'Bash', command: 'rm -rf build', tool_use_id: 'tu-rm' } as never)
  const open = await $.ui.mount(pane())
  expect(await lineWith(open, /asked you/)).toMatch(/└ asked you · /)
  await open.unmount()
  await $.turn.complete({ turnId: 't6', answer: 'done', durationMs: 1, reason: 'answer' } as never)

  const ui = await $.ui.mount(pane())
  const notes = (await linesOf(ui)).filter(line => line.includes('└ ')).map(line => line.replace(/ + $/, ''))
  // newest call first
  expect(notes).toEqual([
    '   └ refused when asked: Bash needs approval',
    '   └ blocked by Bash(git push:*)',
    '   └ auto: builds only touch dist/ · waited 5.0s',
  ])
  expect((await linesOf(ui)).filter(line => line.startsWith(' ⊘ '))).toHaveLength(2)

  await ui.press({ key: 'tool:tu-build' })
  expect(await lineWith(ui, /├ judge/)).toMatch(/├ judge {4}allow · builds only touch dist\//)
  expect(await lineWith(ui, /├ waited/)).toMatch(/├ waited {3}5\.0s/)
  expect(await lineWith(ui, /[├└] ran/)).toMatch(/[├└] ran {6}0\.4s/)
  await ui.unmount()
})

test('only approvals by a person count as time waited on you and toward a suggested rule', () => {
  const asked = (approver: 'person' | 'host', judge?: 'allow' | 'ask') => ({
    id: 't', tool: 'Bash', summary: 'npm test', callHash: 'h', suggestedRule: 'Bash(npm test:*)', status: 'ok' as const,
    startedAt: 0, ranAt: 8000, permission: { decision: 'ask' as const, approver, judge: judge && { decision: judge } },
  })
  let friction = { waitedOnPersonMs: 0, ranMs: 0, approvals: {} as Record<string, number> }
  for (let i = 0; i < 3; i += 1) friction = addFriction(friction, asked('person'), 10_000)
  expect(friction).toEqual({ waitedOnPersonMs: 24_000, ranMs: 6000, approvals: { 'Bash(npm test:*)': 3 } })
  // the host's answer, or auto mode's, is no wait on you and suggests nothing; their run time still counts
  expect(addFriction(friction, asked('host'), 10_000)).toEqual({ ...friction, ranMs: 8000 })
  expect(addFriction(friction, asked('person', 'allow'), 10_000)).toEqual({ ...friction, ranMs: 8000 })
  // a person after auto mode passed the call on is a person
  expect(addFriction(friction, asked('person', 'ask'), 10_000).approvals).toEqual({ 'Bash(npm test:*)': 4 })
  // a call that never ran adds nothing
  expect(addFriction(friction, { ...asked('person'), ranAt: undefined }, 10_000)).toBe(friction)
})

test('a loop repeating one failing call is flagged as stuck in the pane and above the prompt, until the turn ends', async ($, on) => {
  mock.clock(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'gave up' }))
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  await $.turn.start({ text: 'go', turnId: 't7' })
  for (let i = 0; i < 3; i += 1) {
    await callTool($, { tool: 'Bash', command: 'npm test' }, { error: 'Error: Cannot find module vitest. Require stack follows.' })
  }

  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /stuck/)).toMatch(/^ ▲ stuck\? Bash npm test · same error 3× + $/)
  expect(await lineWith(ui, /Cannot find module/)).toMatch(/└ Error: Cannot find module vitest\./)
  await ui.unmount()

  const band = await $.ui.mount({ plugin: 'loopscope', component: 'AbovePrompt', requestId: 'band', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: true } } as never)
  expect((await band.findAll({ type: 'Text' })).map(found => found.text)).toContain('▲ stuck? Bash npm test · same error 3×  ')
  expect(await band.find({ type: 'Button' })).toBeDefined()
  await band.unmount()

  await $.turn.complete({ turnId: 't7', answer: 'gave up', durationMs: 1, isAborted: false } as never)
  const after = await $.ui.mount(pane())
  expect(await lineWith(after, /stuck/)).toBeUndefined()
  await after.unmount()
})

test('a loop repeating one identical call is flagged, a command that sleeps to poll is not', async ($, on) => {
  mock.clock(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  await $.turn.start({ text: 'go', turnId: 't9' })
  for (let i = 0; i < 3; i += 1) await callTool($, { tool: 'Bash', command: 'sleep 30 && gh run view', description: `poll ${i}` })
  const polling = await $.ui.mount(pane())
  expect(await lineWith(polling, /stuck/)).toBeUndefined()
  await polling.unmount()

  // the model's wording of the call changes, the call does not
  for (let i = 0; i < 3; i += 1) await callTool($, { tool: 'Read', file_path: '/repo/README.md', description: `look ${i}` })
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /stuck/)).toMatch(/^ ▲ stuck\? Read repo\/README\.md · same call 3× + $/)
  // the stall says it: the same three reads are not listed again as churn
  expect(await lineWith(ui, /↻/)).toBeUndefined()
  await ui.unmount()
})

test('approvals stored earlier draw the allow suggestion and the time waited on you', async ($, on) => {
  mock.clock(on)
  const stored = {
    turn: 1, live: [], steps: [], agents: [], loops: [], rateLimits: [], compactions: [], hooks: [], turns: [],
    main: { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tools: 3, toolErrors: 0, lastPromptTokens: 0, lastOutputTokens: 0 },
    tools: [0, 1, 2].map(i => ({ id: `t${i}`, tool: 'Bash', summary: 'npm test', callHash: `h${i}`, startedAt: 0, status: 'ok', durationMs: 10_000, ranAt: 8000 })),
    friction: { waitedOnPersonMs: 24_000, ranMs: 6000, approvals: { 'Bash(npm test:*)': 3, 'Bash(ls)': 1 } },
  }
  on('state.get', (_, e, next) =>
    e.key === 'activity' ? { value: { value: { shape: 'activity-6', value: stored }, version: 1 } } : next(e))
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /→ allow/)).toMatch(/^  → allow Bash\(npm test:\*\)\? approved 3× + $/)
  expect(await lineWith(ui, /^╰─ waited on you/)).toMatch(/^╰─ waited on you 24s ░{8}█{2} ran 6\.0s ─+$/)
  await ui.unmount()
})

test('context shows what fills it and which tool results grew the prompt most', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('session.measure', () => ({ changed: ['context'] }))
  on('session.usage', () => ({
    value: {
      startedAt: 0, rateLimits: [],
      context: {
        window: 200_000,
        breakdown: {
          categories: [
            { id: 'system_prompt', name: 'System prompt', tokens: 12_000, kind: 'used', color: 'x', isDeferred: false },
            { id: 'messages', name: 'Messages', tokens: 61_000, kind: 'used', color: 'x', isDeferred: false },
            { id: 'free_space', name: 'Free space', tokens: 80_000, kind: 'free', color: 'x', isDeferred: false },
          ],
          memoryFiles: [{ path: '/home/me/.claude/CLAUDE.md', type: 'User', tokens: 900 }],
          mcpTools: [
            { name: 'click', serverName: 'chrome', tokens: 2_000, isLoaded: true },
            { name: 'type', serverName: 'chrome', tokens: 1_500, isLoaded: true },
            { name: 'query', serverName: 'docs', tokens: 9_000, isLoaded: false },
          ],
          skills: { totalSkills: 2, includedSkills: 2, tokens: 5_000, skillFrontmatter: [
            { name: 'review', source: 'plugin', pluginName: 'ecc', tokens: 4_000 },
            { name: 'mine', source: 'userSettings', tokens: 1_000 },
          ] },
          messageBreakdown: { attachmentsByType: [{ name: 'hook_additional_context', tokens: 3_000 }] },
        },
      },
    } as never,
  }))
  const replies = [usage(100, 900, 0, 30_000), usage(200, 1100, 31_000, 15_000)]
  on('turn.step', async function* (_, e) {
    await clock.advance(1000)
    yield { kind: 'text', index: 0, text: 'ok' }
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'tool_use', usage: replies[e.index]! }
  })
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))

  const step = async (index: number) => {
    const stream = $.turn.step({ turnId: 't8', index, model: 'claude-opus-5-5', messageCount: 1 })
    while (!(await stream.next()).done) {}
  }
  await step(0)
  await callTool($, { tool: 'Read', file_path: '/repo/src/big.ts' }, { response: 'x'.repeat(48_000) })
  await callTool($, { tool: 'Bash', command: 'npm run build' }, { response: 'y'.repeat(1_000) })
  await step(1)
  await $.session.measure({ changed: ['context'], context: { window: 200_000, tokens: 124_000, percent: 62 }, rateLimits: [] })
  await clock.advance(1)

  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /^╭─ Context/)).toMatch(/124k of 200k ──$/)
  expect(await lineWith(ui, /messages/)).toMatch(/^ messages 61k · system 12k + $/)
  // 46.2k − 30.1k − 0.9k = 15.2k new prompt tokens, 48 parts in 49 from the Read
  expect(await lineWith(ui, /\+15k/)).toMatch(/^ {2}\+15k {2}Read src\/big\.ts + $/)
  expect(await lineWith(ui, /npm run build {2}/)).toBeDefined()
  expect(await lineWith(ui, /^ *  {2}\+\d+ {2}Bash/)).toBeUndefined() // the build's 310 tokens stay under the bar
  expect(await lineWith(ui, /^╰─ ━/)).toMatch(/^╰─ ━+╌+ 62% ─+$/)

  // the baseline is every used category but the messages, itemized by source; a tool not yet loaded costs nothing
  expect(await lineWith(ui, /baseline/)).toMatch(/^ baseline 12k · skills ecc 4k · mcp chrome 4k · skills u…  $/)
  await ui.press({ key: 'sources' })
  expect(await lineWith(ui, /├ +4k {2}skills ecc/)).toBeDefined()
  expect(await lineWith(ui, /docs/)).toBeUndefined()

  await ui.press({ key: 'context' })
  expect(await lineWith(ui, /├ system/)).toMatch(/├ system {3}12k/)
  expect(await lineWith(ui, /in messages/)).toMatch(/└ in messages: hook_additional_context 3k/)
  await ui.unmount()
})

test('the footer draws its instruments only when turned on, most important first', { options: { footer: true } }, async ($, on) => {
  const NOW = Date.parse('2026-12-08T10:00:00Z')
  mock.clock(on, { now: NOW })
  on('session.measure', () => ({ changed: ['promptCache', 'cost', 'context', 'rateLimits'] }))
  await $.session.measure({
    changed: ['promptCache', 'cost', 'context', 'rateLimits'], context: { window: 200_000, tokens: 124_000, percent: 62 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 34, resetsAt: '2026-12-08T12:10:00Z' }],
    cost: { usd: 1.234 },
    promptCache: { isWarm: true, expiresAt: NOW + 38 * 60_000, ttl: '1h' },
  } as never)
  const footer = await $.ui.mount({
    plugin: 'loopscope', component: 'StatusLine', requestId: 'status', surface: 'terminal',
    props: { text: null, isManaged: false, isWorking: false, maxRows: 5, columns: 234 },
  } as never)
  const texts = (await footer.findAll({ type: 'Text' })).map(found => found.text ?? '')
  const boxes = ['ctx ━━━━━━━╌╌╌╌╌ 62% 124k', 'cache ● 38m', '~$1.23', '5h ━━━╌╌╌╌╌ 34% 2h10m']
  expect(boxes.map(box => texts.indexOf(box))).toEqual([...boxes.map(box => texts.indexOf(box))].sort((x, y) => x - y))
  for (const box of boxes) expect(texts).toContain(box)
  await footer.unmount()
})

test('without the footer option the status line is left alone', async ($, on) => {
  mock.clock(on)
  const mountFooter = (text: string | null, maxRows: number) => $.ui.mount({
    plugin: 'loopscope', component: 'StatusLine', requestId: 'status', surface: 'terminal',
    props: { text, isManaged: false, isWorking: false, maxRows, columns: 120 },
  } as never)
  const texts = async (ui: Awaited<ReturnType<typeof mountFooter>>) => (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
  const off = await mountFooter('main · 3 files', 5)
  // the engine's own status line node draws no Text in the test kit: nothing of ours is there
  expect(await texts(off)).toEqual([])
  await off.unmount()
})

test('a status line command keeps its row above the instruments, or alone in a one-row footer', { options: { footer: true } }, async ($, on) => {
  mock.clock(on)
  const mountFooter = (text: string | null, maxRows: number) => $.ui.mount({
    plugin: 'loopscope', component: 'StatusLine', requestId: 'status', surface: 'terminal',
    props: { text, isManaged: false, isWorking: false, maxRows, columns: 120 },
  } as never)
  const texts = async (ui: Awaited<ReturnType<typeof mountFooter>>) => (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
  const two = await mountFooter('main · 3 files', 5)
  expect(await texts(two)).toEqual(expect.arrayContaining(['╭ ', '╰ ']))
  await two.unmount()
  const one = await mountFooter('main · 3 files', 1)
  expect(await texts(one)).toEqual([])
  await one.unmount()
})

test('a narrow, short pane keeps every line inside its width, with every instrument on', async ($, on) => {
  const clock = mock.clock(on)
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  on('classic.Stop', async () => {
    await clock.advance(50)
    return { block: 'a fairly long reason to go on working 世界' }
  })
  on('session.compact', (_, e) => ({ messages: e.messages, tokensBefore: 168_000, tokensAfter: 41_000 }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('session.measure', () => ({ changed: ['context'] }))
  on('session.usage', () => ({
    value: {
      startedAt: 0, rateLimits: [],
      context: {
        window: 200_000,
        breakdown: {
          categories: [{ id: 'skills', name: 'Skills', tokens: 12_000, kind: 'used', color: 'x', isDeferred: false }],
          skills: { totalSkills: 1, includedSkills: 1, tokens: 12_000, skillFrontmatter: [{ name: 's', source: 'plugin', pluginName: 'a-plugin-with-a-long-name-世界', tokens: 12_000 }] },
          isAutoCompactEnabled: true, autoCompactThreshold: 160_000,
        },
      },
    } as never,
  }))
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'ok' }
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(10, 5, 0, 900 + e.index * 20_000) }
  })
  await $.turn.start({ text: 'first', turnId: 't4' })
  await $.turn.complete({ turnId: 't4', answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  await $.turn.start({ text: 'go', turnId: 't5' })
  for (let i = 0; i < 10; i += 1) await callTool($, { tool: 'Bash', command: `echo a fairly long command number ${i} 世界` })
  for (let i = 0; i < 5; i += 1) await callTool($, { tool: 'Edit', file_path: '/a/long/path/to/a/file-世界.ts', old_string: `a${i}`, new_string: 'b', tool_use_id: `tu-edit-${i}` })
  for (const index of [0, 1, 2]) {
    const stream = $.turn.step({ turnId: 't5', index, model: 'claude-opus-5-5', messageCount: 1 })
    while (!(await stream.next()).done) {}
  }
  await $.classic.Stop({ stop_hook_active: false } as never)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hello', toolUses: [] }] } as never)
  await $.session.measure({ changed: ['context'], context: { window: 200_000, tokens: 124_000, percent: 62 }, rateLimits: [] })
  await clock.advance(1)

  for (const [columns, rows] of [[30, 12], [30, 20], [44, 40]] as const) {
    const ui = await $.ui.mount(pane(columns, rows))
    const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
    // whole lines (blank ones between tool rows included), pressable rows one cell narrower
    const drawnRows = texts.filter(text => cells(text) >= columns - 1)
    expect(drawnRows.length).toBeGreaterThan(5)
    expect(drawnRows.length).toBeLessThanOrEqual(rows)
    for (const text of texts) expect(cells(text)).toBeLessThanOrEqual(columns)
    // every frame is still there, as a title rule where the pane is too short for frames
    expect(texts.some(text => text.includes('Hooks'))).toBe(true)
    // 20 rows cannot hold the frames with everything on: the pane steps down to rules, and only 40 rows has the forecast
    expect(texts.some(text => text.startsWith('╭'))).toBe(rows === 40)
    expect(texts.some(text => text.includes('compacts in ~2 req'))).toBe(rows === 40)
    if (rows === 40) {
      // opening a row keeps the layout it was pressed in, and the pane inside its height
      await ui.press({ key: 'sources' })
      const opened = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
      expect(opened.some(text => /└ +12k {2}skills a-plugin/.test(text))).toBe(true)
      expect(opened.some(text => text.startsWith('╭'))).toBe(true)
      expect(opened.filter(text => cells(text) >= columns - 1).length).toBeLessThanOrEqual(rows)
      await ui.press({ key: 'sources' })
      expect(texts.some(text => text.includes('earlier · 1: '))).toBe(true)
      // the oldest tool row drawn, opened: its details make room for themselves, or say they are cut
      const oldest = 5 - texts.filter(text => /^ . Edit {2}/.test(text)).length
      await ui.press({ key: `tool:tu-edit-${oldest}` })
      const withTool = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
      expect(withTool.some(text => /├ input {4}Edit a\/file-世界\.ts/.test(text))).toBe(true)
      expect(withTool.some(text => /├ context {2}\+0 tokens/.test(text))).toBe(true)
      expect(withTool.filter(text => cells(text) >= columns - 1).length).toBeLessThanOrEqual(rows)
    }
    await ui.unmount()
  }
})

test('pure helpers: rule suggestions stay narrow, stalls need three in a row, hashes ignore the call id', () => {
  expect(suggestRule({ tool: 'Bash', command: 'npm test' })).toBe('Bash(npm test:*)')
  expect(suggestRule({ tool: 'Bash', command: 'npm run build' })).toBe('Bash(npm run build:*)')
  expect(suggestRule({ tool: 'Bash', command: 'ls' })).toBe('Bash(ls)')
  expect(suggestRule({ tool: 'Bash', command: 'npm -v' })).toBeUndefined()
  expect(suggestRule({ tool: 'Bash', command: 'npm test && git push' })).toBeUndefined()
  expect(suggestRule({ tool: 'Bash', command: 'cat a | grep b' })).toBeUndefined()
  expect(suggestRule({ tool: 'Bash', command: 'echo $(whoami)' })).toBeUndefined()
  expect(suggestRule({ tool: 'Bash', command: 'rm build' })).toBeUndefined()
  expect(suggestRule({ tool: 'WebFetch', url: 'https://docs.example.com/x?y=1' })).toBe('WebFetch(domain:docs.example.com)')
  expect(suggestRule({ tool: 'mcp__github__get_issue' })).toBe('mcp__github__get_issue')
  expect(suggestRule({ tool: 'Edit', file_path: '/a' })).toBeUndefined()

  expect(hashCall({ tool: 'Bash', command: 'ls', tool_use_id: 'a' })).toBe(hashCall({ tool: 'Bash', command: 'ls', tool_use_id: 'b' }))
  expect(hashCall({ tool: 'Bash', command: 'ls' })).not.toBe(hashCall({ tool: 'Bash', command: 'ls -a' }))

  const row = (id: string, callHash: string, status: 'ok' | 'err', error?: string, agentId?: string) =>
    ({ id, tool: 'Bash', summary: 's', callHash, startedAt: 0, status, error, agentId })
  expect(findStalls([row('1', 'h', 'ok'), row('2', 'h', 'ok')])).toEqual([])
  expect(findStalls([row('1', 'h', 'ok'), row('2', 'h', 'ok'), row('3', 'h', 'ok')])).toMatchObject([{ count: 3, error: undefined }])
  // another loop's call in between does not break the run
  expect(findStalls([row('1', 'h', 'ok'), row('2', 'x', 'ok', undefined, 'agent'), row('3', 'h', 'ok'), row('4', 'h', 'ok')]))
    .toMatchObject([{ count: 3 }])
  expect(findStalls([row('1', 'a', 'err', 'E.'), row('2', 'b', 'err', 'E.'), row('3', 'c', 'err', 'E.')])).toMatchObject([{ count: 3, error: 'E.' }])
  expect(findStalls([row('1', 'h', 'ok'), row('2', 'h', 'ok'), row('3', 'z', 'ok')])).toEqual([])

  expect(cells('世界')).toBe(4)
  expect(cells('╭─ ▲ ⟳ ━╌')).toBe(9)
})

test('a request that fails, falls back to another model or starts slowly says so', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('classic.StopFailure', () => ({}))
  // with the session's timer running, the mocked clock moves without waiting
  on('command.register', () => ({ value: { command: 'loopscope' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('classic.SessionStart', () => ({}))
  on('turn.step', async function* (_, e) {
    // a request that failed before any message comes back with no stop reason and no usage
    if (e.index === 5) return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: null }
    await clock.advance(e.index === 3 ? 9000 : 1000) // the wait for the first token
    yield { kind: 'text', index: 0, text: 'ok' }
    return {
      turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn',
      usage: usage(100, 50, e.index === 0 ? 0 : 50_000, e.index === 0 ? 50_000 : 100, e.index === 4 ? 'claude-sonnet-5-5-20260101' : 'claude-opus-5-5-20260101'),
    }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 't10' })
  for (const index of [0, 1, 2, 3, 4, 5]) {
    const stream = $.turn.step({ turnId: 't10', index, model: 'claude-opus-5-5[1m]', messageCount: 1 + index })
    while (!(await stream.next()).done) {}
  }
  await $.classic.StopFailure({ error: 'overloaded' } as never)
  await $.turn.complete({ turnId: 't10', answer: '', durationMs: 1, reason: 'error' } as never)

  const ui = await $.ui.mount(pane(WIDTH, 60))
  // a dated id and a [1m] suffix name the same model: no fallback on the first requests
  expect((await linesOf(ui)).filter(line => line.includes('fallback'))).toEqual([expect.stringMatching(/^ {3}▲ fallback · asked for opus-5-5\[1m\] +$/)])
  expect(await lineWith(ui, /slow start/)).toMatch(/^ {3}▲ slow start · typical 1\.0s +$/)
  expect(await lineWith(ui, /#5/)).toMatch(/^ #5 opus-5-5\[1m\] {2}✗ no response +0\.0s  $/)
  expect(await lineWith(ui, /^╭─ Turn 1/)).toMatch(/✗ overloaded after \d/)
  await ui.unmount()
})

test('a compaction and the time hooks took each get a row; work done ahead and an event no hook answered do not', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('session.compact', (_, e) => ({ messages: e.messages, tokensBefore: 168_000, tokensAfter: 41_000 }))
  on('classic.UserPromptSubmit', async () => {
    await clock.advance(400)
    return { additionalContext: ['x'.repeat(1200)] }
  })
  on('classic.Stop', () => ({ block: 'the tests fail' }))
  on('classic.SubagentStart', () => ({}))
  const messages = [{ role: 'user', text: 'hello', toolUses: [] }]
  await $.session.compact({ trigger: 'precompute', messages } as never)
  await $.session.compact({ trigger: 'auto', messages } as never)
  // what the hooks beneath answered comes back as it was
  expect(await $.classic.UserPromptSubmit({ prompt: 'go' } as never)).toEqual({ additionalContext: ['x'.repeat(1200)] })
  expect(await $.classic.Stop({ stop_hook_active: false } as never)).toEqual({ block: 'the tests fail' })
  await $.classic.SubagentStart({ agent_id: 'a1', agent_type: 'Explore' } as never)

  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /compacted/)).toMatch(/^ ⇣ compacted 168k → 41k · auto +$/)
  expect(await lineWith(ui, /^╭─ Hooks/)).toMatch(/ 2 runs · 0\.4s ──$/)
  expect(await lineWith(ui, /UserPromptSubmit/)).toMatch(/^ {2}UserPromptSubmit {2}1× {2}\+1k chars +0\.4s {2}$/)
  expect(await lineWith(ui, /Stop {2}/)).toMatch(/^ {2}Stop {2}1× {2}blocked 1× +0\.0s {2}$/)
  expect(await lineWith(ui, /SubagentStart/)).toBeUndefined()
  await ui.unmount()
})

test('work done over within a turn is listed, and the turn has its own share of the cost', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('session.measure', () => ({ changed: ['cost'] }))
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  const measure = (usd: number) => $.session.measure({ changed: ['cost'], context: { window: 200_000 }, rateLimits: [], cost: { usd } } as never)
  await measure(1)
  await $.turn.start({ text: 'go', turnId: 't11' })
  for (let i = 0; i < 3; i += 1) {
    await clock.advance(10)
    await callTool($, { tool: 'Read', file_path: '/repo/auth/session.ts' })
    await callTool($, { tool: 'Bash', command: `echo ${i}` })
  }
  for (let i = 0; i < 5; i += 1) await callTool($, { tool: 'Edit', file_path: '/repo/auth/login.ts', old_string: `a${i}`, new_string: 'b' })
  await measure(1.42)

  const ui = await $.ui.mount(pane(WIDTH, 60))
  expect(await lineWith(ui, /re-read/)).toMatch(/^ {2}↻ re-read 3× {2}auth\/session\.ts +$/)
  expect(await lineWith(ui, /edited/)).toMatch(/^ {2}↻ edited 5× {2}auth\/login\.ts +$/)
  expect(await lineWith(ui, /^╭─ Turn 1/)).toMatch(/ · ~\$0\.42 of ~\$1\.42 ──$/)
  await ui.unmount()
})

test('pure helpers: churn tells ranges and edits apart, sources sum by origin, the compaction forecast needs growth', () => {
  const read = (id: string, callHash: string, fileHash = 'f', agentId?: string) =>
    ({ id, tool: 'Read', summary: 'a/b.ts', callHash, fileHash, startedAt: 10, status: 'ok' as const, agentId })
  const edit = (id: string, fileHash = 'f') => ({ ...read(id, `edit-${id}`, fileHash), tool: 'Edit' })
  // three ranges of one file are three reads, not a re-read
  expect(findChurn([read('1', 'r1'), read('2', 'r2'), read('3', 'r3')])).toEqual([])
  expect(findChurn([read('1', 'r1'), read('2', 'r1'), read('3', 'r1')])).toEqual([{ agentId: undefined, kind: 're-read', summary: 'a/b.ts', count: 3 }])
  // an edit of the file makes the next read a new one; another file's edit does not
  expect(findChurn([read('1', 'r1'), read('2', 'r1'), edit('3'), read('4', 'r1')])).toEqual([])
  expect(findChurn([read('1', 'r1'), read('2', 'r1'), edit('3', 'other'), read('4', 'r1')])).toMatchObject([{ kind: 're-read', count: 3 }])
  // each loop reads for itself, and calls from before the turn do not count
  expect(findChurn([read('1', 'r1'), read('2', 'r1', 'f', 'agent'), read('3', 'r1')])).toEqual([])
  expect(findChurn([read('1', 'r1'), read('2', 'r1'), read('3', 'r1')], 11)).toEqual([])

  expect(contextSources(undefined)).toEqual([])
  expect(contextSources({
    mcpTools: [{ name: 'a', serverName: 's', tokens: 5, isLoaded: true }, { name: 'b', serverName: 's', tokens: 7, isLoaded: true }],
    agents: [{ agentType: 'x', source: 'plugin', tokens: 20 }],
  })).toEqual([{ name: 'agents plugin', tokens: 20 }, { name: 'mcp s', tokens: 12 }])

  const step = (prompt: number, agentId?: string) => ({ agentId, input: prompt, cacheRead: 0, cacheWrite: 0 })
  const session = (prompts: number[], compactAt?: number) =>
    ({ steps: prompts.map(prompt => step(prompt)), context: { window: 200_000, tokens: prompts[prompts.length - 1], compactAt } }) as never
  // 10k a request, 50k left
  expect(requestsUntilCompaction(session([100_000, 110_000, 120_000], 170_000))).toBe(5)
  // a prompt that shrank was compacted: one growth is not a trend
  expect(requestsUntilCompaction(session([150_000, 40_000, 50_000], 170_000))).toBeUndefined()
  expect(requestsUntilCompaction(session([100_000, 110_000, 120_000]))).toBeUndefined()
})

test('each request and each turn has its cost: what the estimate of the session grew by', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  let spent = 1
  const costs: Record<string, number> = { 't1:0': 1.12, 't1:1': 1.15, 't2:0': 1.25 }
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('session.measure', () => ({ changed: ['cost'] }))
  on('session.usage', () => ({ value: { startedAt: 0, rateLimits: [], context: { window: 200_000 }, cost: { usd: spent } } as never }))
  let agentSpent = 0
  // an agent has no ledger until its first request is counted
  on('agent.list', () => ({
    value: [{ id: 'agent-aaaa', taskStatus: 'running', cost: agentSpent > 0 ? { usd: agentSpent } : undefined }] as unknown as AgentInfo[],
  }))
  on('agent.spawn', () => ({ model: 'claude-opus-5-5', agentId: 'agent-aaaa' }))
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'ok' }
    // the engine adds a request to its estimate as the response ends, before the mod is handed the result
    if (e.agentId !== undefined) {
      agentSpent += 0.05
      spent += 0.05
    } else spent = costs[`${e.turnId}:${e.index}`]!
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(100, 50, 50_000, 100) }
  })
  const step = async (turnId: string, index: number) => {
    const stream = $.turn.step({ turnId, index, model: 'claude-opus-5-5', messageCount: 1 })
    while (!(await stream.next()).done) {}
  }
  // the session had spent a dollar before this mod heard of it: the first turn starts from there
  await $.turn.start({ text: 'go', turnId: 't1' })
  await step('t1', 0)
  await step('t1', 1)
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  // the measure after the turn carries its last cents (a classifier's call, say): the turn's, no request's
  spent = 1.16
  await $.session.measure({ changed: ['cost'], context: { window: 200_000 }, rateLimits: [], cost: { usd: 1.16 } } as never)
  await $.turn.start({ text: 'more', turnId: 't2' })
  // a subagent's request is priced from the agent's own ledger, and the main thread's share leaves it out
  await $.agent.spawn({ tool_use_id: 'tu-a', prompt: 'look', description: 'look', subagentType: 'Explore', parentModel: 'claude-opus-5-5', background: false, fork: false } as never)
  const agentStream = $.turn.step({ turnId: 'ta', index: 0, model: 'claude-opus-5-5', messageCount: 1, agentId: 'agent-aaaa' })
  while (!(await agentStream.next()).done) {}
  await step('t2', 0)

  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /^ #0 .* ~\$0\.12 /)).toMatch(/ ~\$0\.12 {2}0\.0s {2}$/)
  expect(await lineWith(ui, /^ #1 /)).toMatch(/ ~\$0\.030 {2}0\.0s {2}$/)
  expect((await linesOf(ui)).filter(line => /^ #0 /.test(line)).map(line => /~\$[\d.]+/.exec(line)?.[0])).toEqual(['~$0.12', '~$0.040'])
  expect(await lineWith(ui, /^ Explore #0 /)).toMatch(/ ~\$0\.050 {2}0\.0s {2}$/)
  expect(await lineWith(ui, /^╭─ Turn 2/)).toMatch(/ · ~\$0\.090 of ~\$1\.25 ──$/)
  expect(await lineWith(ui, /earlier/)).toMatch(/^ earlier · 1: ~\$0\.16 0\.0s +$/)
  await ui.press({ key: 'turns' })
  expect(await lineWith(ui, /└ Turn 1/)).toMatch(/└ Turn 1 {3}~\$0\.16 0\.0s/)
  await ui.press({ key: 'step:main:t1:1' })
  expect(await lineWith(ui, /└ cost/)).toMatch(/└ cost {5}~\$0\.030/)
  await ui.unmount()
})

test('pressing a tool row shows its whole command, and says why the conversation did not move to the call', async ($, on) => {
  const clock = mock.clock(on)
  const command = `for f in $(git ls-files 'src/**/*.ts'); do npx eslint --fix "$f" && echo "fixed 世界 $f" >> /tmp/lint-report.txt; done; wc -l /tmp/lint-report.txt`
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('tool.check', async (_, e) => {
    await $.tool.judge(e as never)
    await clock.advance(300)
    return { decision: 'allow' }
  })
  on('tool.judge', () => ({ decision: 'allow', reason: 'Not flagged by the server-side auto mode classifier.' }))
  on('tool.run', () => ({ result: 'x' }))
  for (let i = 0; i < 6; i += 1) await callTool($, { tool: 'Bash', command: `echo ${i}` })
  await callTool($, { tool: 'Bash', command, tool_use_id: 'tu-long' })

  for (const rows of [12, 24, 40]) {
    const ui = await $.ui.mount(pane(WIDTH, rows))
    // the classifier's stock phrase is no reason: ok says as much
    expect(await lineWith(ui, /auto: /)).toMatch(/└ auto: ok · waited 0\.3s +$/)
    await ui.press({ key: 'tool:tu-long' })
    const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
    const drawn = texts.filter(text => cells(text) >= WIDTH - 1)
    const input = drawn.filter(text => /^ {3}[├└] /.test(text)).map(text => text.replace(/^ {3}[├└] (input)? +/, '').trimEnd()).join('')
    // 12 rows cannot hold the command and its verdicts: what is left out is marked, never dropped in silence
    if (rows === 12) expect(drawn.some(text => /^ {2,3}└ …/.test(text))).toBe(true)
    else expect(input).toContain(`Bash ${command}`)
    // the kit has no conversation to move: the row carries the refusal, where the pane has room for it
    expect(drawn.some(text => /└ chat {5}not moved: \S/.test(text))).toBe(rows !== 12)
    for (const text of texts) expect(cells(text)).toBeLessThanOrEqual(WIDTH)
    expect(drawn.length).toBeLessThanOrEqual(rows)
    await ui.press({ key: 'tool:tu-long' })
    await ui.unmount()
  }
  expect(wrap('abcdefgh', 3, 2)).toEqual(['abc', 'de…'])
  expect(wrap('世界世界', 4, 5)).toEqual(['世界', '世界'])
})
