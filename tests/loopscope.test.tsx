import type { AgentInfo, TurnUsage } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { addFriction, cells, findStalls, hashCall, suggestRule } from '../hooks/register'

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

test('a streamed request shows ttft and generation speed, tool calls show, chunks pass untouched', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('command.register', () => ({ value: { command: 'loopscope' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', (_, e) => (e.tool === 'Edit' ? { result: {}, isError: true } : { result: {} }))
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
  await $.tool.call({ tool: 'Bash', command: 'git status' })
  await $.tool.call({ tool: 'Edit', file_path: '/a/b/c.ts', old_string: 'x', new_string: 'y', replace_all: false })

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
  await Promise.all([
    $.tool.call({ tool: 'Bash', command: 'echo uno' }),
    $.tool.call({ tool: 'Bash', command: 'echo due' }),
    $.tool.call({ tool: 'Read', file_path: '/x/y/z.md' }),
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
  await ui.unmount()
})

test('a tool row says who allowed or refused it, and how long it waited before running', async ($, on) => {
  const clock = mock.clock(on)
  // The engine runs its own permission chain under $.tool.call: tool.check, then tool.run for an allow.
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

  await $.tool.call({ tool: 'Bash', command: 'npm run build', tool_use_id: 'tu-build' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git push --force' })
  // an ask with nobody to answer it, as in a test, is refused
  await $.tool.call({ tool: 'Bash', command: 'rm -rf build' })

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
  on('tool.call', () => ({ result: {}, isError: true, text: 'Error: Cannot find module vitest. Require stack follows.' }))
  await $.turn.start({ text: 'go', turnId: 't7' })
  for (let i = 0; i < 3; i += 1) await $.tool.call({ tool: 'Bash', command: 'npm test' })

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
  on('tool.call', () => ({ result: {}, text: 'in progress' }))
  await $.turn.start({ text: 'go', turnId: 't9' })
  for (let i = 0; i < 3; i += 1) await $.tool.call({ tool: 'Bash', command: 'sleep 30 && gh run view', description: `poll ${i}` } as never)
  const polling = await $.ui.mount(pane())
  expect(await lineWith(polling, /stuck/)).toBeUndefined()
  await polling.unmount()

  // the model's wording of the call changes, the call does not
  for (let i = 0; i < 3; i += 1) await $.tool.call({ tool: 'Read', file_path: '/repo/README.md', description: `look ${i}` } as never)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /stuck/)).toMatch(/^ ▲ stuck\? Read repo\/README\.md · same call 3× + $/)
  await ui.unmount()
})

test('approvals stored earlier draw the allow suggestion and the time waited on you', async ($, on) => {
  mock.clock(on)
  const stored = {
    turn: 1, live: [], steps: [], agents: [], loops: [], rateLimits: [],
    main: { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tools: 3, toolErrors: 0, lastPromptTokens: 0, lastOutputTokens: 0 },
    tools: [0, 1, 2].map(i => ({ id: `t${i}`, tool: 'Bash', summary: 'npm test', callHash: `h${i}`, startedAt: 0, status: 'ok', durationMs: 10_000, ranAt: 8000 })),
    friction: { waitedOnPersonMs: 24_000, ranMs: 6000, approvals: { 'Bash(npm test:*)': 3, 'Bash(ls)': 1 } },
  }
  on('state.get', (_, e, next) =>
    e.key === 'activity' ? { value: { value: { shape: 'activity-4', value: stored }, version: 1 } } : next(e))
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
  on('tool.call', (_, e) => ({ result: {}, text: e.tool === 'Read' ? 'x'.repeat(48_000) : 'y'.repeat(1_000) }))

  const step = async (index: number) => {
    const stream = $.turn.step({ turnId: 't8', index, model: 'claude-opus-5-5', messageCount: 1 })
    while (!(await stream.next()).done) {}
  }
  await step(0)
  await $.tool.call({ tool: 'Read', file_path: '/repo/src/big.ts' })
  await $.tool.call({ tool: 'Bash', command: 'npm run build' })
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

  await ui.press({ key: 'context' })
  expect(await lineWith(ui, /└ system/)).toMatch(/└ system {3}12k/)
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

test('a narrow, short pane keeps every line inside its width', async ($, on) => {
  mock.clock(on)
  on('tool.call', () => ({ result: {} }))
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'ok' }
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(10, 5, 0, 900) }
  })
  for (let i = 0; i < 10; i += 1) await $.tool.call({ tool: 'Bash', command: `echo a fairly long command number ${i} 世界` })
  const stream = $.turn.step({ turnId: 't5', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  while (!(await stream.next()).done) {}

  for (const [columns, rows] of [[30, 12], [30, 20], [44, 40]] as const) {
    const ui = await $.ui.mount(pane(columns, rows))
    const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
    // whole lines (blank ones between tool rows included), pressable rows one cell narrower
    const drawnRows = texts.filter(text => cells(text) >= columns - 1)
    expect(drawnRows.length).toBeGreaterThan(5)
    expect(drawnRows.length).toBeLessThanOrEqual(rows)
    for (const text of texts) expect(cells(text)).toBeLessThanOrEqual(columns)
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
