import type { AgentInfo, TurnUsage } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'loopscope',
  component: 'Pane',
  requestId: 'loopscope',
  props: {
    title: 'loopscope',
    isFocused: false,
    bodyColumns: 120,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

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

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Bash\s+git status/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Edit\s+b\/c\.ts/ })).toBeDefined()
  // 800 tokens over the 2 s after the first token, not over the whole 3 s
  expect((await ui.find({ type: 'Text', text: /out 800/ }))?.text)
    .toBe('main #0 opus-5-5 · ttft 1.0s · out 800 · 400 t/s · end_turn · 3.0s')
  expect(await ui.find({ type: 'Text', text: /in 1k · cache ↓208k ↑3k/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /Idle/ }))?.text).toBe('Idle')
  await ui.unmount()
})

test('an empty session draws placeholders', async ($, on) => {
  mock.clock(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /No turns/ }))?.text).toBe('No turns yet')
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
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /echo uno/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /echo due/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /y\/z\.md/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /⟳/ })).toBeUndefined()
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
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Idle/ }))?.text).toBe('Idle')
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

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // the second request read 1k of the 50k the first one cached
  expect((await ui.findAll({ type: 'Text', text: /cache miss/ })).map(found => found.text))
    .toEqual(['    in 200 · cache ↓1k ↑52k · ⚠ cache miss: rewrote 49k'])
  expect((await ui.find({ type: 'Text', text: /^Cache/ }))?.text).toBe('Cache warm · 1h · cold in 60m · last miss: tools_changed')
  expect((await ui.find({ type: 'Text', text: /^Turn/ }))?.text).toMatch(/~\$1\.23 session$/)
  await ui.unmount()

  await clock.advance(3_600_001)
  const later = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await later.find({ type: 'Text', text: /^Cache/ }))?.text).toBe('Cache cold · last miss: tools_changed')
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
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // 1000 tokens over the 2 s left after the advisor's 3 s
  expect((await ui.find({ type: 'Text', text: /out 1k/ }))?.text).toMatch(/ · out 1k · 500 t\/s · end_turn · 5\.0s$/)
  expect(await ui.find({ type: 'Text', text: /server: advisor 3\.0s/ })).toBeDefined()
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
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const cacheText = async () => (await ui.find({ type: 'Text', text: /^Cache/ }))?.text
  expect(await cacheText()).toBe('Cache warm · 5m · cold in 100s')
  await clock.advance(15_000)
  expect(await cacheText()).toBe('Cache warm · 5m · cold in 85s')
  await clock.advance(90_000)
  expect(await cacheText()).toBe('Cache cold')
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

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /find auth/ }))?.text)
    .toMatch(/^Explore · find auth · 1 req · end_turn · out 300 · prompt 21k \(0% cached\) · ~\$0\.21 · /)
  expect((await ui.find({ type: 'Text', text: /read docs/ }))?.text).toMatch(/^ {2}Explore · read docs · /)
  expect(await ui.find({ type: 'Text', text: /^main · 1 req · end_turn · out 5/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^other fork-z · 1 req/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Explore #0 sonnet-5-5/ })).toBeDefined()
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

  await $.tool.call({ tool: 'Bash', command: 'npm run build' })
  await $.tool.call({ tool: 'Bash', command: 'git push --force' })
  // an ask with nobody to answer it, as in a test, is refused
  await $.tool.call({ tool: 'Bash', command: 'rm -rf build' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const notes = (await ui.findAll({ type: 'Text', text: /^ {4}/ })).map(found => found.text)
  expect(notes).toEqual([
    '    auto mode allowed: builds only touch dist/ · waited 5.0s · ran 0.4s',
    '    denied by Bash(git push:*): Permission to use Bash has been denied.',
    '    refused when asked: Bash needs approval',
  ])
  expect(await ui.findAll({ type: 'Text', text: '⊘ ' })).toHaveLength(2)
  await ui.unmount()
})

test('a narrow, short pane keeps every line inside its width', async ($, on) => {
  mock.clock(on)
  on('tool.call', () => ({ result: {} }))
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'ok' }
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(10, 5, 0, 900) }
  })
  for (let i = 0; i < 10; i += 1) await $.tool.call({ tool: 'Bash', command: `echo a fairly long command number ${i}` })
  const stream = $.turn.step({ turnId: 't5', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  while (!(await stream.next()).done) {}

  const ui = await $.ui.mount({
    ...PANE, surface: 'terminal',
    props: { ...PANE.props, bodyColumns: 30, scroll: { offset: 0, bodyRows: 12 } },
  })
  // the temporary sizes probe wraps on purpose
  const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text).filter(text => !text.startsWith('sizes ·'))
  expect(texts.length).toBeGreaterThan(5)
  for (const text of texts) expect(text.length).toBeLessThanOrEqual(30)
  await ui.unmount()
})
