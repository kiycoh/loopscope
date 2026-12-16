import type { AgentInfo, TurnStepResult, TurnUsage } from 'claude-code'
import { expect, mock, test, type TestBody } from 'claude-code/testing'

import { addFriction, agentRowLabel, billingOf, overLimit, cells, contextSources, findChurn, findStalls, hashCall, hashText, listPriceDetail, parentPath, requestsUntilCompaction, secs, sessionState, spendText, splitCells, stationOf, suggestRule, turnTitle, wrap } from '../hooks/register'
import { branchOf, changedFilesOf, foldersWritten, hunksOf, signaturesOf, trackFiles, type ChangedFile } from '../hooks/files'
import { limitBarCells, limitWindow } from '../hooks/limits'
import { errorKindOf } from '../hooks/failures'
import { FIRST_STEP_MS, laneCells, markFailure, paintSpan, scaleMarks, type LaneKind, type TurnBounds } from '../hooks/lanes'
import { byUrgency, isActive, keysToDelete, projectOf, stateKind, type PeerRow } from '../hooks/sessions'
import type { Activity, TurnLanes } from '../types'

// The README's samples are printed by its sample test: the kit passes console output through.
declare const console: { log: (text: string) => void }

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

type StateOn = (event: 'state.set', hook: (_: unknown, e: { key: string; value: unknown }, next: (e: unknown) => unknown) => unknown) => void
// What the mod keeps, as its last write left it: the atom's value under its shape tag.
const watchState = (on: StateOn) => {
  let last: Activity | undefined
  let writes = 0
  on('state.set', (_, e, next) => {
    if (e.key === 'activity') {
      last = (e.value as { value: Activity }).value
      writes += 1
    }
    return next(e)
  })
  return Object.assign(() => last!, { writes: () => writes })
}

test('turn rows carry a title, a time split and tokens; requests are numbered per agent across turns', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('tool.call', async () => {
    await clock.advance(1500)
    return { result: {} }
  })
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  on('turn.step', async function* (_, e) {
    await clock.advance(2000)
    yield { kind: 'text', index: 0, text: 'ok' }
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(1000, 200, 5000, 0) }
  })
  const step = async (turnId: string, agentId?: string) => {
    const stream = $.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', messageCount: 1, agentId })
    while (!(await stream.next()).done) {}
  }
  await $.turn.start({ text: '\n  fix the   auth tests\nand more', turnId: 't1' })
  await step('t1')
  await callTool($, { tool: 'Bash', command: 'npm test' }, { ms: 1500 })
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  await $.turn.start({ text: 'more', turnId: 't2' })
  await step('t2', 'agent-aaaa')
  await step('t2')

  const a = stateOf()
  expect(a.turns.map(t => t.title)).toEqual(['fix the auth tests', 'more'])
  // in = input + cache read + cache write; the model's time is the main thread's only
  expect(a.turns[0]).toMatchObject({ tokensIn: 6000, tokensOut: 200, modelMs: 2000, toolsMs: 1500, youMs: 0, requests: 1, calls: 1 })
  expect(a.turns[1]).toMatchObject({ tokensIn: 12_000, tokensOut: 400, modelMs: 2000, requests: 2 })
  expect(a.turns[0]!.durationMs).toBeDefined()
  expect(a.turns[1]!.durationMs).toBeUndefined()
  expect(a.steps.map(s => [s.agentId ?? 'main', s.turn, s.reqNo])).toEqual([['main', 1, 1], ['agent-aaaa', 2, 1], ['main', 2, 2]])
  expect(turnTitle('   \n\n')).toBe('')
  expect(turnTitle('x'.repeat(100))).toHaveLength(80)
  // a turn the engine started with a message of its own is titled by the message's tag, not by its markup
  expect(turnTitle('<agent-message from="a39">\n[Subagent hand-back] report')).toBe('[agent message]')
  expect(turnTitle('<task-notification>\n<task-id>a39</task-id>')).toBe('[task notification]')
  // a slash command is titled by the command as typed
  expect(turnTitle('<command-message>ponytail:ponytail</command-message>\n<command-name>/ponytail:ponytail</command-name>\n<command-args>ultra</command-args>')).toBe('/ponytail:ponytail ultra')
  expect(turnTitle('<command-name>/clear</command-name>\n<command-args></command-args>')).toBe('/clear')
})

test('a value stored under the 0.3 shape is declined and the pane starts empty', async ($, on) => {
  mock.clock(on)
  on('state.get', (_, e, next) =>
    e.key === 'activity' ? { value: { value: { shape: 'activity-6', value: { turn: 4, turnEnd: 'answer', turns: [] } }, version: 1 } } : next(e))
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /no turns yet/)).toBeDefined()
  await ui.unmount()
})

test('a streamed request shows ttft and generation speed, tool calls show, chunks pass untouched', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('command.register', () => ({ value: { command: 'loopscope' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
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
  await $.turn.start({ text: 'look around', turnId: 't1' })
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
  await ui.press({ key: 'turn:1' })
  await ui.press({ key: 'turn:1/requests' })
  // 800 tokens over the 2 s after the first token, not over the whole 3 s
  expect(await lineWith(ui, /main req 1/)).toMatch(/^ {5}main req 1 opus-5-5 {2}ttft 1\.0s {2}800 out {2}400 t\/s +$/)
  await ui.press({ key: 'turn:1/calls' })
  expect(await lineWith(ui, /Bash {2}git status/)).toBeDefined()
  expect(await lineWith(ui, /✗ Edit {2}b\/c\.ts/)).toBeDefined()
  // frame lines are exactly as wide as the pane; a pressable row leaves the Button's own column, so it never wraps
  const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
  for (const text of texts) expect(cells(text)).toBeLessThanOrEqual(WIDTH)
  for (const line of (await linesOf(ui)).filter(line => /^[╭╰]/.test(line))) expect(cells(line)).toBe(WIDTH)

  await ui.press({ key: 'turn:1/requests' })
  await ui.press({ key: 'turn:1/requests/main:t1:0' })
  expect(await lineWith(ui, /prompt/)).toMatch(/├ prompt {3}212k · new 1\.2k · read 208k · wrote 3\.1k/)
  expect(await lineWith(ui, /output/)).toMatch(/└ output {3}800 · stop end_turn/)
  expect(await lineWith(ui, /took/)).toMatch(/├ took {5}3\.0s · ttft 1\.0s · 400 t\/s/)
  await ui.unmount()
})

test('an empty session draws no Now section', async ($, on) => {
  mock.clock(on)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /^╭─ Now/)).toBeUndefined()
  await ui.unmount()
})

test('a time rounds before it splits, and a session-long one reads in hours', () => {
  expect(secs(9_400)).toBe('9.4s')
  expect(secs(59_600)).toBe('1m0s')
  expect(secs(119_600)).toBe('2m0s')
  expect(secs(252_000)).toBe('4m12s')
  expect(secs(3_600_000)).toBe('1h0m')
  expect(secs(15_000_000)).toBe('4h10m')
})

test('a turn splits its model time into think and write', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    if (e.index === 0) {
      await clock.advance(1000) // the wait for the first token
      yield { kind: 'thinking', index: 0, text: 'hmm' }
      await clock.advance(2000)
      // writing a tool call is output too
      yield { kind: 'tool', index: 1, name: 'Read', id: 'tu-read' }
      await clock.advance(1000)
      yield { kind: 'text', index: 2, text: 'ok' }
      await clock.advance(2000)
    } else {
      // no thinking streamed: the time before the text is the wait
      await clock.advance(500)
      yield { kind: 'text', index: 0, text: 'ok' }
      await clock.advance(1500)
    }
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(10, 5, 0, 900) }
  })
  await $.turn.start({ text: 'go', turnId: 't1' })
  for (const index of [0, 1]) {
    const stream = $.turn.step({ turnId: 't1', index, model: 'claude-opus-5-5', messageCount: 1 })
    while (!(await stream.next()).done) {}
  }
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'turn:1' })
  // the time as a bar filling the row, its parts named beneath
  expect(await lineWith(ui, /^ {4}━/)).toMatch(/^ {4}━{54} {2}$/)
  expect(await lineWith(ui, /wait /)).toMatch(/^ {4}wait 1\.5s {2}think 2\.0s {2}write 4\.5s +$/)
  await ui.unmount()
})

test('the main thread live shows its model, phase and time in Now; the model only with the footer off', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'ok' }
    yield { kind: 'text', index: 0, text: 'more' }
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(10, 5, 0, 900) }
  })
  await $.turn.start({ text: 'go', turnId: 't1' })
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  // the mod reads a chunk once the next one is asked for
  await stream.next()
  await stream.next()
  const ui = await $.ui.mount(pane())
  // the state line says the state, how long the model has been in it, and the turn
  expect(await lineWith(ui, /WRITING/)).toMatch(/^ {2}WRITING {2}0\.0s +turn 1 · 0\.0s $/)
  expect(await lineWith(ui, /● model/)).toMatch(/^ {2}● model {3}opus-5-5 {2}writing \d+ +1 {3}0\.0s {2}$/)
  await ui.unmount()
  // a narrow pane keeps the phase and leaves out the model and the count
  const narrow = await $.ui.mount(pane(30, 40))
  expect(await lineWith(narrow, /● model/, 30)).toMatch(/^ {2}● model {3}writing \d+ +0\.0s {2}$/)
  await narrow.unmount()
  while (!(await stream.next()).done) {}
})

test('with the footer on, the main row leaves the model to the footer', { options: { footer: true } }, async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    yield { kind: 'thinking', index: 0, text: 'hmm' }
    yield { kind: 'text', index: 0, text: 'ok' }
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(10, 5, 0, 900) }
  })
  await $.turn.start({ text: 'go', turnId: 't1' })
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  await stream.next()
  await stream.next()
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /● model/)).toMatch(/^ {2}● model {3}thinking \d+ +1 {3}0\.0s {2}$/)
  await ui.unmount()
  while (!(await stream.next()).done) {}
})

test('parallel tool calls each keep their row and finish', async ($, on) => {
  const clock = mock.clock(on)
  on('tool.call', async () => {
    await clock.advance(1)
    return { result: {} }
  })
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.turn.start({ text: 'go', turnId: 't1' })
  await Promise.all([
    callTool($, { tool: 'Bash', command: 'echo uno' }),
    callTool($, { tool: 'Bash', command: 'echo due' }),
    callTool($, { tool: 'Read', file_path: '/x/y/z.md' }),
  ])
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'turn:1' })
  expect(await lineWith(ui, /calls \(/)).toMatch(/calls \(3\)/)
  await ui.press({ key: 'turn:1/calls' })
  expect(await lineWith(ui, /echo uno/)).toBeDefined()
  expect(await lineWith(ui, /echo due/)).toBeDefined()
  expect(await lineWith(ui, /y\/z\.md/)).toBeDefined()
  expect(await lineWith(ui, /⟳/)).toBeUndefined()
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
  // a request streams with no turn seen to begin: the state line is not idle
  const streaming = await $.ui.mount(pane())
  expect(await lineWith(streaming, /IDLE/)).toBeUndefined()
  expect(await lineWith(streaming, /● model/)).toBeDefined()
  await streaming.unmount()
  await stream.return(undefined as never)
  expect(isBeneathClosed).toBe(true)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /● model/)).toBeUndefined()
  expect(await lineWith(ui, /IDLE/)).toBeDefined()
  await ui.unmount()
})

test('a request that rewrote its prompt shows in Now for the turn, and a cold cache shows there once it runs out', async ($, on) => {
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
  const rewrites = (await linesOf(ui)).filter(line => /rewrote/.test(line))
  expect(rewrites).toHaveLength(1)
  expect(rewrites[0]).toMatch(/^ {3}▲ rewrote 49k {2}main req 2 +$/)
  // an hour left is the footer's to show, or nobody's
  expect(await lineWith(ui, /cache/)).toBeUndefined()
  await ui.unmount()

  await clock.advance(3_600_001)
  const later = await $.ui.mount(pane())
  expect(await lineWith(later, /cache/)).toMatch(/^ {3}▲ cache cold +$/)
  await later.press({ key: 'cache' })
  expect(await lineWith(later, /└ miss/)).toMatch(/└ miss {5}tools_changed/)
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
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.turn.start({ text: 'go', turnId: 't6' })
  const stream = $.turn.step({ turnId: 't6', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  while (!(await stream.next()).done) {}
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'turn:1' })
  await ui.press({ key: 'turn:1/requests' })
  // 1000 tokens over the 2 s left after the advisor's 3 s
  expect(await lineWith(ui, /main req 1/)).toMatch(/ {2}1k out {2}500 t\/s +$/)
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
  const cacheLine = () => lineWith(ui, /cache/)
  expect(await lineWith(ui, /IDLE/)).toMatch(/^ {2}IDLE +$/)
  expect(await cacheLine()).toMatch(/^ {4}● cache 100s left +$/)
  await clock.advance(15_000)
  expect(await cacheLine()).toMatch(/^ {4}● cache 85s left +$/)
  await clock.advance(90_000)
  expect(await cacheLine()).toMatch(/^ {4}▲ cache cold +$/)
  await ui.unmount()
})

const measureColdCache = ($: { session: { measure: (e: never) => Promise<unknown> } }) => $.session.measure({
  changed: ['promptCache'], context: { window: 200_000, tokens: 124_000, percent: 62 }, rateLimits: [],
  promptCache: { isWarm: false, ttl: '5m', recacheTokens: 124_000 },
} as never)

test('a cold cache shows in Now with the footer off', async ($, on) => {
  mock.clock(on)
  on('session.measure', () => ({ changed: ['promptCache'] }))
  await measureColdCache($)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /cache/)).toMatch(/^ {4}▲ cache cold · next rewrites 124k +$/)
  await ui.unmount()
})

test('a cold cache is left to the footer when it is on', { options: { footer: true } }, async ($, on) => {
  mock.clock(on)
  on('session.measure', () => ({ changed: ['promptCache'] }))
  await measureColdCache($)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /cache/)).toBeUndefined()
  await ui.unmount()
})

test('agents spawned in a turn are listed in its details with their cost, status and handoff', async ($, on) => {
  mock.clock(on)
  on('session.measure', () => ({ changed: ['cost'] }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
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
  await $.turn.start({ text: 'find the auth code', turnId: 't4' })
  await spawn('find auth')
  await spawn('read docs', 'agent-aaaa')
  for (const agentId of [undefined, 'agent-aaaa', 'fork-zzzz']) {
    const stream = $.turn.step({ turnId: 't4', index: 0, model: 'claude-opus-5-5', messageCount: 1, agentId })
    while (!(await stream.next()).done) {}
  }
  await $.agent.report({ agentId: 'agent-aaaa', subagentType: 'Explore', status: 'completed', text: 'found it' } as never)

  // a session with a key: no window once a response is in
  await $.session.measure({ changed: ['cost'], context: { window: 200_000 }, rateLimits: [], cost: { usd: 0.3 } } as never)
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'turn:1' })
  // each agent a row of its own in the open turn, the one it started under it
  expect(await lineWith(ui, /^ {3}Explore /)).toMatch(/^ {3}Explore .*~\$0\.21 {2}\d/)
  expect(await lineWith(ui, /^ {3}└ Explore /)).toBeDefined()
  await ui.press({ key: 'turn:1/requests' })
  expect(await lineWith(ui, /^ +Explore req 1/)).toMatch(/^ +Explore req 1 sonnet-5-5 /)
  expect(await lineWith(ui, /main req 1/)).toBeDefined()

  await ui.press({ key: 'turn:1/agents/agent-aaaa' })
  // its task first: the lane leaves no room for it on the row
  expect((await linesOf(ui)).find(line => /├ /.test(line))).toMatch(/├ task {5}find auth/)
  expect(await lineWith(ui, /├ requests/)).toMatch(/├ requests 1 · out 300 · prompt 21k \(0% cached\)/)
  // what went in is the task as given, what came back is the report as the hooks beneath left it
  expect(await lineWith(ui, /handoff/)).toMatch(/├ handoff {2}brief 9 chars · report 4 chars/)
  await ui.unmount()
})

test('permissions group every call by outcome, each group listing its calls with who decided', async ($, on) => {
  const clock = mock.clock(on)
  // The engine runs its own permission chain under $.tool.call: tool.check, then tool.run for an allow.
  on('turn.complete', () => ({ text: 'done' }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  on('tool.check', async (_, e) => {
    const command = String((e.input as { command: string }).command)
    if (command.startsWith('git push')) return { decision: 'deny', rule: 'Bash(git push:*)' }
    if (command.startsWith('rm')) return { decision: 'ask', reason: 'Bash needs approval' }
    if (command === 'ls') return { decision: 'allow', rule: 'Bash(ls)' }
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
  await callTool($, { tool: 'Bash', command: 'ls', tool_use_id: 'tu-ls' })
  await $.tool.call({ tool: 'Bash', command: 'git push --force', tool_use_id: 'tu-push' } as never)
  // an ask with nobody to answer it, as in a test, is refused: no event says so, the turn's end does
  await $.tool.call({ tool: 'Bash', command: 'rm -rf build', tool_use_id: 'tu-rm' } as never)
  const open = await $.ui.mount(pane())
  // a call still waiting on its answer is in its own group, last
  const groupsOf = async (ui: Mounted) => (await linesOf(ui)).filter(line => /^ [⟳⊘✗✓] [a-z]+ \(\d+\)/.test(line)).map(line => line.trimEnd())
  expect(await groupsOf(open)).toEqual([' ✓ success (2)', ' ⊘ refused (1)', ' ⟳ waiting (1)'])
  await open.unmount()
  await $.turn.complete({ turnId: 't6', answer: 'done', durationMs: 1, reason: 'answer' } as never)

  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /^╭─ Permissions/)).toMatch(/ 1 asked · 2 refused ──$/)
  expect(await groupsOf(ui)).toEqual([' ✓ success (2)', ' ⊘ refused (2)'])
  const items = async () => (await linesOf(ui)).filter(line => /^ {5}[⊘✓✗] |^ {7}└ /.test(line)).map(line => line.trimEnd())
  // a group opens to its calls, newest first, each naming who decided, the rule or the reason beneath
  await ui.press({ key: 'perm/deny' })
  expect(await items()).toEqual([
    /^ {5}⊘ Bash rm -rf build +you$/, /^ {7}└ Bash needs approval$/,
    /^ {5}⊘ Bash git push --force +your rule$/, /^ {7}└ Bash\(git push:\*\)$/,
  ].map(pattern => expect.stringMatching(pattern)))
  await ui.press({ key: 'perm/ok' })
  expect(await items()).toEqual([
    /^ {5}✓ Bash ls +your rule$/, /^ {7}└ Bash\(ls\)$/,
    /^ {5}✓ Bash npm run build +auto$/, /^ {7}└ builds only touch dist\/$/,
  ].map(pattern => expect.stringMatching(pattern)))

  await ui.press({ key: 'perm/ok/tu-build' })
  expect(await lineWith(ui, /├ judge/)).toMatch(/├ judge {4}allow · builds only touch dist\//)
  expect(await lineWith(ui, /├ waited/)).toMatch(/├ waited {3}5\.0s/)
  expect(await lineWith(ui, /[├└] ran/)).toMatch(/[├└] ran {6}0\.4s/)
  await ui.unmount()
})

test('only approvals by a person count as time waited on you and toward a suggested rule', () => {
  const asked = (approver: 'person' | 'host', judge?: 'allow' | 'ask') => ({
    id: 't', tool: 'Bash', summary: 'npm test', callHash: 'h', suggestedRule: 'Bash(npm test:*)', status: 'ok' as const, turn: 1,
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
  // a wait the session's waiting state timed already is not added again; the approval still counts toward the rule
  expect(addFriction(friction, { ...asked('person'), isWaitCounted: true }, 10_000))
    .toEqual({ waitedOnPersonMs: 24_000, ranMs: 8000, approvals: { 'Bash(npm test:*)': 4 } })
})

test('a loop repeating one failing call is stuck in Now and in the band, until the turn ends', async ($, on) => {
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
  expect(await lineWith(ui, /STUCK/)).toMatch(/^ {2}STUCK ×3 +turn 1 · 0\.0s $/)
  // under the station the call went to
  expect(await lineWith(ui, /shell/)).toMatch(/^ ✗ shell {3}Bash npm test +✗✗✗ {3}3 {3}0\.0s {2}$/)
  expect(await lineWith(ui, /▲ stuck/)).toMatch(/^ {3}▲ stuck {2}main {2}Bash npm test +×3 {2}0\.0s {2}$/)
  await ui.press({ key: 'stall:0' })
  expect(await lineWith(ui, /└ error/)).toMatch(/└ error {4}Error: Cannot find module vitest\./)
  await ui.unmount()

  const band = await $.ui.mount({ plugin: 'loopscope', component: 'AbovePrompt', requestId: 'band', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: true } } as never)
  expect((await band.findAll({ type: 'Text' })).map(found => found.text)).toContain('▲ stuck Bash npm test ×3  ')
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
  expect(await lineWith(ui, /stuck/)).toMatch(/^ {3}▲ stuck {2}main {2}Read repo\/README\.md +×3 {2}0\.0s {2}$/)
  // the stall says it: the same three reads are not listed again as churn
  expect(await lineWith(ui, /↻/)).toBeUndefined()
  await ui.unmount()
})

const storedActivity = (tools: unknown[], turns: unknown[] = []) => ({
  turn: turns.length, billing: 'unknown', notified: [], reqCounts: {}, live: [], steps: [], agents: [], loops: [], rateLimits: [], compactions: [], contextFills: [], hooks: [], files: [], turns,
  main: { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tools: 3, toolErrors: 0, lastPromptTokens: 0, lastOutputTokens: 0, thinkMs: 0, writeMs: 0, toolsMs: 0 },
  tools, stations: { shell: { calls: tools.length, failed: 0, ranMs: 0 } }, outcomes: { ok: 0, err: 0, deny: 0 },
  friction: { waitedOnPersonMs: 24_000, ranMs: 6000, approvals: { 'Bash(npm test:*)': 3, 'Bash(ls)': 1 } },
})
type SeedOn = (event: 'state.get', hook: (_: unknown, e: { key: string }, next: (e: unknown) => unknown) => unknown) => void
// What the mod reads at each read: `stored()` as it is then.
const seedFrom = (on: SeedOn, stored: () => unknown) =>
  on('state.get', (_, e, next) => (e.key === 'activity' ? { value: { value: { shape: 'activity-17', value: stored() }, version: 1 } } : next(e)))
const seed = (on: SeedOn, stored: unknown) => seedFrom(on, () => stored)

test("permission counts are the session's, past the calls kept", async ($, on) => {
  mock.clock(on)
  seed(on as never, { ...storedActivity([0, 1, 2].map(i => ({ id: `t${i}`, tool: 'Bash', summary: 'npm test', callHash: `h${i}`, turn: 0, startedAt: 0, status: 'ok', durationMs: 10 }))), outcomes: { ok: 130, err: 4, deny: 2 } })
  const ui = await $.ui.mount(pane())
  const groups = (await linesOf(ui)).filter(line => /^ [⟳⊘✗✓] [a-z]+ \(\d+\)/.test(line)).map(line => line.trimEnd())
  expect(groups).toEqual([' ✓ success (130)', ' ✗ failed (4)', ' ⊘ refused (2)'])
  // the header counts as the groups do, past the calls kept
  expect(await lineWith(ui, /^╭─ Permissions/)).toMatch(/ 2 refused ──$/)
  await ui.press({ key: 'perm/ok' })
  expect(await lineWith(ui, /not kept/)).toMatch(/^ +… 127 not kept/)
  await ui.unmount()
})

test('approvals stored earlier draw the allow suggestion and the time you answered in', async ($, on) => {
  mock.clock(on)
  seed(on as never, storedActivity([0, 1, 2].map(i => ({ id: `t${i}`, tool: 'Bash', summary: 'npm test', callHash: `h${i}`, turn: 0, startedAt: 0, status: 'ok', durationMs: 10_000, ranAt: 8000 }))))
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /→ allow/)).toMatch(/^ {2}→ allow Bash\(npm test:\*\)\? approved 3× + $/)
  expect(await lineWith(ui, /^╰─ you answered in/)).toMatch(/^╰─ you answered in 24s +$/)
  await ui.unmount()
})

test('the allow suggestion waits while a loop is stuck', async ($, on) => {
  mock.clock(on)
  const running = { turn: 1, title: 'go', startedAt: 0, tokensIn: 0, tokensOut: 0, modelMs: 0, thinkMs: 0, writeMs: 0, toolsMs: 0, youMs: 0, hooksMs: 0, requests: 0, calls: 3, agents: 0 }
  seed(on as never, storedActivity([0, 1, 2].map(i => ({ id: `t${i}`, tool: 'Bash', summary: 'npm test', callHash: 'same', turn: 1, startedAt: i, status: 'err', error: 'E.', durationMs: 10 })), [running]))
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /▲ stuck/)).toBeDefined()
  expect(await lineWith(ui, /→ allow/)).toBeUndefined()
  await ui.unmount()
})

test('context shows the fixed part by source, merged results and each compaction', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('session.measure', () => ({ changed: ['context'] }))
  on('session.compact', (_, e) => ({ messages: e.messages, tokensBefore: 168_000, tokensAfter: 41_000 }))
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
        },
      },
    } as never,
  }))
  // each prompt is the previous one, its output and 13k more: the read that came back between
  const replies = [usage(100, 1000, 0, 30_000), usage(100, 1000, 30_000, 14_000), usage(100, 1000, 44_000, 14_000), usage(100, 1000, 58_000, 14_000)]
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
  for (const index of [1, 2, 3]) {
    await callTool($, { tool: 'Read', file_path: '/repo/auth/session.ts' }, { response: 'x'.repeat(40_000) })
    await step(index)
  }
  const messages = [{ role: 'user', text: 'hello', toolUses: [] }]
  await $.session.compact({ trigger: 'auto', messages } as never)
  await $.session.compact({ trigger: 'manual', messages } as never)
  await $.session.measure({ changed: ['context'], context: { window: 200_000, tokens: 124_000, percent: 62 }, rateLimits: [] })
  await clock.advance(1)

  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /^╭─ Context/)).toMatch(/ 124k of 200k · 62% ──$/)
  // the per-category row is gone: what fills the context is the fixed part, the results and the compactions
  expect(await lineWith(ui, /messages \d+k/)).toBeUndefined()
  // the fill so far, a column for each time it moved, on the window's own scale
  const curve = (await linesOf(ui)).filter(line => /^ +\d+k ┤/.test(line)).map(line => line.trimEnd())
  expect(curve).toEqual([' 200k ┤'.padEnd(56) + '▸', ' 150k ┤▄', ' 100k ┤█', '  50k ┤█'].map((line, i) => (i === 0 ? expect.stringMatching(/^ 200k ┤ +▸$/) : line)))
  expect(await lineWith(ui, /fixed/)).toBeUndefined()
  expect(await lineWith(ui, /\+39k/)).toMatch(/^ ▲ \+39k {2}Read auth\/session\.ts +×3 {2}$/)
  expect((await linesOf(ui)).filter(line => /⇣ compacted \d\d:\d\d {2}168k → 41k/.test(line))).toHaveLength(2)
  // the results and the compactions stay beneath it, one blank line apart
  const at = async (pattern: RegExp) => (await linesOf(ui)).findIndex(line => pattern.test(line))
  expect((await linesOf(ui))[(await at(/ 50k ┤/)) + 1]!.trim()).toBe('')
  expect(await at(/\+39k/)).toBe((await at(/ 50k ┤/)) + 2)
  expect(await at(/\+39k/)).toBeLessThan(await at(/⇣ compacted/))

  // the fixed part is every used category but the messages, itemized by source; a tool not yet loaded costs nothing
  await ui.press({ key: 'sources' })
  expect(await lineWith(ui, /fixed/)).toMatch(/^ {3}├ fixed 12k {2}skills ecc 4k · mcp chrome 3\.5k +$/)
  const detail = (await linesOf(ui)).filter(line => /^ {3}[├└] /.test(line)).join(' ')
  expect(detail).toMatch(/900/)
  expect(await lineWith(ui, /docs/)).toBeUndefined()
  // open, the blank line comes after the curve's details
  const opened = await linesOf(ui)
  const lastDetail = opened.findIndex(line => /^ {3}└ /.test(line))
  expect(opened[lastDetail + 1]!.trim()).toBe('')
  expect(opened[lastDetail + 2]).toMatch(/\+39k/)
  await ui.unmount()
})

test("Now lists the main thread's calls by station, marks a running one, and leaves a subagent's out", async ($, on) => {
  mock.clock(on)
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  await callTool($, { tool: 'Read', file_path: '/repo/a.ts' })
  await callTool($, { tool: 'Grep', pattern: 'x' })
  // a shell command is shell whatever it runs
  await callTool($, { tool: 'Bash', command: 'curl https://example.com' }, { error: 'exit 7' })
  // an MCP server named for a browser is browser; any other is mcp
  await callTool($, { tool: 'mcp__claude-in-chrome__navigate', url: 'http://x.dev' })
  await callTool($, { tool: 'mcp__docs__query', q: 'x' })
  await callTool($, { tool: 'TodoWrite', todos: [] })
  await callTool($, { tool: 'Read', file_path: '/repo/b.ts', agentId: 'a1' })
  // checked, not yet ended: it runs
  await $.tool.call({ tool: 'WebFetch', url: 'https://example.com', tool_use_id: 'tu-open' } as never)

  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /^╭─ Now/)).toMatch(/ 7 calls ──$/)
  expect((await linesOf(ui)).filter(line => /^ [·●✗⊘] (files|shell|browser|web|mcp|agents|skills|other) /.test(line))).toEqual([
    // each station's last calls before its count; a call still running has no mark yet
    expect.stringMatching(/^ · files {3}Grep x +▪▪ {3}2 {3}0\.0s {2}$/),
    expect.stringMatching(/^ ✗ shell {3}Bash curl https:\/\/example\.com +✗ {3}1 {3}0\.0s {2}$/),
    expect.stringMatching(/^ · browser navigate http:\/\/x\.dev +▪ {3}1 {3}0\.0s {2}$/),
    expect.stringMatching(/^ ● web {5}WebFetch https:\/\/example\.com {9,}1 {3}0\.0s {2}$/),
    expect.stringMatching(/^ · mcp {5}docs query +▪ {3}1 {3}0\.0s {2}$/),
    expect.stringMatching(/^ · other {3}TodoWrite +▪ {3}1 {3}0\.0s {2}$/),
  ])
  // one home: the calls by station are Now's, no longer Context's
  expect(await lineWith(ui, /stations/)).toBeUndefined()
  expect(await lineWith(ui, /CALLING/)).toMatch(/^ {2}CALLING +$/)
  await ui.unmount()
  expect([
    'mcp__plugin_ecc_chrome-devtools__click', 'mcp__playwright__browser_click', 'mcp__linear__get_issue', 'Monitor', 'Skill',
  ].map(stationOf)).toEqual(['browser', 'browser', 'mcp', 'shell', 'skills'])
})

test('the state line names one state, the most pressing first, and idle only with nothing of the main thread live', () => {
  const base = storedActivity([]) as unknown as Activity
  const turnRow = { turn: 1, title: 'go', startedAt: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, modelMs: 0, thinkMs: 0, writeMs: 0, toolsMs: 0, youMs: 0, hooksMs: 0, requests: 0, calls: 0, agents: 0 }
  const live = (phase: 'waiting' | 'thinking' | 'writing' | 'calling', agentId?: string) => ({
    key: `k-${phase}`, index: 0, agentId, model: 'claude-opus-5-5', startedAt: 0, turn: 1, reqNo: 1, phase,
    thinkingChars: 0, textChars: 0, inputChars: 0, phaseSince: 5, thinkMs: 0, writeMs: 0,
  })
  const call = (id: string, agentId?: string) => ({ id, tool: 'Bash', summary: 'x', callHash: id, turn: 1, startedAt: 0, status: 'run' as const, agentId })
  const stall = { tool: 'Bash', summary: 'x', count: 3, firstAt: 0, turn: 1, sameAs: 'h' }
  const label = (a: Partial<Activity>, stalls: typeof stall[] = []) => sessionState({ ...base, ...a }, stalls).label

  expect(sessionState(base, [])).toEqual({ label: 'IDLE', color: 'inactive' })
  // a turn runs with nothing streaming: between a call's end and the next request
  expect(label({ turn: 1, turns: [turnRow] })).toBe('WAITING')
  // a request with no turn seen to begin is not idle; the phase carries its time
  expect(sessionState({ ...base, live: [live('waiting')] }, [])).toEqual({ label: 'WAITING', color: 'permission', phaseSince: 5 })
  expect(label({ live: [live('thinking')] })).toBe('THINKING')
  expect(label({ live: [live('writing')] })).toBe('WRITING')
  // writing a tool call is writing
  expect(label({ live: [live('calling')] })).toBe('WRITING')
  // a subagent's request runs inside the main thread's Agent call
  expect(label({ live: [live('thinking', 'a1')] })).toBe('IDLE')
  expect(label({ live: [live('thinking')], tools: [call('c1')] })).toBe('CALLING')
  expect(label({ tools: [call('c1'), call('c2'), call('c3', 'a1')] })).toBe('CALLING ×2')
  expect(label({ tools: [call('c1')] }, [stall])).toBe('STUCK ×3')
  expect(label({ tools: [call('c1')], waiting: { since: 0 } }, [stall])).toBe('WAITING ON YOU')
  // every wait on the person, a dialog or a question too, carrying what it waits on
  expect(sessionState({ ...base, personWait: { waitingFor: 'dialog open', since: 0 } }, [])).toEqual({ label: 'WAITING ON YOU', color: 'warning', waitingFor: 'dialog open' })
  const agent = (status: 'run' | 'completed', toolUseId = `x-${status}`) => ({ toolUseId, type: 'Explore', description: 'd', isBackground: true, turn: 1, startedAt: 0, status })
  // subagents at work with no turn running: the person can type, but work goes on
  expect(sessionState({ ...base, engineStatus: 'busy', agents: [agent('run'), agent('run', 'x2'), agent('completed')] }, [])).toEqual({ label: 'AGENTS ×2', color: 'merged' })
  // an agent row still marked running once the engine says the session is idle: its end went unheard
  expect(label({ engineStatus: 'idle', agents: [agent('run')] })).toBe('IDLE')
  // a turn running wins over background agents
  expect(label({ turn: 1, turns: [turnRow], agents: [agent('run')] })).toBe('WAITING')
})

test('a call approved after an ask runs at its station, and the state line says calling', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('tool.check', () => ({ decision: 'ask', reason: 'Bash needs approval' }))
  await $.turn.start({ text: 'clean', turnId: 't1' })
  await $.tool.check({ tool: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'tu-rm', approver: 'person' } as never)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(3000)
  // you said yes: the call runs, and has no ranAt until it ends
  await $.session.state({ status: 'busy' })
  await clock.advance(2000)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /CALLING/)).toMatch(/^ {2}CALLING +turn 1 · 5\.0s $/)
  expect(await lineWith(ui, /shell/)).toMatch(/^ ● shell {3}Bash rm -rf build +1 {3}5\.0s {2}$/)
  expect(await lineWith(ui, /◷/)).toBeUndefined()
  await ui.unmount()
})

test('a shorter pane lists only the stations at work and keeps its frames and Turns', async ($, on) => {
  mock.clock(on)
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  for (const turnId of ['t1', 't2', 't3']) {
    await $.turn.start({ text: `turn ${turnId}`, turnId })
    for (const tool of ['Read', 'Bash', 'mcp__claude-in-chrome__navigate', 'WebFetch', 'mcp__docs__query', 'Agent', 'Skill', 'TodoWrite']) {
      await callTool($, { tool, command: `${tool} ${turnId}` })
    }
    if (turnId !== 't3') await $.turn.complete({ turnId, answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  }
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', tool_use_id: 'tu-dev' } as never)

  const roomy = await $.ui.mount(pane(WIDTH, 40))
  expect((await linesOf(roomy)).filter(line => /^ [·●] /.test(line))).toHaveLength(8)
  await roomy.unmount()

  const ui = await $.ui.mount(pane(WIDTH, 24))
  const lines = await linesOf(ui)
  expect(lines.filter(line => /^ [·●] /.test(line))).toEqual([expect.stringMatching(/^ ● shell {3}Bash npm run dev/)])
  expect(lines.some(line => line.startsWith('╭─ Turns'))).toBe(true)
  expect(lines.filter(line => /^ [▶ ] \d {2}turn t/.test(line))).toHaveLength(3)
  expect(lines.length).toBeLessThanOrEqual(24)
  await ui.unmount()
})

test('the footer draws its instruments only when turned on, in their order', { options: { footer: true } }, async ($, on) => {
  const NOW = Date.parse('2026-12-08T10:00:00Z')
  mock.clock(on, { now: NOW })
  on('session.measure', () => ({ changed: ['promptCache', 'cost', 'context', 'rateLimits'] }))
  await $.session.measure({
    changed: ['promptCache', 'cost', 'context', 'rateLimits'], context: { window: 200_000, tokens: 124_000, percent: 62 },
    rateLimits: [{ kind: 'spend_limit', percentUsed: 34, resetsAt: '2026-12-08T12:10:00Z' }],
    cost: { usd: 1.234 },
    promptCache: { isWarm: true, expiresAt: NOW + 38 * 60_000, ttl: '1h' },
  } as never)
  const footer = await $.ui.mount({
    plugin: 'loopscope', component: 'StatusLine', requestId: 'status', surface: 'terminal',
    props: { text: null, isManaged: false, isWorking: false, maxRows: 5, columns: 234 },
  } as never)
  const texts = (await footer.findAll({ type: 'Text' })).map(found => found.text ?? '')
  // a gateway's spend window: dollars stay, and the window reads like the others
  const boxes = ['ctx ━━━━━━━╌╌╌╌╌ 62% 124k', 'spend ━━━╌╌╌╌╌ 34% used · 2h10m', '~$1.23', 'cache ● 38m']
  expect(boxes.map(box => texts.indexOf(box))).toEqual([...boxes.map(box => texts.indexOf(box))].sort((x, y) => x - y))
  for (const box of boxes) expect(texts).toContain(box)
  expect(texts.some(text => text.startsWith('resets'))).toBe(false)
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

  for (const [columns, rows] of [[30, 12], [30, 22], [44, 40]] as const) {
    const ui = await $.ui.mount(pane(columns, rows))
    const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
    const drawnRows = texts.filter(text => cells(text) >= columns - 1)
    expect(drawnRows.length).toBeGreaterThan(5)
    expect(drawnRows.length).toBeLessThanOrEqual(rows)
    for (const text of texts) expect(cells(text)).toBeLessThanOrEqual(columns)
    // every section is still there, as a title rule where the pane is too short for frames
    for (const title of ['Now', 'Context', 'Turns']) expect(texts.some(text => text.includes(title))).toBe(true)
    expect(texts.some(text => text.startsWith('╭'))).toBe(rows >= 20)
    if (rows === 40) {
      expect(texts.some(text => text.includes('compacts in ~2 req'))).toBe(true)
      // opening a row keeps the layout it was pressed in, and the pane inside its height
      await ui.press({ key: 'sources' })
      const opened = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
      expect(opened.some(text => /└ fixed 12k {2}skills a-plugin-with… 12k +$/.test(text))).toBe(true)
      expect(opened.some(text => text.startsWith('╭'))).toBe(true)
      expect(opened.filter(text => cells(text) >= columns - 1).length).toBeLessThanOrEqual(rows)
      await ui.press({ key: 'sources' })
      // the oldest edit, deep in its turn's calls, opened here and kept open for the short pane below
      await ui.press({ key: 'turn:2' })
      await ui.press({ key: 'turn:2/calls' })
      await ui.press({ key: 'turn:2/calls/tu-edit-0' })
      const withTool = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
      expect(withTool.some(text => /├ input {4}Edit a\/file-世界\.ts/.test(text))).toBe(true)
      expect(withTool.filter(text => cells(text) >= columns - 1).length).toBeLessThanOrEqual(rows)
    }
    await ui.unmount()
  }

  // 30 by 14 with a call open three levels down: every line in its width, the open call still drawn
  const short = await $.ui.mount(pane(30, 14))
  const texts = (await short.findAll({ type: 'Text' })).map(found => found.text ?? '')
  for (const text of texts) expect(cells(text)).toBeLessThanOrEqual(30)
  expect(texts.filter(text => cells(text) >= 29).length).toBeLessThanOrEqual(14)
  expect(texts.some(text => /[├└] input/.test(text))).toBe(true)
  await short.unmount()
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
    ({ id, tool: 'Bash', summary: 's', callHash, turn: 1, startedAt: 0, status, error, agentId })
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

test('a request that fails, falls back or starts slowly says so in Now until its turn ends', async ($, on) => {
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
  const ui = await $.ui.mount(pane(WIDTH, 60))
  // a dated id and a [1m] suffix name the same model: no fallback on the first requests
  expect((await linesOf(ui)).filter(line => line.includes('fallback'))).toEqual([expect.stringMatching(/▲ fallback {2}main req 5 +sonnet-5-5 for opus-5-5\[1m\] {2}$/)])
  expect(await lineWith(ui, /slow start/)).toMatch(/▲ slow start {2}main req 4 +9\.0s · typical 1\.0s {2}$/)
  expect(await lineWith(ui, /no response/)).toMatch(/✗ no response {2}main req 6 +$/)
  await ui.unmount()

  await $.classic.StopFailure({ error: 'overloaded' } as never)
  await $.turn.complete({ turnId: 't10', answer: '', durationMs: 1, reason: 'error' } as never)
  const after = await $.ui.mount(pane(WIDTH, 60))
  expect(await lineWith(after, /fallback|slow start|no response/)).toBeUndefined()
  // the turn's row says how it ended
  expect(await lineWith(after, / 1 {2}go /)).toMatch(/✗ overloaded/)
  await after.unmount()
})

test('hook runs get a group in their turn, and a compaction a row; work done ahead and an event no hook answered do not', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('session.compact', (_, e) => ({ messages: e.messages, tokensBefore: 168_000, tokensAfter: 41_000 }))
  on('classic.UserPromptSubmit', async () => {
    await clock.advance(400)
    return { additionalContext: ['x'.repeat(1200)] }
  })
  on('classic.Stop', () => ({ block: 'the tests fail' }))
  on('classic.SubagentStart', () => ({}))
  const messages = [{ role: 'user', text: 'hello', toolUses: [] }]
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.session.compact({ trigger: 'precompute', messages } as never)
  await $.session.compact({ trigger: 'auto', messages } as never)
  // what the hooks beneath answered comes back as it was
  expect(await $.classic.UserPromptSubmit({ prompt: 'go' } as never)).toEqual({ additionalContext: ['x'.repeat(1200)] })
  expect(await $.classic.Stop({ stop_hook_active: false } as never)).toEqual({ block: 'the tests fail' })
  await $.classic.SubagentStart({ agent_id: 'a1', agent_type: 'Explore' } as never)

  const ui = await $.ui.mount(pane())
  expect((await linesOf(ui)).filter(line => /compacted/.test(line))).toEqual([expect.stringMatching(/⇣ compacted \d\d:\d\d {2}168k → 41k/)])
  await ui.press({ key: 'turn:1' })
  expect(await lineWith(ui, /hooks \(/)).toMatch(/hooks \(2 runs · 0\.4s\)/)
  await ui.press({ key: 'turn:1/hooks' })
  expect(await lineWith(ui, /UserPromptSubmit/)).toMatch(/ UserPromptSubmit {2}1× {2}\+1\.2k chars +0\.4s {2}$/)
  expect(await lineWith(ui, /Stop {2}1×/)).toMatch(/ Stop {2}1× {2}blocked 1× +0\.0s {2}$/)
  expect(await lineWith(ui, /SubagentStart/)).toBeUndefined()
  await ui.unmount()
})

test('work done over within a turn is listed in Now', async ($, on) => {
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
  expect(await lineWith(ui, /re-read/)).toMatch(/^ {4}↻ re-read 3× {2}auth\/session\.ts +$/)
  expect(await lineWith(ui, /re-edited/)).toMatch(/^ {4}↻ re-edited 5× {2}auth\/login\.ts +$/)
  await ui.unmount()
})

test('pure helpers: churn tells ranges and edits apart, sources sum by origin, the compaction forecast needs growth', () => {
  const read = (id: string, callHash: string, fileHash = 'f', agentId?: string) =>
    ({ id, tool: 'Read', summary: 'a/b.ts', callHash, fileHash, turn: 1, startedAt: 10, status: 'ok' as const, agentId })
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

test('billing: windows mean a plan for good, none after a response mean an API key', () => {
  expect(billingOf('unknown', [{ kind: 'five_hour' }], false)).toBe('plan')
  expect(billingOf('unknown', [{ kind: 'seven_day' }], true)).toBe('plan')
  expect(billingOf('plan', [], true)).toBe('plan')
  expect(billingOf('unknown', [], false)).toBe('unknown')
  expect(billingOf('unknown', [], true)).toBe('api')
  expect(billingOf('unknown', [{ kind: 'spend_limit' }], true)).toBe('gateway')
  expect(spendText('api', 0.31, 1, 1)).toBe('~$0.31')
  expect(spendText('gateway', undefined, 1, 1)).toBe('?')
  expect(spendText('plan', 0.31, 412_000, 3_100)).toBe('412k in · 3.1k out')
  expect(spendText('unknown', 0.31, 412_000, 3_100)).toBe('')
  expect(listPriceDetail(0.31)).toBe('≈$0.31 at API list price, not billed')
  expect(listPriceDetail(undefined)).toBe('?')
})

const PLAN_WINDOWS = [
  { kind: 'five_hour', percentUsed: 34, resetsAt: '2026-12-08T12:10:00Z' },
  { kind: 'seven_day', percentUsed: 61, resetsAt: '2026-12-10T10:00:00Z' },
]

// Two turns of one request each on a plan, priced by the engine at list price: 0.31 a request.
async function planSession($: Parameters<TestBody>[0], on: Parameters<TestBody>[1], beforeFirstTurn = false, windows: readonly unknown[] = PLAN_WINDOWS) {
  mock.clock(on, { now: Date.parse('2026-12-08T10:00:00Z') })
  let spent = 0
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('session.measure', () => ({ changed: ['cost', 'rateLimits'] }))
  on('agent.list', () => ({ value: [] }))
  on('session.usage', () => ({ value: { startedAt: 0, rateLimits: windows, context: { window: 200_000 }, cost: { usd: spent } } as never }))
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'ok' }
    spent += 0.31
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(1_000, 3_100, 400_000, 11_000) }
  })
  const measure = () => $.session.measure({ changed: ['cost', 'rateLimits'], context: { window: 200_000 }, rateLimits: windows, cost: { usd: spent } } as never)
  const step = async (turnId: string) => {
    const stream = $.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', messageCount: 1 })
    while (!(await stream.next()).done) {}
  }
  await measure()
  // a request before any turn this mod saw: it lands in earlier
  if (beforeFirstTurn) await step('t0')
  for (const turnId of ['t1', 't2']) {
    await $.turn.start({ text: `work ${turnId}`, turnId })
    await step(turnId)
    await $.turn.complete({ turnId, answer: 'ok', durationMs: 1, reason: 'answer' } as never)
    await measure()
  }
}

test('a plan session never draws ~$ in the pane or the footer, and turns read in and out tokens', { options: { footer: true } }, async ($, on) => {
  await planSession($, on)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /work t2/)).toMatch(/ 412k in · 3\.1k out {2}$/)
  expect(await lineWith(ui, /^╭─ Turns/)).toMatch(/ 2 turns ──$/)
  await ui.press({ key: 'turn:2' })
  await ui.press({ key: 'turn:2/requests' })
  // the row carries what went in; out is on the row already
  expect(await lineWith(ui, /main req 2/)).toMatch(/ 3\.1k out .* 412k in {2}$/)
  await ui.press({ key: 'turn:2/requests/main:t2:0' })
  expect(await lineWith(ui, /└ cost/)).toMatch(/└ cost {5}≈\$0\.31 at API list price, not billed/)
  for (const line of await linesOf(ui)) expect(line).not.toMatch(/~\$/)
  await ui.unmount()

  const footer = await $.ui.mount({
    plugin: 'loopscope', component: 'StatusLine', requestId: 'status', surface: 'terminal',
    props: { text: null, isManaged: false, isWorking: false, maxRows: 5, columns: 234 },
  } as never)
  const texts = (await footer.findAll({ type: 'Text' })).map(found => found.text ?? '')
  expect(texts).toContain('5h ━━━╌╌╌╌╌ 34% used · 2h10m')
  expect(texts).toContain('7d ━━━━━╌╌╌ 61% used · 2d')
  for (const text of texts) expect(text).not.toMatch(/~\$/)
  await footer.unmount()
})

test('on a plan the footer reads model, ctx, 5h, 7d, each with its reset, cache, then a stuck loop', { options: { footer: true } }, async ($, on) => {
  const NOW = Date.parse('2026-12-08T10:00:00Z')
  mock.clock(on, { now: NOW })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'ok' }
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(1_000, 3_100, 400_000, 11_000) }
  })
  on('session.measure', () => ({ changed: ['promptCache', 'context', 'rateLimits'] }))
  await $.turn.start({ text: 'go', turnId: 't1' })
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  while (!(await stream.next()).done) {}
  for (let i = 0; i < 3; i += 1) await callTool($, { tool: 'Bash', command: 'npm test' }, { error: 'Error: boom' })
  await $.session.measure({
    changed: ['promptCache', 'context', 'rateLimits'], context: { window: 200_000, tokens: 124_000, percent: 62 },
    rateLimits: PLAN_WINDOWS,
    promptCache: { isWarm: true, expiresAt: NOW + 38 * 60_000, ttl: '1h' },
  } as never)
  const footer = await $.ui.mount({
    plugin: 'loopscope', component: 'StatusLine', requestId: 'status', surface: 'terminal',
    props: { text: null, isManaged: false, isWorking: false, maxRows: 5, columns: 234 },
  } as never)
  const texts = (await footer.findAll({ type: 'Text' })).map(found => found.text ?? '')
  const boxes = ['opus-5-5', 'ctx ━━━━━━━╌╌╌╌╌ 62% 124k', '5h ━━━╌╌╌╌╌ 34% used · 2h10m', '7d ━━━━━╌╌╌ 61% used · 2d', 'cache ● 38m', '▲ stuck Bash ×3']
  // a one-segment box is found twice, as the box and as its segment
  expect([...new Set(texts.filter(text => boxes.includes(text)))]).toEqual(boxes)
  await footer.unmount()
})

test("the footer totals the main thread's think, tool and write time, without its agents", { options: { footer: true }, timeoutMs: 40_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('tool.call', async () => {
    await clock.advance(4000)
    return { result: {} }
  })
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  on('session.measure', () => ({ changed: ['promptCache'] }))
  // think 2 s, write 3 s: a tool call written, then text
  on('turn.step', async function* (_, e) {
    await clock.advance(1000)
    yield { kind: 'thinking', index: 0, text: 'hmm' }
    await clock.advance(2000)
    yield { kind: 'tool', index: 1, name: 'Bash', id: `tu-${e.agentId ?? 'main'}-${e.turnId}` }
    await clock.advance(1000)
    yield { kind: 'text', index: 2, text: 'ok' }
    await clock.advance(2000)
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(10, 5, 0, 900) }
  })
  const step = async (turnId: string, agentId?: string) => {
    const stream = $.turn.step({ turnId, index: 0, model: 'claude-opus-5-5', messageCount: 1, agentId })
    while (!(await stream.next()).done) {}
  }
  for (const turnId of ['t1', 't2']) {
    await $.turn.start({ text: 'go', turnId })
    await step(turnId)
    await callTool($, { tool: 'Bash', command: 'npm test' }, { ms: 4000 })
    // a subagent's thinking and writing are inside the main thread's Agent call already
    if (turnId === 't1') await step(turnId, 'agent-aaaa')
    await $.turn.complete({ turnId, answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  }
  // the clock moved 6 s a request and 4 s a call: three requests and two calls
  const now = 1_000_000 + 3 * 6000 + 2 * 4000
  await $.session.measure({
    changed: ['promptCache'], context: { window: 200_000 }, rateLimits: [],
    promptCache: { isWarm: true, expiresAt: now + 38 * 60_000, ttl: '1h' },
  } as never)
  const footer = await $.ui.mount({
    plugin: 'loopscope', component: 'StatusLine', requestId: 'status', surface: 'terminal',
    props: { text: null, isManaged: false, isWorking: false, maxRows: 5, columns: 234 },
  } as never)
  const texts = (await footer.findAll({ type: 'Text' })).map(found => found.text ?? '')
  expect(texts).toContain('tt 4.0s · ttu 8.0s · ot 6.0s')
  expect(texts.indexOf('cache ● 38m')).toBeGreaterThan(-1)
  expect(texts.indexOf('cache ● 38m')).toBeLessThan(texts.indexOf('tt 4.0s · ttu 8.0s · ot 6.0s'))
  await footer.unmount()
})

test('on a plan with the footer off, a tighter pane has the windows in Turns\' header, and earlier is in tokens', async ($, on) => {
  await planSession($, on, true)
  // a roomy pane has them in Limits
  const ui = await $.ui.mount(pane(WIDTH, 24))
  expect(await lineWith(ui, /^╭─ Turns/)).toMatch(/ 5h 34% · 7d 61% ──$/)
  expect(await lineWith(ui, /earlier/)).toMatch(/earlier +412k in · 3\.1k out {2}$/)
  for (const line of await linesOf(ui)) expect(line).not.toMatch(/~\$/)
  await ui.unmount()
})

// An Explore agent a1 spawned in the running turn 1, with a Bash call open; its rows as the engine last listed them.
const agentSeed = (billing: string, hasRow = true, tools: unknown[] = [
  // the main thread waits on the Agent call
  { id: 'tu-a1', tool: 'Agent', summary: 'map the auth flow', callHash: 'h-a1', turn: 1, startedAt: 0, status: 'run' },
  { id: 'tu-run', tool: 'Bash', summary: 'npm test', callHash: 'h-run', turn: 1, startedAt: 0, status: 'run', agentId: 'a1' },
]) => ({
  ...storedActivity(tools, [{ turn: 1, title: 'go', startedAt: 0, tokensIn: 0, tokensOut: 0, modelMs: 0, thinkMs: 0, writeMs: 0, toolsMs: 0, youMs: 0, hooksMs: 0, requests: 0, calls: tools.length, agents: 1 }]),
  billing,
  agents: [{ toolUseId: 'tu-a1', agentId: 'a1', type: 'Explore', description: 'map the auth flow', isBackground: false, turn: 1, startedAt: 0, status: 'run', costUsd: 0.31, hasRow, tokens: 34_200 }],
})
const agentRow = (surface: string, isHidden = false) => ({
  plugin: 'loopscope', surface, component: 'AgentRow', requestId: 'a1',
  props: {
    id: 'a1', description: 'map the auth flow', type: 'Explore', status: 'running', kind: 'local_agent', taskStatus: 'running',
    label: 'map the auth flow', startTime: 0, cwd: '/', tokenCount: 34_200, tokenSamples: [], hasRow: true, rowIds: ['a1'], isHidden,
  },
} as never)
type RenderOn = (event: 'ui.render', hook: (_: unknown, e: { component: string; props: { label?: string } }, next: (e: unknown) => unknown) => unknown) => void
// The label the mod hands the engine's row.
const watchAgentLabel = (on: RenderOn) => {
  let label: string | undefined
  on('ui.render', (_, e, next) => {
    if (e.component === 'AgentRow') label = e.props.label
    return next(e)
  })
  return () => label
}

test('an agent row gets its current call, stuck mark and spend beside the engine label', async ($, on) => {
  mock.clock(on)
  const labelOf = watchAgentLabel(on as never)
  seed(on as never, agentSeed('api'))
  const row = await $.ui.mount(agentRow('terminal'))
  expect(labelOf()).toBe('map the auth flow · Bash npm test · ~$0.31')
  await row.unmount()
  expect(agentRowLabel(agentSeed('plan') as never, 'a1', 'map the auth flow', 0)).toBe('map the auth flow · Bash npm test')
  // three failures in a row: stuck, and no call open
  const failed = [0, 1, 2].map(i => ({ id: `tu-${i}`, tool: 'Bash', summary: 'npm test', callHash: 'h', turn: 1, startedAt: i, status: 'err', error: 'exit 1', agentId: 'a1' }))
  expect(agentRowLabel(agentSeed('api', true, failed) as never, 'a1', 'map the auth flow', 0)).toBe('map the auth flow · ▲ stuck ×3 · ~$0.31')
  // a long call is cut to 40 characters
  const long = [{ id: 'tu-run', tool: 'Bash', summary: 'x'.repeat(60), callHash: 'h-run', turn: 1, startedAt: 0, status: 'run', agentId: 'a1' }]
  expect(cells(agentRowLabel(agentSeed('plan', true, long) as never, 'a1', '', 0).replace(/^ · /, ''))).toBeLessThanOrEqual(40)
})

test('an agent row on mobile gets the same plain label', async ($, on) => {
  mock.clock(on)
  const labelOf = watchAgentLabel(on as never)
  seed(on as never, agentSeed('plan'))
  const row = await $.ui.mount(agentRow('mobile'))
  expect(labelOf()).toBe('map the auth flow · Bash npm test')
  await row.unmount()
  // on a plan the agent's details give the engine's token count; with no loop kept its row has no figure
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'turn:1' })
  await ui.press({ key: 'turn:1/agents/a1' })
  expect(await lineWith(ui, /engine/)).toMatch(/├ engine {3}34k tokens/)
  expect(await lineWith(ui, /^ {3}Explore /)).toMatch(/^ {3}Explore +\S+ {2}$/)
  await ui.unmount()
})

test('an agent whose row is hidden is listed live in Now', async ($, on) => {
  mock.clock(on)
  seed(on as never, agentSeed('api'))
  // its row is drawn: Now leaves it out
  const shown = await $.ui.mount(agentRow('terminal'))
  await shown.unmount()
  const before = await $.ui.mount(pane())
  expect(await lineWith(before, /● agents/)).toMatch(/● agents {2}Agent map the auth flow/)
  expect(await lineWith(before, /⟳ Explore/)).toBeUndefined()
  await before.unmount()
  // the person's settings hide it: Now shows it
  const hidden = await $.ui.mount(agentRow('terminal', true))
  await hidden.unmount()
  const after = await $.ui.mount(pane())
  expect(await lineWith(after, /⟳ Explore/)).toMatch(/⟳ Explore {2}calling Bash npm test/)
  await after.unmount()
})

test('an agent the engine draws no row for is listed live in Now', async ($, on) => {
  mock.clock(on)
  seed(on as never, agentSeed('api', false))
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /⟳ Explore/)).toMatch(/⟳ Explore {2}calling Bash npm test/)
  await ui.unmount()
})

test("a subagent's ask is said once, on the you row", async ($, on) => {
  mock.clock(on)
  const stored = agentSeed('api', false, [
    { id: 'tu-a1', tool: 'Agent', summary: 'map the auth flow', callHash: 'h-a1', turn: 1, startedAt: 0, status: 'run' },
    { id: 'tu-run', tool: 'Bash', summary: 'npm test', callHash: 'h-run', turn: 1, startedAt: 0, status: 'run', agentId: 'a1', permission: { decision: 'ask', approver: 'person' } },
  ])
  seed(on as never, { ...stored, waiting: { since: 0 } })
  const ui = await $.ui.mount(pane())
  expect((await linesOf(ui)).filter(line => /npm test/.test(line))).toEqual([expect.stringMatching(/◷ you {5}Explore: Bash npm test/)])
  await ui.unmount()
})

test('a permission prompt shows as waiting on you in Now, and its exact wait counts once', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('tool.check', () => ({ decision: 'ask', reason: 'Bash needs approval' }))
  on('classic.PostToolUse', () => ({}))
  await $.turn.start({ text: 'clean', turnId: 't1' })
  // the engine's check answers ask on a call a person can answer, then the session waits on the prompt
  await $.tool.check({ tool: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'tu-rm', approver: 'person' } as never)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(47_000)
  const waiting = await $.ui.mount(pane())
  // one row: yours, with the call it asks about; the state line says what the session waits on
  expect(await lineWith(waiting, /◷/)).toMatch(/^ {2}◷ you {5}Bash rm -rf build +47s {2}$/)
  expect(await lineWith(waiting, /WAITING ON YOU/)).toMatch(/^ {2}WAITING ON YOU +turn 1 · 47s $/)
  expect((await linesOf(waiting)).filter(line => /rm -rf build/.test(line))).toHaveLength(1)
  await waiting.unmount()
  // the person says yes; the call runs a second
  await $.session.state({ status: 'busy' })
  await clock.advance(1000)
  await $.classic.PostToolUse({ tool_name: 'Bash', tool_input: { command: 'rm -rf build' }, tool_use_id: 'tu-rm', duration_ms: 1000, tool_response: '' } as never)
  const answered = await $.ui.mount(pane())
  expect(await lineWith(answered, /◷/)).toBeUndefined()
  expect(await lineWith(answered, /you answered in/)).toMatch(/you answered in 47s/)
  await answered.press({ key: 'turn:1' })
  expect(await lineWith(answered, / you 47s/)).toMatch(/^ {4}(.* {2})?you 47s( {2}.*)? +$/)
  await answered.unmount()
})

test('a wait with no open ask still shows, and a dialog is not a wait on a permission', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('session.state', (_, e) => ({ status: e.status }))
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
  await clock.advance(5000)
  const dialog = await $.ui.mount(pane())
  expect(await lineWith(dialog, /◷/)).toBeUndefined()
  await dialog.unmount()
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(12_000)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /◷/)).toMatch(/◷ you {5}permission prompt +12s {2}$/)
  await ui.unmount()
})

test('every wait on the person reads WAITING ON YOU, and only a permission prompt is timed as yours', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('session.state', (_, e) => ({ status: e.status }))
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
  await clock.advance(5000)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /WAITING ON YOU/)).toMatch(/^ {2}WAITING ON YOU /)
  await ui.unmount()
  await $.session.state({ status: 'busy' })
  expect(stateOf().friction.waitedOnPersonMs).toBe(0)
  expect(stateOf().personWait).toBeUndefined()
})

test('an interrupt marks the turn with who stopped it', async ($, on) => {
  mock.clock(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('classic.Interrupt', () => ({}))
  const stops = [
    { source: 'user', reason: 'stop' }, { source: 'system', reason: 'stop' }, { source: 'session', reason: 'other' },
    { source: 'user', reason: 'rewind' }, { source: 'system', reason: 'permission_denied' },
  ]
  for (const [i, stop] of stops.entries()) {
    await $.turn.start({ text: `turn ${i + 1}`, turnId: `t${i}` })
    await $.classic.Interrupt({ ...stop, via: 'terminal' } as never)
    await $.turn.complete({ turnId: `t${i}`, answer: '', durationMs: 1, reason: 'aborted' } as never)
  }
  // a stop no interrupt explained
  await $.turn.start({ text: 'turn 6', turnId: 't5' })
  await $.turn.complete({ turnId: 't5', answer: '', durationMs: 1, reason: 'aborted' } as never)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, / 1 {2}turn 1 /)).toMatch(/■ you stopped it/)
  expect(await lineWith(ui, / 2 {2}turn 2 /)).toMatch(/■ Claude Code stopped it/)
  expect(await lineWith(ui, / 3 {2}turn 3 /)).toMatch(/■ another session stopped it/)
  expect(await lineWith(ui, / 4 {2}turn 4 /)).toMatch(/↶ rewind/)
  expect(await lineWith(ui, / 5 {2}turn 5 /)).toMatch(/⊘ permission denied/)
  expect(await lineWith(ui, / 6 {2}turn 6 /)).toMatch(/■ stopped/)
  await ui.unmount()
})

// A session with a key: four failed `npm test` in a row on the main thread, then an Explore agent at ~$0.60.
async function stuckAndOverLimit($: Parameters<TestBody>[0], on: Parameters<TestBody>[1]) {
  mock.clock(on)
  const stateOf = watchState(on as never)
  const sent: string[] = []
  on('ui.notify', (_, e) => {
    sent.push(e.text)
    return { value: { isSent: true, channel: 'terminal_bell' } as const }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  on('session.measure', () => ({ changed: ['cost'] }))
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'agent-aaaa' }))
  on('agent.list', () => ({
    value: [{ id: 'agent-aaaa', taskStatus: 'running', cost: { usd: 0.6 }, hasRow: true, tokenCount: 40_000 }] as unknown as AgentInfo[],
  }))
  await $.session.measure({ changed: ['cost'], context: { window: 200_000 }, rateLimits: [], cost: { usd: 1 } } as never)
  await $.turn.start({ text: 'fix the tests', turnId: 't1' })
  for (let i = 0; i < 4; i += 1) await callTool($, { tool: 'Bash', command: 'npm test' }, { error: 'exit 1' })
  const stuckSent = sent.filter(text => /is stuck/.test(text))
  await $.agent.spawn({ tool_use_id: 'tu-a', prompt: 'look', description: 'map the auth flow', subagentType: 'Explore', parentModel: 'claude-opus-5-5', background: true, fork: false } as never)
  // the turn's end asks the engine for its agents: the agent's ledger is read there
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  return { sent, stuckSent, stateOf }
}

test('a stuck loop and an agent over its limit each notify once', { options: { notify: true, agentLimitUsd: 0.5 } }, async ($, on) => {
  const { sent, stuckSent, stateOf } = await stuckAndOverLimit($, on)
  // sent when it got stuck, at the third; the fourth sends nothing more
  expect(stuckSent).toEqual(['main is stuck: Bash npm test ×3'])
  const ui = await $.ui.mount(pane())
  expect(sent.filter(text => /passed its limit/.test(text))).toEqual(['Explore passed its limit: ~$0.60'])
  expect(sent).toHaveLength(2)
  expect(await lineWith(ui, /over limit/)).toMatch(/▲ Explore over limit {2}map the auth flow +~\$0\.60 {2}$/)
  await ui.unmount()
  expect(agentRowLabel(stateOf(), 'agent-aaaa', 'map the auth flow', 0, { usd: 0.5, tokens: 0 })).toBe('map the auth flow · ▲ over limit · ~$0.60')
})

test('a refused notification does not keep the next one from being sent', { options: { notify: true, agentLimitUsd: 0.5 } }, async ($, on) => {
  mock.clock(on)
  const sent: string[] = []
  on('ui.notify', (_, e) => {
    sent.push(e.text)
    // the person's Notification hook denies the first
    if (sent.length === 1) throw new Error('denied')
    return { value: { isSent: true, channel: 'terminal_bell' } as const }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('session.measure', () => ({ changed: ['cost'] }))
  on('agent.spawn', (_, e) => ({ model: 'claude-sonnet-5-5', agentId: e.subagentType === 'Explore' ? 'agent-aaaa' : 'agent-bbbb' }))
  on('agent.list', () => ({
    value: [
      { id: 'agent-aaaa', taskStatus: 'running', cost: { usd: 0.6 }, hasRow: true, tokenCount: 40_000 },
      { id: 'agent-bbbb', taskStatus: 'running', cost: { usd: 0.7 }, hasRow: true, tokenCount: 50_000 },
    ] as unknown as AgentInfo[],
  }))
  await $.session.measure({ changed: ['cost'], context: { window: 200_000 }, rateLimits: [], cost: { usd: 1 } } as never)
  await $.turn.start({ text: 'look around', turnId: 't1' })
  for (const subagentType of ['Explore', 'Plan']) {
    await $.agent.spawn({ tool_use_id: `tu-${subagentType}`, prompt: 'look', description: 'look', subagentType, parentModel: 'claude-opus-5-5', background: true, fork: false } as never)
  }
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  // the turn's end reads the agents' ledgers without waiting: the mount lets that finish
  const ui = await $.ui.mount(pane())
  expect(sent).toEqual(['Explore passed its limit: ~$0.60', 'Plan passed its limit: ~$0.70'])
  await ui.unmount()
})

test('notifications stay off when the option is off', { options: { notify: false, agentLimitUsd: 0.5 } }, async ($, on) => {
  const { sent } = await stuckAndOverLimit($, on)
  const ui = await $.ui.mount(pane())
  expect(sent).toEqual([])
  // the mark in Now does not depend on notifications
  expect(await lineWith(ui, /over limit/)).toBeDefined()
  await ui.unmount()
})

test('over limit: tokens on a plan, dollars with a key, nothing while billing is unknown or the limit is 0', () => {
  const ag = { toolUseId: 'tu', agentId: 'a', type: 'Explore', description: '', isBackground: false, turn: 1, startedAt: 0, status: 'run' as const, costUsd: 0.6, tokens: 40_000 }
  const limits = { usd: 0.5, tokens: 30_000 }
  const with_ = (billing: string) => ({ billing }) as never
  expect(overLimit(with_('api'), ag, limits)).toBe(true)
  expect(overLimit(with_('gateway'), { ...ag, costUsd: 0.4 }, limits)).toBe(false)
  expect(overLimit(with_('plan'), ag, limits)).toBe(true)
  expect(overLimit(with_('plan'), ag, { ...limits, tokens: 0 })).toBe(false)
  expect(overLimit(with_('unknown'), ag, limits)).toBe(false)
})

test('pressing a stuck subagent opens its transcript, and a refusal is shown', async ($, on) => {
  mock.clock(on)
  const viewed: unknown[] = []
  on('ui.view', (_, e) => {
    viewed.push(e)
    return { value: { deny: 'no agent under that id' } }
  })
  const failed = [0, 1, 2].map(i => ({ id: `tu-${i}`, tool: 'Bash', summary: 'npm test', callHash: 'h', turn: 1, startedAt: i, status: 'err', error: 'exit 1', agentId: 'a1' }))
  seed(on as never, agentSeed('api', true, failed))
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'stall:0' })
  expect(viewed).toEqual([{ agentId: 'a1' }])
  expect(await lineWith(ui, /chat/)).toMatch(/└ chat {5}not moved: no agent under that id/)
  // a second press closes the row and asks nothing
  await ui.press({ key: 'stall:0' })
  expect(viewed).toHaveLength(1)
  // the agent's row in its turn opens the same transcript
  await ui.press({ key: 'turn:1' })
  await ui.press({ key: 'turn:1/agents/a1' })
  expect(viewed).toEqual([{ agentId: 'a1' }, { agentId: 'a1' }])
  await ui.unmount()
})

test('an agent Claude Code draws no row for has no transcript to open', async ($, on) => {
  mock.clock(on)
  const viewed: unknown[] = []
  on('ui.view', (_, e) => {
    viewed.push(e)
    return { value: {} }
  })
  seed(on as never, agentSeed('api', false))
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'turn:1' })
  await ui.press({ key: 'turn:1/agents/a1' })
  expect(viewed).toEqual([])
  // the row still opens its details
  expect(await lineWith(ui, /├ model/)).toBeDefined()
  await ui.unmount()
})

test('the README sample: one script whose figures add up', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-09T09:14:00') })
  let spent = 0
  // what each request adds to the engine's estimate, in the order the requests run
  const requestCosts = [0.31, 0.6, 0.54, 0.42]
  let requestsRun = 0
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('session.measure', () => ({ changed: ['cost', 'context'] }))
  on('session.usage', () => ({ value: { startedAt: 0, rateLimits: [], context: { window: 200_000 }, cost: { usd: spent } } as never }))
  on('session.compact', (_, e) => ({ messages: e.messages, tokensBefore: 168_000, tokensAfter: 41_000 }))
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'agent-aaaa' }))
  on('agent.list', () => ({ value: [{ id: 'agent-aaaa', taskStatus: 'completed', cost: { usd: 0.12 }, hasRow: true, tokenCount: 30_000 }] as unknown as AgentInfo[] }))
  // 1.5 s a request: a wait, then thinking, then writing
  on('turn.step', async function* (_, e) {
    await clock.advance(500)
    yield { kind: 'thinking', index: 0, text: 'hmm' }
    await clock.advance(600)
    yield { kind: 'text', index: 1, text: 'ok' }
    await clock.advance(400)
    spent += requestCosts[requestsRun++] ?? 0
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(1_000, 900, 60_000, 4_000) }
  })
  on('tool.check', (_, e) => {
    const command = String((e.input as { command?: string }).command ?? '')
    if (command.startsWith('git push')) return { decision: 'deny', rule: 'Bash(git push:*)' }
    if (command.startsWith('rm')) return { decision: 'ask', reason: 'Bash needs approval' }
    return { decision: 'allow' }
  })
  on('tool.run', async () => {
    await clock.advance(800)
    return { result: 'x' }
  })
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  const messages = [{ role: 'user', text: 'hello', toolUses: [] }]
  // the context grows to each figure given in sixteen steps, as it does over a turn's requests
  let filled = 24_000
  const measure = async (tokens = filled) => {
    for (const from = filled; filled < tokens;) {
      filled = Math.min(tokens, filled + (tokens - from) / 16)
      await $.session.measure({ changed: ['cost', 'context'], context: { window: 200_000, tokens: filled, percent: filled / 2000 }, rateLimits: [], cost: { usd: spent } } as never)
    }
  }
  const compact = async (trigger: 'auto' | 'manual') => {
    await $.session.compact({ trigger, messages } as never)
    filled = 41_000
  }
  const step = async (turnId: string, index: number) => {
    const stream = $.turn.step({ turnId, index, model: 'claude-opus-5-5', messageCount: 1 })
    while (!(await stream.next()).done) {}
  }

  await measure(30_000)
  await $.turn.start({ text: 'map the auth flow', turnId: 't1' })
  await $.agent.spawn({ tool_use_id: 'tu-a', prompt: 'map it', description: 'map the auth flow', subagentType: 'Explore', parentModel: 'claude-opus-5-5', background: false, fork: false } as never)
  await step('t1', 0)
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  await measure(168_000)

  await clock.advance(60_000)
  await $.turn.start({ text: 'review the session module', turnId: 't2' })
  await step('t2', 0)
  await callTool($, { tool: 'Read', file_path: '/repo/auth/session.ts' }, { response: 'x'.repeat(40_000) })
  await compact('auto')
  await $.tool.call({ tool: 'Bash', command: 'git push --force', tool_use_id: 'tu-push' } as never)
  await $.tool.call({ tool: 'Bash', command: 'rm -rf build', tool_use_id: 'tu-rm' } as never)
  await step('t2', 1)
  await $.turn.complete({ turnId: 't2', answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  await measure(168_000)

  await clock.advance(120_000)
  await compact('manual')
  await $.turn.start({ text: 'fix the auth tests', turnId: 't3' })
  await step('t3', 0)
  for (let i = 0; i < 3; i += 1) await callTool($, { tool: 'Bash', command: 'npm test -- auth' }, { error: 'exit 1' })
  await measure(124_000)

  const ui = await $.ui.mount(pane())
  const lines = await linesOf(ui)
  console.log(`README-SAMPLE\n${lines.join('\n')}\nREADME-END`)
  expect(await lineWith(ui, /^╭─ Turns/)).toMatch(/ session ~\$1\.87 ──$/)
  const figures = lines.filter(line => /^ [▶ ] \d |earlier/.test(line)).map(line => Number(/~\$([\d.]+) +$/.exec(line)![1]))
  expect(figures).toEqual([0.42, 1.14, 0.31])
  expect(await lineWith(ui, /stuck/)).toMatch(/▲ stuck {2}main {2}Bash npm test -- auth/)
  expect((await linesOf(ui)).filter(line => /compacted/.test(line))).toHaveLength(2)
  // the second turn opened, then its calls
  await ui.press({ key: 'turn:2' })
  await ui.press({ key: 'turn:2/calls' })
  const afterPress = await linesOf(ui)
  const opened = afterPress.slice(afterPress.findIndex(line => line.startsWith('╭─ Turns')))
  console.log(`README-OPEN\n${opened.join('\n')}\nREADME-END`)
  expect(await lineWith(ui, /calls \(/)).toMatch(/calls \(3\)/)
  await ui.unmount()
})

test('each turn has its spend and the session total adds up, with earlier for spend before the first turn', async ($, on) => {
  mock.clock(on)
  let spent = 0.1
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('session.measure', () => ({ changed: ['cost'] }))
  on('session.usage', () => ({ value: { startedAt: 0, rateLimits: [], context: { window: 200_000 }, cost: { usd: spent } } as never }))
  const spend = async (usd: number) => {
    spent = usd
    await $.session.measure({ changed: ['cost'], context: { window: 200_000 }, rateLimits: [], cost: { usd } } as never)
  }
  await spend(0.1)
  const turns = [['map the auth flow', 0.41], ['review the session module', 1.55], ['fix the auth tests', 1.97]] as const
  for (const [i, [text, after]] of turns.entries()) {
    await $.turn.start({ text, turnId: `t${i}` })
    await spend(after)
    // the last turn is still running
    if (i < 2) await $.turn.complete({ turnId: `t${i}`, answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  }

  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /^╭─ Turns/)).toMatch(/ session ~\$1\.97 ──$/)
  expect(await lineWith(ui, /fix the auth tests/)).toMatch(/▶ 3 {2}fix the auth tests +0\.0s {2}~\$0\.42 {2}$/)
  expect(await lineWith(ui, /review the session/)).toMatch(/ 2 {2}review the session module +0\.0s {2}~\$1\.14 {2}$/)
  expect(await lineWith(ui, /map the auth/)).toMatch(/ 1 {2}map the auth flow +0\.0s {2}~\$0\.31 {2}$/)
  expect(await lineWith(ui, /earlier/)).toMatch(/earlier +~\$0\.10 {2}$/)
  const figures = (await linesOf(ui)).filter(line => /^ [▶ ] \d |earlier/.test(line)).map(line => Number(/~\$([\d.]+) +$/.exec(line)![1]))
  expect(Math.round(figures.reduce((sum, usd) => sum + usd, 0) * 100)).toBe(197)
  await ui.unmount()
})

test('each request and each turn has its cost, and the turns add up to the session with what came earlier', async ($, on) => {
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
  expect(await lineWith(ui, /^╭─ Turns/)).toMatch(/ session ~\$1\.25 ──$/)
  expect(await lineWith(ui, /▶ 2/)).toMatch(/▶ 2 {2}more +0\.0s {2}~\$0\.090 {2}$/)
  expect(await lineWith(ui, / 1 {2}go /)).toMatch(/ 1 {2}go +0\.0s {2}~\$0\.16 {2}$/)
  // the dollar spent before the first turn this mod saw
  expect(await lineWith(ui, /earlier/)).toMatch(/earlier +~\$1\.00 {2}$/)
  await ui.press({ key: 'turn:1' })
  await ui.press({ key: 'turn:1/requests' })
  expect(await lineWith(ui, /main req 1/)).toMatch(/ ~\$0\.12 {2}$/)
  expect(await lineWith(ui, /main req 2/)).toMatch(/ ~\$0\.030 {2}$/)
  await ui.press({ key: 'turn:1/requests/main:t1:1' })
  expect(await lineWith(ui, /└ cost/)).toMatch(/└ cost {5}~\$0\.030/)
  await ui.press({ key: 'turn:2' })
  await ui.press({ key: 'turn:2/requests' })
  expect(await lineWith(ui, /main req 3/)).toMatch(/ ~\$0\.040 {2}$/)
  // a subagent's request is priced from its own ledger, and numbered in its own agent
  expect(await lineWith(ui, /Explore req 1/)).toMatch(/ ~\$0\.050 {2}$/)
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
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.turn.start({ text: 'lint everything', turnId: 't1' })
  for (let i = 0; i < 6; i += 1) await callTool($, { tool: 'Bash', command: `echo ${i}` })
  await callTool($, { tool: 'Bash', command, tool_use_id: 'tu-long' })

  for (const rows of [12, 24, 40]) {
    const ui = await $.ui.mount(pane(WIDTH, rows))
    await ui.press({ key: 'turn:1' })
    expect(await lineWith(ui, /calls \(7\)/)).toBeDefined()
    await ui.press({ key: 'turn:1/calls' })
    // the classifier's stock phrase is no reason: ok says as much
    if (rows === 40) expect(await lineWith(ui, /auto: /)).toMatch(/└ auto: ok · waited 0\.3s +$/)
    await ui.press({ key: 'turn:1/calls/tu-long' })
    const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
    // a line of one run (a closing line) is found twice, its run being as wide as the line
    const drawn = texts.filter((text, i) => cells(text) >= WIDTH - 1 && text !== texts[i - 1])
    const input = drawn.filter(text => /^ {3}[├└] /.test(text)).map(text => text.replace(/^ {3}[├└] (input)? +/, '').trimEnd()).join('')
    // 12 rows cannot hold the command and its verdicts: what is left out is marked, never dropped in silence
    if (rows === 12) expect(drawn.some(text => /^ {2,3}└ …/.test(text))).toBe(true)
    else expect(input).toContain(`Bash ${command}`)
    // the kit has no conversation to move: the row carries the refusal, where the pane has room for it
    expect(drawn.some(text => /└ chat {5}not moved: \S/.test(text))).toBe(rows !== 12)
    for (const text of texts) expect(cells(text)).toBeLessThanOrEqual(WIDTH)
    expect(drawn.length).toBeLessThanOrEqual(rows)
    // a second press closes the call and leaves its group open
    await ui.press({ key: 'turn:1/calls/tu-long' })
    expect(await lineWith(ui, /├ input/)).toBeUndefined()
    expect(await lineWith(ui, /echo 5/)).toBeDefined()
    await ui.press({ key: 'turn:1/calls' })
    await ui.press({ key: 'turn:1' })
    await ui.unmount()
  }
  expect(parentPath('turn:3/calls/tu-1')).toBe('turn:3/calls')
  expect(parentPath('turn:3')).toBe('')
  expect(wrap('abcdefgh', 3, 2)).toEqual(['abc', 'de…'])
  expect(wrap('世界世界', 4, 5)).toEqual(['世界', '世界'])
})

// ── final review ────────────────────────────────────────────────────────────

declare const setTimeout: (callback: () => void, ms: number) => unknown

test('a stall notifies once, even after its first repeats leave the kept rows', { options: { notify: true } }, async ($, on) => {
  const clock = mock.clock(on)
  const sent: string[] = []
  on('ui.notify', (_, e) => {
    sent.push(e.text)
    return { value: { isSent: true, channel: 'terminal_bell' } as const }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  await $.turn.start({ text: 'watch the run', turnId: 't1' })
  // more calls than the 120 the session keeps
  for (let i = 0; i < 125; i += 1) {
    await callTool($, { tool: 'Bash', command: 'gh run view 42 --exit-status' }, { error: 'exit 1' })
    await clock.advance(1000)
  }
  expect(sent.filter(text => /is stuck/.test(text))).toEqual(['main is stuck: Bash gh run view 42 --exit-status ×3'])
})

test('two prompts in a row count the time the session waited on them, once', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('tool.check', () => ({ decision: 'ask', reason: 'needs approval' }))
  on('classic.PostToolUse', () => ({}))
  await $.turn.start({ text: 'fetch both', turnId: 't1' })
  // a background agent asks; 2 s into its prompt the main thread asks too
  await $.tool.check({ tool: 'WebFetch', input: { url: 'https://a.example' }, tool_use_id: 'tu-agent', agentId: 'agent-aaaa', approver: 'person' } as never)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(2_000)
  await $.tool.check({ tool: 'WebFetch', input: { url: 'https://b.example' }, tool_use_id: 'tu-main', approver: 'person' } as never)
  await clock.advance(8_000)
  // the agent's prompt is answered; the main thread's shows for 4 s more
  await $.session.state({ status: 'busy' })
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(4_000)
  await $.session.state({ status: 'busy' })
  await $.classic.PostToolUse({ tool_name: 'WebFetch', tool_input: { url: 'https://a.example' }, tool_use_id: 'tu-agent', agent_id: 'agent-aaaa', duration_ms: 10, tool_response: '' } as never)
  await $.classic.PostToolUse({ tool_name: 'WebFetch', tool_input: { url: 'https://b.example' }, tool_use_id: 'tu-main', duration_ms: 10, tool_response: '' } as never)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /you answered in/)).toMatch(/you answered in 14s/)
  await ui.press({ key: 'turn:1' })
  expect(await lineWith(ui, / you 14s/)).toMatch(/^ {4}(.* {2})?you 14s( {2}.*)? +$/)
  await ui.unmount()
})

test("a subagent's prompt while an approved main call runs is not the turn's wait", async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('tool.check', () => ({ decision: 'ask', reason: 'needs approval' }))
  on('classic.PostToolUse', () => ({}))
  await $.turn.start({ text: 'build and look', turnId: 't1' })
  // the main thread's build is approved after 3 s and runs on
  await $.tool.check({ tool: 'Bash', input: { command: 'npm run build' }, tool_use_id: 'tu-build', approver: 'person' } as never)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(3_000)
  await $.session.state({ status: 'busy' })
  // meanwhile a background agent asks, and waits 5 s on its prompt
  await $.tool.check({ tool: 'WebFetch', input: { url: 'https://a.example' }, tool_use_id: 'tu-agent', agentId: 'agent-aaaa', approver: 'person' } as never)
  await $.session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  await clock.advance(5_000)
  await $.session.state({ status: 'busy' })
  await $.classic.PostToolUse({ tool_name: 'WebFetch', tool_input: { url: 'https://a.example' }, tool_use_id: 'tu-agent', agent_id: 'agent-aaaa', duration_ms: 10, tool_response: '' } as never)
  await $.classic.PostToolUse({ tool_name: 'Bash', tool_input: { command: 'npm run build' }, tool_use_id: 'tu-build', duration_ms: 5_000, tool_response: '' } as never)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /you answered in/)).toMatch(/you answered in 8\.0s/)
  await ui.press({ key: 'turn:1' })
  expect(await lineWith(ui, / you 3\.0s/)).toMatch(/^ {4}(.* {2})?you 3\.0s( {2}.*)? +$/)
  await ui.unmount()
})

test('a stall in one turn is not stuck in the next', async ($, on) => {
  mock.clock(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  await $.turn.start({ text: 'go', turnId: 't1' })
  for (let i = 0; i < 3; i += 1) await callTool($, { tool: 'Bash', command: 'npm test' }, { error: 'exit 1' })
  // Esc, then a new prompt
  await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: true } as never)
  await $.turn.start({ text: 'try something else', turnId: 't2' })
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /stuck/)).toBeUndefined()
  await ui.unmount()
  // the same failure once more in the new turn is its first, not a fourth
  await callTool($, { tool: 'Bash', command: 'npm test' }, { error: 'exit 1' })
  const after = await $.ui.mount(pane())
  expect(await lineWith(after, /stuck/)).toBeUndefined()
  await after.unmount()
})

test('a notification does not hold up the result of the call that set it off', { options: { notify: true } }, async ($, on) => {
  mock.clock(on)
  let releaseNotification = () => {}
  const notificationDone = new Promise<void>(resolve => { releaseNotification = resolve })
  let hasResultPassed = false
  // the person's Notification hook is slow
  on('ui.notify', async () => {
    await notificationDone
    return { value: { isSent: true, channel: 'terminal_bell' } as const }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUseFailure', () => {
    hasResultPassed = true
    return {}
  })
  await $.turn.start({ text: 'go', turnId: 't1' })
  for (let i = 0; i < 2; i += 1) await callTool($, { tool: 'Bash', command: 'npm test' }, { error: 'exit 1' })
  hasResultPassed = false
  // the third failure makes the stall, and its notification
  const third = callTool($, { tool: 'Bash', command: 'npm test' }, { error: 'exit 1' })
  try {
    await Promise.race([third, new Promise(resolve => setTimeout(() => resolve(undefined), 500))])
    expect(hasResultPassed).toBe(true)
  } finally {
    releaseNotification()
    await third
  }
})

test('an agent row says how long its call has run, from a minute', async ($, on) => {
  mock.clock(on, { now: 125_000 })
  const labelOf = watchAgentLabel(on as never)
  const sleeping = [{ id: 'tu-run', tool: 'Bash', summary: 'sleep 300', callHash: 'h-run', turn: 1, startedAt: 0, status: 'run', agentId: 'a1' }]
  seed(on as never, agentSeed('plan', true, sleeping))
  const row = await $.ui.mount(agentRow('terminal'))
  expect(labelOf()).toBe('map the auth flow · Bash sleep 300 for 2m')
  await row.unmount()
  expect(agentRowLabel(agentSeed('plan', true, sleeping) as never, 'a1', 'map the auth flow', 59_000)).toBe('map the auth flow · Bash sleep 300')
})

test('a /clear starts the pane over', async ($, on) => {
  mock.clock(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('session.end', () => ({ sessionId: 's1' }))
  await $.turn.start({ text: 'before the clear', turnId: 't1' })
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /before the clear/)).toBeUndefined()
  await ui.unmount()
})

test('session rows: stale after 30 s, cleared when no other is active, the waiting first', () => {
  const row = (id: string, beatAt: number, state = 'IDLE', since = 0): PeerRow => ({ sessionId: id, project: id, title: '', state, color: 'inactive', since, beatAt })
  const NOW = 100_000
  expect(isActive(row('a', NOW - 30_000), NOW)).toBe(true)
  expect(isActive(row('a', NOW - 30_001), NOW)).toBe(false)
  const rows = { 'session:me': row('me', NOW), 'session:old': row('old', NOW - 60_000), 'session:b': row('b', NOW - 1000) }
  // another is active: only the stale go, and the ending session's own
  expect(keysToDelete(rows, 'session:me', NOW, false)).toEqual(['session:old'])
  expect(keysToDelete(rows, 'session:me', NOW, true).sort()).toEqual(['session:me', 'session:old'])
  // none other active: every row goes, at the start as at the end
  const alone = { 'session:me': row('me', NOW), 'session:old': row('old', NOW - 60_000) }
  expect(keysToDelete(alone, 'session:me', NOW, true).sort()).toEqual(['session:me', 'session:old'])
  expect(keysToDelete(alone, 'session:me', NOW, false).sort()).toEqual(['session:me', 'session:old'])
  // a working session before an idle one, however long idle: a folder's row speaks for its first
  expect(byUrgency([row('i', 0, 'IDLE', 1), row('c', 0, 'CALLING', 5)]).map(r => r.sessionId)).toEqual(['c', 'i'])
  expect(byUrgency([row('i', 0, 'IDLE', 1), row('s', 0, 'STUCK ×3', 5), row('w2', 0, 'WAITING ON YOU', 9), row('w1', 0, 'WAITING ON YOU', 2)]).map(r => r.sessionId))
    .toEqual(['w1', 'w2', 's', 'i'])
})

type StoreOn = (event: string, hook: (_: unknown, e: { key: string; value?: unknown }) => unknown) => void
// The plugin's store, kept in the test where it can read it: the kit's \$ has no store of its own.
const memoryStore = (on: StoreOn, entries: Record<string, unknown>, beforeSet?: (value: unknown) => Promise<void>, canList = () => true) => {
  const kept = new Map(Object.entries(entries))
  on('store.get', (_, e) => ({ value: kept.get(e.key) }))
  on('store.set', async (_, e) => {
    await beforeSet?.(e.value)
    kept.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined }
  })
  on('store.delete', (_, e) => (kept.delete(e.key), { value: undefined }))
  on('store.keys', () => (canList() ? { value: [...kept.keys()] } : { deny: 'lock not had in time' }))
  return kept
}

const NOW_PEERS = 2_000_000
const peer = (id: string, project: string, state: string, beatAt: number, more: Partial<PeerRow> = {}): PeerRow =>
  ({ sessionId: id, project, title: '', state, color: 'inactive', since: beatAt, beatAt, ...more })
type Body = Parameters<TestBody>
// A session of this machine starting, with the id `id()` answers as $.session.id() at each call.
const startSession = async ($: Body[0], on: Body[1], id: () => string, isInteractive = true) => {
  on('command.register', () => ({ value: { command: 'loopscope' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: id() }))
  await $.session.start({ cwd: '/home/me/loopscope', surface: isInteractive ? 'terminal' : null, isInteractive })
}

test('another session waiting on you is listed first; a stale one is neither shown nor kept', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  const store = memoryStore(on as never, {
    'session:sB': peer('sB', 'nexus', 'WAITING ON YOU', NOW_PEERS - 2000, { color: 'warning', waitingFor: 'permission prompt', since: NOW_PEERS - 120_000, title: 'fix footer resets' }),
    'session:sC': peer('sC', 'api', 'IDLE', NOW_PEERS - 60_000),
    'session:sD': peer('sD', 'docs', 'AGENTS ×2', NOW_PEERS - 1000, { color: 'merged' }),
  })
  await startSession($, on, () => 'sA')
  await clock.advance(5000)
  expect(store.get('session:sC')).toBeUndefined()
  expect(store.get('session:sA')).toEqual(expect.objectContaining({ sessionId: 'sA', project: 'loopscope', state: 'IDLE' }))
  const ui = await $.ui.mount(pane())
  const lines = await linesOf(ui)
  expect(lines.find(line => line.includes('Sessions'))).toMatch(/^╭─ Sessions ─+ 3 active ──$/)
  const nexus = lines.findIndex(line => /^ +nexus \(1\) +WAITING ON YOU · permission prompt +2m5s/.test(line))
  const docs = lines.findIndex(line => /^ +docs \(1\) +AGENTS ×2 /.test(line))
  expect(nexus).toBeGreaterThan(-1)
  expect(docs).toBeGreaterThan(nexus)
  expect(lines.some(line => /^ +api /.test(line))).toBe(false)
  // this session is one of them
  expect(lines.some(line => /^ +loopscope \(1\) +IDLE /.test(line))).toBe(true)
  await ui.unmount()
})

// Four sessions the person named, in one folder, as the owner runs them.
const NAMED_AGENTS = {
  'session:s1': peer('s1', 'orders-agent-public', 'IDLE', NOW_PEERS + 4000, { name: 'orders-research-agent', title: '[cross session message]', since: NOW_PEERS - 9_000_000 }),
  'session:s2': peer('s2', 'orders-agent-public', 'CALLING ×2', NOW_PEERS + 4000, { name: 'orders-coordinator', title: '[cross session message]' }),
  'session:s3': peer('s3', 'orders-agent-public', 'WAITING ON YOU', NOW_PEERS + 4000, { name: 'orders-knowledge-tester-agent', title: 'run the probe', waitingFor: 'permission prompt', since: NOW_PEERS - 600_000 }),
  'session:s4': peer('s4', 'orders-agent-public', 'IDLE', NOW_PEERS + 4000, { title: 'a session nobody named' }),
  'session:s5': peer('s5', 'docs', 'IDLE', NOW_PEERS + 4000, { name: 'docs-writer' }),
}

test('sessions are listed by folder, the folder speaking for its most pressing one; a press shows each by its name', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  memoryStore(on as never, NAMED_AGENTS)
  await startSession($, on, () => 'sA')
  await clock.advance(5000)
  const ui = await $.ui.mount(pane())
  const box = async () => {
    const lines = await linesOf(ui)
    const from = lines.findIndex(line => line.startsWith('╭─ Sessions'))
    return lines.slice(from + 1, lines.findIndex((line, i) => i > from && line.startsWith('╰'))).map(line => line.trimEnd())
  }
  expect(await box()).toEqual([
    /^ orders-agent-public \(4\) +WAITING ON YOU · .*… 10m5s$/,
    /^ {5}orders-knowledge-tester-agent$/,
    /^ loopscope \(1\) +IDLE +/,
    /^ docs \(1\) {17}IDLE +1\.0s$/,
  ].map(pattern => expect.stringMatching(pattern)))

  await ui.press({ key: 'peers/orders-agent-public' })
  expect(await box()).toEqual([
    /^ orders-agent-public \(4\) +WAITING ON YOU · .*… 10m5s$/,
    // the whole name, at the 60 columns of a docked pane
    /^ {6}orders-knowledge-tester-agent {2}WAITING ON YOU.* 10m5s$/,
    /^ {8}└ run the probe$/,
    /^ {6}orders-coordinator +CALLING ×2 +1\.0s$/,
    /^ {6}orders-research-agent +IDLE +2h30m$/,
    // with no name of its own, its last turn's title
    /^ {6}a session nobody named +IDLE +1\.0s$/,
    /^ loopscope \(1\) +IDLE +/,
    /^ docs \(1\) +IDLE +1\.0s$/,
  ].map(pattern => expect.stringMatching(pattern)))

  await ui.press({ key: 'peers/loopscope' })
  // its own row says which it is
  expect((await box()).find(line => line.includes('(this)'))).toMatch(/^ {6}sA \(this\) +IDLE /)
  await ui.press({ key: 'peers/loopscope' })
  expect((await box()).length).toBe(4)
  await ui.unmount()
})

test('opening a folder of sessions keeps the layout it was pressed in, inside the pane', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  memoryStore(on as never, Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`session:p${i}`, peer(`p${i}`, 'api', 'IDLE', NOW_PEERS + 4000, { name: `worker-${i}` })])))
  await startSession($, on, () => 'sA')
  await clock.advance(5000)
  // this session's own folder takes a row of them
  for (const [width, height, listed] of [[60, 40, 12], [60, 14, 5], [30, 14, 5], [60, 10, 3]] as const) {
    const ui = await $.ui.mount(pane(width, height))
    const isFramed = (await linesOf(ui, width)).some(line => line.startsWith('╭─ Sessions'))
    await ui.press({ key: 'peers/api' })
    const lines = await linesOf(ui, width)
    expect(lines.some(line => line.startsWith('╭─ Sessions'))).toBe(isFramed)
    // as many as fit, and how many do not
    expect(lines.filter(line => line.includes('worker-')).length).toBe(listed)
    expect(lines.some(line => line.includes(`… ${12 - listed} more`))).toBe(listed < 12)
    expect(lines.length).toBeLessThanOrEqual(height)
    await ui.press({ key: 'peers/api' })
    await ui.unmount()
  }
})

test("a session's row carries the name the person gave it, as the last start or prompt said it", { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  const store = memoryStore(on as never, {})
  on('classic.SessionStart', () => ({}))
  on('classic.UserPromptSubmit', () => ({}))
  await startSession($, on, () => 'sA')
  const nameAfter = async (said: Promise<unknown>) => {
    await said
    await clock.advance(5000)
    return (store.get('session:sA') as PeerRow).name
  }
  expect(await nameAfter($.classic.SessionStart({ source: 'resume', session_title: 'orders-coordinator' } as never))).toBe('orders-coordinator')
  expect(await nameAfter($.classic.UserPromptSubmit({ prompt: 'go', session_title: 'renamed\u001b' } as never))).toBe('renamed?')
  // resumed into a session with no name: the one before does not stay
  expect(await nameAfter($.classic.SessionStart({ source: 'resume' } as never))).toBeUndefined()
})

test('a session row carries the context fill and the limit windows, for a reader with no pane', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  const store = memoryStore(on as never, {})
  on('session.measure', () => ({ changed: ['promptCache'] }))
  await startSession($, on, () => 'sA')
  await clock.advance(5000)
  // Before any response there is nothing to say: the fields are absent, not zero.
  expect(store.get('session:sA')).not.toHaveProperty('context')
  expect(store.get('session:sA')).not.toHaveProperty('limits')
  await $.session.measure({
    changed: ['promptCache'], context: { window: 200_000, tokens: 124_000, percent: 62 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 85, resetsAt: '2026-12-11T12:00:00Z' }, { kind: 'seven_day', percentUsed: 40 }],
  } as never)
  await clock.advance(5000)
  expect(store.get('session:sA')).toEqual(expect.objectContaining({
    context: { tokens: 124_000, window: 200_000 },
    limits: [{ kind: 'five_hour', percentUsed: 85, resetsAt: Date.parse('2026-12-11T12:00:00Z') }, { kind: 'seven_day', percentUsed: 40 }],
  }))
})

test('the last session to start alone clears the store', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  const store = memoryStore(on as never, { 'session:sX': peer('sX', 'gone', 'IDLE', NOW_PEERS - 60_000), 'session:sY': peer('sY', 'gone', 'IDLE', NOW_PEERS - 31_000) })
  await startSession($, on, () => 'sA')
  await clock.advance(5000)
  expect([...store.keys()]).toEqual(['session:sA'])
})

test('the last session to end clears the store', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  const store = memoryStore(on as never, {})
  on('session.end', () => ({ sessionId: 'sA' }))
  await startSession($, on, () => 'sA')
  await clock.advance(5000)
  expect(store.has('session:sA')).toBe(true)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'sA', resume: { id: 'sA' } } as never)
  expect([...store.keys()]).toEqual([])
})

test('a session ending while another is active takes only its own row', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  const store = memoryStore(on as never, { 'session:sB': peer('sB', 'nexus', 'IDLE', NOW_PEERS + 4000) })
  on('session.end', () => ({ sessionId: 'sA' }))
  await startSession($, on, () => 'sA')
  await clock.advance(5000)
  expect(store.has('session:sA')).toBe(true)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'sA', resume: { id: 'sA' } } as never)
  expect([...store.keys()]).toEqual(['session:sB'])
})

test('an idle session keeps its row fresh', { timeoutMs: 30_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  const store = memoryStore(on as never, {})
  await startSession($, on, () => 'sA')
  for (let i = 1; i <= 3; i += 1) {
    await clock.advance(5000)
    expect((store.get('session:sA') as PeerRow).beatAt).toBe(NOW_PEERS + 5000 * i)
  }
})

test('a /clear moves the row to the new id', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  const store = memoryStore(on as never, {})
  let id = 'sA'
  await startSession($, on, () => id)
  await clock.advance(5000)
  id = 'sA2'
  await clock.advance(5000)
  expect([...store.keys()]).toEqual(['session:sA2'])
})

test('a -p run writes nothing and draws no Sessions', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  const store = memoryStore(on as never, { 'session:sB': peer('sB', 'nexus', 'IDLE', NOW_PEERS + 4000) })
  await startSession($, on, () => 'sA', false)
  await clock.advance(5000)
  expect([...store.keys()]).toEqual(['session:sB'])
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /Sessions/)).toBeUndefined()
  await ui.unmount()
})

test('opening a Permissions group keeps the layout it was pressed in, inside the pane', async ($, on) => {
  mock.clock(on)
  // refused calls carry a note each: an open group of them is twice as tall as its count
  seed(on as never, { ...storedActivity(Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, tool: 'Bash', summary: `rm ${i}`, callHash: `h${i}`, turn: 0, startedAt: 0, status: 'deny', denied: 'blocked by Bash(rm:*)', permission: { decision: 'deny', by: 'rule', source: 'Bash(rm:*)' }, durationMs: 10 }))), outcomes: { ok: 0, err: 0, deny: 10 } })
  const ui = await $.ui.mount(pane(60, 20))
  expect(await lineWith(ui, /^╭─ Permissions/)).toBeDefined()
  await ui.press({ key: 'perm/deny' })
  const lines = await linesOf(ui)
  expect(lines.some(line => line.startsWith('╭─ Permissions'))).toBe(true)
  expect(lines.some(line => /^ ⊘ refused \(10\)/.test(line))).toBe(true)
  expect(lines.length).toBeLessThanOrEqual(20)
  await ui.unmount()
})

test('a beat after the session ends does not write its row back', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  const store = memoryStore(on as never, {})
  on('session.end', () => ({ sessionId: 'sA' }))
  await startSession($, on, () => 'sA')
  await clock.advance(5000)
  expect(store.has('session:sA')).toBe(true)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'sA', resume: { id: 'sA' } } as never)
  await clock.advance(10_000)
  expect([...store.keys()]).toEqual([])
})

test('a beat that read an older state never lands after a newer one', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  let release = () => {}
  const held = new Promise<void>(resolve => { release = () => resolve() })
  // the first write, of the state before the wait, is held until the wait's own write has been asked for
  const store = memoryStore(on as never, {}, async value => { if ((value as PeerRow).state === 'IDLE') await held })
  on('session.state', (_, e) => ({ status: e.status }))
  await startSession($, on, () => 'sA')
  await $.session.state({ status: 'waiting', waitingFor: 'dialog open' })
  release()
  await clock.advance(1000)
  await new Promise<void>(resolve => setTimeout(() => resolve(), 50))
  expect((store.get('session:sA') as PeerRow).state).toBe('WAITING ON YOU')
})

test('a state keeps its time while only its count changes, and a folder is named on any platform', () => {
  expect(stateKind('CALLING ×2')).toBe(stateKind('CALLING'))
  expect(stateKind('STUCK ×4')).toBe(stateKind('STUCK ×3'))
  expect(stateKind('AGENTS ×1')).not.toBe(stateKind('IDLE'))
  expect(projectOf('/home/me/loopscope')).toBe('loopscope')
  expect(projectOf('C:\\Users\\me\\api\\')).toBe('api')
})

test('the allow suggestion also waits while a question or a dialog is open', async ($, on) => {
  mock.clock(on)
  seed(on as never, { ...storedActivity([]), personWait: { waitingFor: 'input needed', since: 0 } })
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /→ allow/)).toBeUndefined()
  await ui.unmount()
})

test('a call still running when 120 newer ones come is kept, and counted when it ends', async ($, on) => {
  mock.clock(on)
  const stateOf = watchState(on as never)
  on('tool.call', () => ({ result: {} }))
  on('classic.PostToolUse', () => ({}))
  on('classic.PostToolUseFailure', () => ({}))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.tool.call({ tool: 'Agent', prompt: 'long work', tool_use_id: 'tu-long' } as never)
  for (let i = 0; i < 120; i += 1) await callTool($, { tool: 'Bash', command: `echo ${i}` })
  await $.classic.PostToolUse({ tool_name: 'Agent', tool_input: { prompt: 'long work' }, tool_use_id: 'tu-long', tool_response: 'done' } as never)
  expect(stateOf().outcomes.ok).toBe(121)
})

test('a malformed row in the store does not hide the other sessions', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  memoryStore(on as never, { 'session:bad': null, 'session:sB': peer('sB', 'nexus', 'IDLE', NOW_PEERS + 4000) })
  await startSession($, on, () => 'sA')
  await clock.advance(5000)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /^ +nexus \(1\) +IDLE/)).toBeDefined()
  await ui.unmount()
})

test('while its own writes fail a session still reads the others, and drops them once they go stale', { timeoutMs: 30_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  let canRead = true
  const kept = memoryStore(on as never, { 'session:sB': peer('sB', 'nexus', 'IDLE', NOW_PEERS + 4000) }, async () => { throw new Error('lock not had in time') }, () => canRead)
  await startSession($, on, () => 'sA')
  await clock.advance(5000)
  expect(kept.has('session:sA')).toBe(false)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /^ +nexus \(1\) +IDLE/)).toBeDefined()
  await ui.unmount()
  // reads fail too, and sB stops beating: its row goes stale and leaves the pane
  canRead = false
  await clock.advance(35_000)
  const later = await $.ui.mount(pane())
  expect(await lineWith(later, /nexus/)).toBeUndefined()
  await later.unmount()
})

test('an ending session deletes its own row first, even when the cleanup scan fails', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  let canList = true
  const kept = memoryStore(on as never, {}, undefined, () => canList)
  on('session.end', () => ({ sessionId: 'sA' }))
  await startSession($, on, () => 'sA')
  await clock.advance(5000)
  expect(kept.has('session:sA')).toBe(true)
  canList = false
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'sA', resume: { id: 'sA' } } as never)
  expect(kept.has('session:sA')).toBe(false)
})

test("pure helpers: git's own output gives each file its letter and its lines", () => {
  // Printed by git 2.53 in a repository holding one of each; hashes shortened.
  const status = [
    '1 .M N... 100644 100644 100644 bdc955b bdc955b bin.dat', '1 .D N... 100644 100644 000000 abaddc0 abaddc0 gone.ts',
    '1 .M N... 100644 100644 100644 de98044 de98044 plain.ts', '1 .M N... 100644 100644 100644 bca70f3 bca70f3 sp ace/perché.ts',
    '1 A. N... 000000 100644 100644 0000000 b478595 staged.ts', '2 RM N... 100644 100644 100644 a470291 a470291 R100 to.ts', 'from.ts',
    'u UU N... 100644 100644 100644 100644 d00491f ba2906d 2299c37 both.ts', '? new/tab\tname.ts', '? new/un tracked.ts', '',
  ].join('\0')
  const numstat = ['-\t-\tbin.dat', '4\t0\tboth.ts', '0\t1\tgone.ts', '2\t1\tplain.ts', '1\t0\tsp ace/perché.ts', '1\t0\tstaged.ts', '1\t0\t', 'from.ts', 'to.ts', ''].join('\0')
  const changed = changedFilesOf(status, numstat)
  expect(changed.map(f => `${f.letter} ${f.path} +${f.added} -${f.removed}`)).toEqual([
    'M bin.dat +0 -0', 'D gone.ts +0 -1', 'M plain.ts +2 -1', 'M sp ace/perché.ts +1 -0', 'A staged.ts +1 -0', 'R to.ts +1 -0',
    'U both.ts +4 -0', 'A new/tab?name.ts +0 -0', 'A new/un tracked.ts +0 -0',
  ])
  expect(changed[5]).toMatchObject({ renamedFrom: 'from.ts' })
  // a repository with no commit: git has nothing to count against
  expect(changedFilesOf('1 A. N... 000000 100644 100644 0000000 7898192 a\0? b\0', '').map(f => `${f.letter} ${f.path}`)).toEqual(['A a', 'A b'])
  // `git rm --cached` leaves one file on two lines
  expect(changedFilesOf('1 D. N... 100644 000000 000000 abaddc0 0000000 x\0? x\0', '0\t3\tx\0')).toEqual([{ path: 'x', letter: 'D', added: 0, removed: 3 }])
  expect(changedFilesOf('', '')).toEqual([])
})

test('pure helpers: a call names the folders it may have written in', () => {
  const written = (input: unknown, roots: string[] = []) => foldersWritten(input, '/home/me/app', '/home/me', roots)
  const command = (text: string, roots?: string[]) => written({ command: text }, roots)
  expect(command('sed -i s/a/b/ x.ts')).toEqual(['/home/me/app'])
  expect(command('cd /work/core && python3 - <<EOF')).toEqual(['/work/core'])
  expect(command('set -e\ncd ../other; (cd sub && make); git -C /work/core commit -qm x')).toEqual(['/home/me/app/../other', '/home/me/app/../other/sub', '/work/core'])
  expect(command('cd "/work/my core" && cd \'a b\'')).toEqual(['/work/my core', '/work/my core/a b'])
  expect(command('cd ~/wt/a && git -C $HOME/wt/b status; cd ${HOME}')).toEqual(['/home/me/wt/a', '/home/me/wt/b', '/home/me'])
  expect(command('git -c user.name=t -C /work/core add .')).toEqual(['/work/core'])
  // a word that only ends in cd, or a folder in a variable, names nothing
  expect(command('abcd /work/core; cd "$TARGET"')).toEqual(['/home/me/app'])
  // a repository already met is found by its path alone, a longer name that starts like it is not
  expect(command('cat > /work/core/a.ts', ['/work/core', '/work/co'])).toEqual(['/home/me/app', '/work/core'])
  expect(written({ file_path: '/work/core/src/a.ts', content: 'cd /elsewhere' })).toEqual(['/work/core/src'])
  expect(written({ notebook_path: '/n.ipynb' })).toEqual(['/'])
  expect(written({ file_path: 'C:\\work\\a.ts' })).toEqual(['C:\\work'])
  expect(written({ to: 'main', message: 'done' })).toEqual([])
  expect(written(undefined)).toEqual([])
})

test('pure helpers: a file enters the list once it differs from the snapshot', () => {
  const file = (path: string, added: number, removed: number, letter: ChangedFile['letter'] = 'M'): ChangedFile => ({ path, letter, added, removed })
  const baseline = signaturesOf([file('old.ts', 5, 2), file('again.ts', 1, 0)])
  // old.ts stands as the snapshot had it; again.ts was changed again; new.ts was not there
  const first = trackFiles([], baseline, [file('old.ts', 5, 2), file('again.ts', 3, 0), file('new.ts', 0, 0, 'A')], 10)
  expect(first).toEqual([
    { path: 'again.ts', letter: 'M', added: 3, removed: 0, changedAt: 10, isInDiff: true },
    { path: 'new.ts', letter: 'A', added: 0, removed: 0, changedAt: 10, isInDiff: true },
  ])
  // again.ts leaves the diff (a commit) and keeps its figures; new.ts stands; later.ts comes, the newest change first
  const second = trackFiles(first, baseline, [file('old.ts', 5, 2), file('new.ts', 0, 0, 'A'), file('later.ts', 1, 1)], 20)
  expect(second).toEqual([
    { path: 'later.ts', letter: 'M', added: 1, removed: 1, changedAt: 20, isInDiff: true },
    { path: 'again.ts', letter: 'M', added: 3, removed: 0, changedAt: 10, isInDiff: false },
    { path: 'new.ts', letter: 'A', added: 0, removed: 0, changedAt: 10, isInDiff: true },
  ])
  // a row whose figures move comes first; a file renamed after it was listed is listed once, under its new name
  const third = trackFiles(second, baseline, [file('new.ts', 0, 0, 'A'), { ...file('moved.ts', 2, 0, 'R'), renamedFrom: 'later.ts' }, file('again.ts', 4, 1)], 30)
  expect(third.map(r => `${r.letter} ${r.path} ${r.changedAt} ${r.isInDiff}`)).toEqual(['R moved.ts 30 true', 'M again.ts 30 true', 'A new.ts 10 true'])
})

type AnyOn = (event: string, hook: (_: unknown, e: never) => unknown) => void
const START = '/home/me/loopscope'
const modified = (path: string) => `1 .M N... 100644 100644 100644 aaaaaaa aaaaaaa ${path}\0`
const deleted = (path: string) => `1 .D N... 100644 100644 000000 aaaaaaa aaaaaaa ${path}\0`
const untracked = (path: string) => `? ${path}\0`
type FakeRepository = { status: () => string | { exitCode: number; stderr: string }; numstat?: () => string; before?: () => Promise<void> }
/**
 * git and the disk, answered by the test: the repositories by root, and when a path was last touched (by default, long
 * before the session). `asked` collects what git was run for, `status /root` and the like.
 */
const fakeGit = (on: AnyOn, repositories: Record<string, FakeRepository>, touchedAt: Record<string, number> = {}) => {
  const asked: string[] = []
  const answer = (stdout: string, exitCode = 0, stderr = '') => ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } })
  on('env.get', () => ({ value: '/home/me' }))
  on('fs.exists', (_, e: { path: string }) => ({ value: e.path in repositories }))
  on('fs.stat', (_, e: { path: string }) => ({ value: { kind: 'file', size: 1, mtimeMs: touchedAt[e.path] ?? 1, isLink: false } }))
  on('process.run', async (_, e: { argv: string[]; init: { cwd: string } }) => {
    expect(e.argv[0]).toBe('git')
    const { cwd } = e.init
    const root = Object.keys(repositories).find(path => cwd === path || cwd.startsWith(`${path}/`))
    const verb = e.argv.find(word => ['rev-parse', 'status', 'diff'].includes(word))!
    // the branch comes with the status already asked for: git runs for nothing more
    expect(verb).toBeDefined()
    if (verb === 'status') expect(e.argv).toContain('--branch')
    asked.push(`${verb} ${cwd}`)
    if (root === undefined) return answer('', 128, 'fatal: not a git repository')
    if (verb === 'rev-parse') return answer(`${root}\n`)
    // Its lock would make a commit under way fail.
    expect(e.argv).toContain('--no-optional-locks')
    const repository = repositories[root]!
    if (verb === 'diff') return answer(repository.numstat?.() ?? '')
    const status = repository.status()
    await repository.before?.()
    return typeof status === 'string' ? answer(status) : answer('', status.exitCode, status.stderr)
  })
  return asked
}
// A read of git is never awaited by the hook that asks for it.
const settle = () => new Promise<void>(resolve => setTimeout(() => resolve(), 40))
type Classic = { classic: { PostToolBatch: (e: never) => Promise<unknown> } }
const endBatch = async ($: Classic, ...commands: string[]) => {
  const answered = await $.classic.PostToolBatch({
    cwd: START, tool_calls: commands.map((command, i) => ({ tool_name: 'Bash', tool_input: { command }, tool_use_id: `batch-${i}` })),
  } as never)
  await settle()
  return answered
}
const endTurn = async ($: Body[0], turnId: string) => {
  await $.turn.start({ text: 'go', turnId })
  await $.turn.complete({ turnId, answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  await settle()
}
// A session with Files' surroundings answered; `listed()` is each repository with its rows, `paths()` the start one's.
const filesSession = ($: Body[0], on: Body[1], isInteractive = true) => {
  memoryStore(on as never, {})
  const stateOf = watchState(on as never)
  on('classic.PostToolBatch', () => ({}))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('session.end', () => ({ sessionId: 'sA' }))
  const rowsOf = (root: string) => stateOf().files.find(repository => repository.root === root)?.rows ?? []
  return {
    stateOf, rowsOf,
    paths: (root = START) => rowsOf(root).map(row => row.path),
    start: async () => {
      await startSession($, on, () => 'sA', isInteractive)
      await settle()
    },
  }
}

test('a repository met through the command that wrote in it lists that change, and none from before the session', { timeoutMs: 20_000 }, async ($, on) => {
  mock.clock(on, { now: NOW_PEERS })
  const session = filesSession($, on)
  const tree = '/work/wt/core'
  let status = ''
  fakeGit(on as never, { [START]: { status: () => '' }, [tree]: { status: () => status, numstat: () => '2\t1\tsrc/a.ts\0' } }, {
    [`${tree}/src/a.ts`]: NOW_PEERS + 5, [`${tree}/src/new.ts`]: NOW_PEERS + 5, [`${tree}/lib`]: NOW_PEERS + 5,
  })
  await session.start()
  expect(session.stateOf().files).toEqual([{ root: START, isStart: true, rows: [] }])
  // The command has run when its repository is first heard of. old.ts was changed long before; gone.ts has no time of
  // its own, and the folder that held it was touched since.
  status = modified('src/a.ts') + untracked('src/new.ts') + modified('old.ts') + deleted('lib/gone.ts') + deleted('docs/gone-before.ts')
  await endBatch($, `cd ${tree}/src && sed -i s/a/b/ a.ts`)
  expect(session.rowsOf(tree).map(row => `${row.letter} ${row.path} +${row.added} -${row.removed}`)).toEqual(['M src/a.ts +2 -1', 'A src/new.ts +0 -0', 'D lib/gone.ts +0 -0'])
  expect(session.stateOf().files.map(repository => [repository.root, repository.isStart])).toEqual([[START, true], [tree, false]])
  expect(session.paths()).toEqual([])
})

test('files changed since the session began are kept, what was changed before is not, and a commit keeps the row', { timeoutMs: 20_000 }, async ($, on) => {
  mock.clock(on, { now: NOW_PEERS })
  const session = filesSession($, on)
  let status = modified('old.ts')
  let numstat = '5\t2\told.ts\0'
  fakeGit(on as never, { [START]: { status: () => status, numstat: () => numstat } })
  await session.start()
  expect(session.paths()).toEqual([])
  status = modified('old.ts') + modified('new.ts')
  numstat = '5\t2\told.ts\0' + '3\t1\tnew.ts\0'
  await endBatch($, 'make')
  const listed = { path: 'new.ts', letter: 'M', added: 3, removed: 1, changedAt: NOW_PEERS, isInDiff: true }
  expect(session.rowsOf(START)).toEqual([listed])
  // a commit: git lists nothing, the row stays with the figures it had
  status = ''
  await endBatch($, 'git commit -qam x')
  expect(session.rowsOf(START)).toEqual([{ ...listed, isInDiff: false }])
  // a turn's end reads too: what changed while the answer was written
  status = modified('late.ts')
  await endTurn($, 't1')
  expect(session.paths()).toEqual(['late.ts', 'new.ts'])
})

test("git is asked only for the repository a batch may have written in, and for every one met at a turn's end", { timeoutMs: 20_000 }, async ($, on) => {
  mock.clock(on, { now: NOW_PEERS })
  const session = filesSession($, on)
  on('tool.check', () => ({ decision: 'allow' }))
  const asked = fakeGit(on as never, { [START]: { status: () => '' }, '/work/core': { status: () => '' } })
  const askedNow = () => asked.splice(0)
  await session.start()
  expect(askedNow()).toEqual([`rev-parse ${START}`, `status ${START}`, `diff ${START}`])
  // the engine vouches for the first call and not for the second
  await $.tool.check({ tool: 'Bash', input: { command: 'cd /work/core && git log' }, tool_use_id: 'batch-0', isReadOnly: true } as never)
  await endBatch($, 'cd /work/core && git log')
  expect(askedNow()).toEqual([])
  await endBatch($, 'cd /work/core && make')
  expect(askedNow()).toEqual(['rev-parse /work/core', 'status /work/core', 'diff /work/core'])
  // two calls side by side in one repository: one read, its root known
  await endBatch($, 'cd /work/core && make a', 'cat > /work/core/b.ts')
  expect(askedNow().filter(verb => verb.endsWith('/work/core'))).toEqual(['status /work/core', 'diff /work/core'])
  await $.classic.PostToolBatch({ cwd: START, tool_calls: [{ tool_name: 'SendMessage', tool_input: { to: 'main', message: 'cd /work/core' }, tool_use_id: 'x' }] } as never)
  await settle()
  expect(askedNow()).toEqual([])
  await endTurn($, 't1')
  expect(askedNow().filter(verb => verb.startsWith('status'))).toEqual([`status ${START}`, 'status /work/core'])
})

test('a /clear starts the list over, even with a read of git under way', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_PEERS })
  const session = filesSession($, on)
  let status = modified('old.ts')
  let held: Promise<void> | undefined
  const touchedAt: Record<string, number> = {}
  fakeGit(on as never, { [START]: { status: () => status, before: async () => { await held } }, '/work/core': { status: () => modified('a.ts') + modified('b.ts') } }, touchedAt)
  await session.start()
  status = modified('old.ts') + modified('new.ts')
  await endBatch($, 'make')
  expect(session.paths()).toEqual(['new.ts'])
  // a read that began before the clear answers after it: what it found changed before the clear too
  let release = () => {}
  held = new Promise<void>(resolve => { release = () => resolve() })
  status += modified('before-the-clear.ts')
  await $.classic.PostToolBatch({ cwd: START, tool_calls: [{ tool_name: 'Bash', tool_input: { command: 'make' }, tool_use_id: 'x' }] } as never)
  await clock.advance(1000)
  await $.session.end({ reason: 'clear', sessionId: 'sA', resume: { id: 'sA' } } as never)
  release()
  held = undefined
  await settle()
  expect(session.paths()).toEqual([])
  await endBatch($, 'make')
  expect(session.paths()).toEqual([])
  status += modified('after-the-clear.ts')
  await endBatch($, 'make')
  expect(session.paths()).toEqual(['after-the-clear.ts'])
  // a repository first met after the clear: the clear is where its list begins
  touchedAt['/work/core/a.ts'] = NOW_PEERS + 500
  touchedAt['/work/core/b.ts'] = NOW_PEERS + 1500
  await endBatch($, 'cd /work/core && make')
  expect(session.paths('/work/core')).toEqual(['b.ts'])
})

test('a -p run asks git nothing', { timeoutMs: 20_000 }, async ($, on) => {
  mock.clock(on, { now: NOW_PEERS })
  const session = filesSession($, on, false)
  const asked = fakeGit(on as never, { [START]: { status: () => modified('new.ts') } })
  await session.start()
  await endBatch($, 'make')
  await endTurn($, 't1')
  expect(asked).toEqual([])
})

test('a folder in no repository is left alone; a list git refuses or fails to give keeps the rows; a worktree taken away dims them', { timeoutMs: 20_000 }, async ($, on) => {
  mock.clock(on, { now: NOW_PEERS })
  const session = filesSession($, on)
  const repositories: Record<string, FakeRepository> = {}
  fakeGit(on as never, repositories)
  await session.start()
  await endBatch($, 'make')
  expect(session.stateOf()?.files ?? []).toEqual([])
  // `git init` since: found at the next batch
  let status: ReturnType<FakeRepository['status']> = ''
  repositories[START] = { status: () => status }
  await endBatch($, 'git init')
  status = modified('new.ts')
  await endBatch($, 'make')
  expect(session.paths()).toEqual(['new.ts'])
  status = { exitCode: 128, stderr: 'fatal: \u001b[31mindex file corrupt\nand more' }
  await endBatch($, 'make')
  // a control character would have the engine refuse the whole pane
  expect(session.stateOf().files[0]).toMatchObject({ rows: [{ path: 'new.ts' }], unknown: 'fatal: ?[31mindex file corrupt' })
  repositories[START] = { status: () => { throw new Error('still running after 5 s') } }
  expect(await endBatch($, 'make')).toEqual({})
  expect(session.stateOf().files[0]).toMatchObject({ rows: [{ path: 'new.ts', isInDiff: true }], unknown: 'git did not answer' })
  repositories[START] = { status: () => Array.from({ length: 501 }, (_, i) => untracked(`build/${i}.o`)).join('') }
  await endBatch($, 'make')
  expect(session.stateOf().files[0]).toMatchObject({ rows: [{ path: 'new.ts' }], unknown: 'more than 500 changed files' })
  delete repositories[START]
  await endBatch($, 'git worktree remove .')
  expect(session.stateOf().files[0]).toEqual({ root: START, isStart: true, rows: [expect.objectContaining({ path: 'new.ts', isInDiff: false })] })
})

const fileRow = (path: string, letter: string, added: number, removed: number, changedAt: number, isInDiff = true) =>
  ({ path, letter, added, removed, changedAt, isInDiff })
const repository = (rows: unknown[], more: { root?: string; isStart?: boolean; unknown?: string } = {}) => ({ root: START, isStart: true, ...more, rows })

test('with files changed in more than one repository each has its name above its files, the latest change first', async ($, on) => {
  mock.clock(on)
  const other = repository([fileRow('silica_core/ui/mcp.py', 'M', 12, 3, 50), fileRow('TOOLS.md', 'M', 1, 0, 40)], { root: '/work/silica-wt/core-index-image', isStart: false })
  const start = repository([fileRow('README.md', 'M', 2, 2, 30)])
  const untouched = repository([], { root: '/work/silica-core', isStart: false })
  seed(on as never, { ...storedActivity([]), files: [start, untouched, other] })
  const ui = await $.ui.mount(pane())
  const lines = await linesOf(ui)
  const head = lines.findIndex(line => /^╭─ Files ─+ 3 files · \+15 −5 ──$/.test(line))
  expect(lines.slice(head + 1, head + 6).map(line => line.trim().replace(/ {2,}/g, ' '))).toEqual([
    'core-index-image', 'M silica_core/ui/mcp.py +12 −3 ━━━━━━━━━━━━', 'M TOOLS.md +1 ━', 'loopscope', 'M README.md +2 −2 ━━━━',
  ])
  expect(lines.some(line => line.includes('silica-core'))).toBe(false)
  await ui.unmount()
})

test('a repository that is not the start one is named even alone, and no name is drawn without a file beneath', async ($, on) => {
  mock.clock(on)
  const many = (root: string, count: number, at: number) => repository(Array.from({ length: count }, (_, i) => fileRow(`${root}-${i}.ts`, 'M', 1, 0, at - i)), { root: `/work/${root}`, isStart: false })
  seed(on as never, { ...storedActivity([]), files: [many('one', 4, 100), many('two', 3, 50)] })
  const ui = await $.ui.mount(pane())
  const lines = await linesOf(ui)
  // six rows: a name and four files leave one, too little for another name and a file
  expect(lines.some(line => /^ +one +$/.test(line))).toBe(true)
  expect(lines.filter(line => /^ +M one-\d\.ts/.test(line)).length).toBe(4)
  expect(lines.some(line => /^ +two +$/.test(line))).toBe(false)
  expect(lines.some(line => /^ +… 3 more +$/.test(line))).toBe(true)
  await ui.unmount()
  const short = await $.ui.mount(pane(30, 12))
  const few = await linesOf(short, 30)
  expect(few.some(line => /^ one +$/.test(line))).toBe(true)
  expect(few.filter(line => /^M one-\d\.ts/.test(line)).length).toBe(1)
  expect(few.length).toBeLessThanOrEqual(12)
  await short.unmount()
})

test("Files lists what changed with its letter and git's figures, as the state orders them", async ($, on) => {
  mock.clock(on)
  seed(on as never, { ...storedActivity([]), files: [repository([fileRow('hooks/register.tsx', 'M', 96, 31, 30), fileRow('docs/new.md', 'A', 0, 0, 20), fileRow('hooks/old.ts', 'D', 0, 1, 10, false)])] })
  const ui = await $.ui.mount(pane())
  const lines = await linesOf(ui)
  expect(lines.find(line => line.includes('Files'))).toMatch(/^╭─ Files ─+ 3 files · \+96 −32 ──$/)
  const at = (pattern: RegExp) => lines.findIndex(line => pattern.test(line))
  const modified = at(/^ +M hooks\/register\.tsx +\+96 −31 {2}━{12} {2}$/)
  // an untracked file has no figures: the engine counts no lines for it
  const added = at(/^ +A docs\/new\.md +$/)
  const deleted = at(/^ +D hooks\/old\.ts +−1 {2}━ {13}$/)
  expect(modified).toBeGreaterThan(at(/^╭─ Turns/))
  expect(added).toBe(modified + 1)
  expect(deleted).toBe(added + 1)
  expect(lines[deleted + 1]).toMatch(/^╰─+$/)
  await ui.unmount()
})

test('Files shows up to six files in a roomy pane, then how many more, and why git gave no list', async ($, on) => {
  mock.clock(on)
  seed(on as never, { ...storedActivity([]), files: [repository(Array.from({ length: 8 }, (_, i) => fileRow(`src/file-${i}.ts`, 'M', 1, 0, 100 - i)), { unknown: 'too many files' })] })
  const ui = await $.ui.mount(pane())
  const lines = await linesOf(ui)
  expect(lines.find(line => line.includes('Files'))).toMatch(/ 8 files · \+8 ──$/)
  // the reason takes one of the six rows: the box is no taller for it
  expect(lines.filter(line => /^ +M src\/file-\d\.ts +\+1 {2}━{12} {2}$/.test(line)).length).toBe(5)
  expect(lines.some(line => /^ +… 3 more +$/.test(line))).toBe(true)
  expect(lines.some(line => /^ +not read: too many files +$/.test(line))).toBe(true)
  await ui.unmount()
})

test('with no file changed there is no Files box', async ($, on) => {
  mock.clock(on)
  seed(on as never, storedActivity([]))
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /Files/)).toBeUndefined()
  await ui.unmount()
})

test('a long path is cut from its start, and Files stays inside a narrow pane', async ($, on) => {
  mock.clock(on)
  seed(on as never, {
    ...storedActivity([]),
    files: [repository([fileRow('a/very/long/path/that/goes/on/and/on/through/many/folders/世界/to/a-file-name.ts', 'M', 1234, 56, 10)], { unknown: 'the repository holds more than 500 changed files' })],
  })
  for (const [columns, rows] of [[30, 12], [30, 22], [44, 40]] as const) {
    const ui = await $.ui.mount(pane(columns, rows))
    for (const found of await ui.findAll({ type: 'Text' })) expect(cells(found.text ?? '')).toBeLessThanOrEqual(columns)
    // the name's end is what a narrow row keeps: `…-file-name.ts` at 30 columns in a frame
    expect(await lineWith(ui, /file-name\.ts/, columns)).toMatch(/^ *M …[^ ]*file-name\.ts \+1\.2k −56 +$/)
    expect(await lineWith(ui, /not read: the repo/, columns)).toBeDefined()
    expect((await linesOf(ui, columns)).length).toBeLessThanOrEqual(rows)
    await ui.unmount()
  }
})

test('in a pane too short for frames Files has two rows, the reason one of them', async ($, on) => {
  mock.clock(on)
  seed(on as never, { ...storedActivity([]), files: [repository(Array.from({ length: 8 }, (_, i) => fileRow(`src/file-${i}.ts`, 'M', 1, 0, 100 - i)), { unknown: 'too many files' })] })
  const ui = await $.ui.mount(pane(30, 12))
  const lines = await linesOf(ui, 30)
  expect(lines.filter(line => /^M src\/file-\d\.ts/.test(line)).length).toBe(1)
  expect(lines.some(line => /^ … 7 more +$/.test(line))).toBe(true)
  expect(lines.some(line => /^ not read: too many files +$/.test(line))).toBe(true)
  expect(lines.length).toBeLessThanOrEqual(12)
  await ui.unmount()
})

test('a file git still lists never falls out of the list, however many there are, and a control character in a name is not drawn', () => {
  const file = (i: number): ChangedFile => ({ path: `f${String(i).padStart(3, '0')}.ts`, letter: 'M', added: 1, removed: 0 })
  const many = Array.from({ length: 250 }, (_, i) => file(i))
  const first = trackFiles([], {}, many, 10)
  expect(first.length).toBe(250)
  // the same diff read again: every row where it was, with the time it had
  expect(trackFiles(first, {}, many, 20)).toEqual(first)
  // a commit takes them all out of the diff: of the files git no longer lists, the latest 200 are kept
  const committed = trackFiles(first, {}, [], 30)
  expect(committed.length).toBe(200)
  expect(committed.every(row => !row.isInDiff)).toBe(true)
  expect(changedFilesOf('2 R. N... 100644 100644 100644 aaaaaaa aaaaaaa R100 evil\u001b[31m\nname\u009b.ts\0old\u0007.ts\0', '')[0]).toMatchObject({ path: 'evil?[31m?name?.ts', renamedFrom: 'old?.ts' })
})

const contextOf = (fills: number[], more: Record<string, unknown> = {}) => ({
  ...storedActivity([]), contextFills: fills,
  context: { tokens: fills[fills.length - 1], window: 400_000, percent: 40, baselineTokens: 46_000, sources: [{ name: 'tools', tokens: 12_000 }, { name: 'skills ecc', tokens: 9_000 }], ...more },
})

test('the context curve keeps its highest point in each column when it has more fills than columns', async ($, on) => {
  mock.clock(on)
  // a hundred requests up to 360k, a compaction to 60k, twenty more
  seed(on as never, contextOf([...Array.from({ length: 100 }, (_, i) => 60_000 + i * 3_000), ...Array.from({ length: 20 }, () => 60_000)]))
  const ui = await $.ui.mount(pane())
  const rows = (await linesOf(ui)).filter(line => /^ \d+k ┤/.test(line))
  expect(rows.map(line => line.slice(1, 5))).toEqual(['400k', '300k', '200k', '100k'])
  for (const line of rows) expect(cells(line)).toBe(WIDTH - 1)
  expect(rows[0]).toMatch(/┤ +[▁▂▃▄▅]+ +▸ +$/)
  expect(rows[3]).toMatch(/┤[▅▆▇█]+▅+ +$/)
  await ui.unmount()
})

test('the context curve has two rows in a short framed pane; under title rules the fixed part is a row of text', async ($, on) => {
  mock.clock(on)
  seed(on as never, contextOf([60_000, 160_000]))
  const short = await $.ui.mount(pane(WIDTH, 24))
  expect((await linesOf(short)).filter(line => /^ \d+k ┤/.test(line)).map(line => line.slice(1, 5))).toEqual(['400k', '200k'])
  await short.unmount()
  const ruled = await $.ui.mount(pane(WIDTH, 14))
  expect((await linesOf(ruled)).filter(line => line.includes('┤'))).toEqual([])
  expect(await lineWith(ruled, /fixed 46k {2}tools 12k · skills ecc 9k/)).toBeDefined()
  await ruled.unmount()
})

test('Files is the last box; each is closed by a line, or by what it has to say with no line after it', async ($, on) => {
  mock.clock(on)
  seed(on as never, { ...contextOf([60_000]), outcomes: { ok: 3, err: 0, deny: 0 }, files: [repository([fileRow('README.md', 'M', 2, 2, 30)])] })
  const ui = await $.ui.mount(pane())
  // a full line is found twice, its one run of text being as wide as the line
  const borders = (await linesOf(ui)).filter((line, i, all) => /^[╭╰]/.test(line) && line !== all[i - 1]).map(line => line.trimEnd())
  const line = `╰${'─'.repeat(WIDTH - 1)}`
  expect(borders.map(border => (border.startsWith('╭') ? border.split(' ')[1] : border))).toEqual([
    'Context', line, 'Permissions', '╰─ you answered in 24s', 'Turns', line, 'Files', line,
  ])
  await ui.unmount()
})

test("pure helpers: a file's hunks, without git's headers and with nothing the engine refuses to draw", () => {
  const diff = 'diff --git a/a.ts b/a.ts\nindex 1..2 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,3 @@ f()\n one\r\n-two\u001b[31m\n+\ttwo\n\n\\ No newline at end of file\n'
  // an empty line is a context line of a repository set to leave its space out
  expect(hunksOf(diff)).toBe('@@ -1,3 +1,3 @@ f()\n one\n-two?[31m\n+\ttwo\n \n\\ No newline at end of file')
  expect(hunksOf('diff --git a/x.png b/x.png\nBinary files a/x.png and b/x.png differ\n')).toBe('')
  expect(hunksOf('')).toBe('')
  // a file turned into a link comes as two: the second one's headers are no lines of the first
  expect(hunksOf('--- a/l\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\ndiff --git a/l b/l\nnew file mode 120000\n--- /dev/null\n+++ b/l\n@@ -0,0 +1 @@\n+y\n')).toBe('@@ -1 +0,0 @@\n-x\n--- /dev/null\n+++ b/l\n@@ -0,0 +1 @@\n+y')
})

const diffPane = { ...pane(), requestId: 'loopscope-diff', props: { ...pane().props, title: 'diff' } } as const
test("a press on a file opens its diff in a pane of its own, read from that file's repository", { timeoutMs: 20_000 }, async ($, on) => {
  mock.clock(on)
  const asked: string[] = []
  const opened: string[] = []
  const stored: string[] = []
  on('state.set', (_, e, next) => (stored.push(JSON.stringify(e)), next(e)))
  const answers: Record<string, string> = { 'src/a.ts': '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-one\n+two\n' }
  on('ui.open', (_, e: { id: string }) => (opened.push(e.id), { value: { isPlaced: true as const } }))
  on('process.run', (_, e: { argv: readonly string[]; init?: { cwd?: string } }) => {
    asked.push(`${e.init?.cwd} ${e.argv.filter(word => !word.startsWith('-')).slice(1).join(' ')}`)
    const path = e.argv[e.argv.length - 1]!
    const isUntracked = path === 'new.ts'
    const isFound = e.argv.includes('--no-index')
    const stdout = e.argv.includes('ls-files') ? (isUntracked ? 'new.ts\0' : '') : isFound ? '@@ -0,0 +1 @@\n+fresh\n' : answers[path] ?? ''
    return { value: { exitCode: isFound ? 1 : 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const root = '/work/silica-wt/core-index-image'
  seed(on as never, { ...storedActivity([]), files: [repository([fileRow('src/a.ts', 'M', 1, 1, 50), fileRow('new.ts', 'A', 0, 0, 40), { ...fileRow('done.ts', 'M', 1, 0, 30), isInDiff: false }], { root, isStart: false })] })
  const ui = await $.ui.mount(pane())
  expect(asked).toEqual([])
  const shown = async (path: string) => {
    await ui.press({ key: `file/${root}/${path}` })
    await settle()
    const diff = await $.ui.mount(diffPane)
    const code = await diff.findAll({ type: 'Code' })
    const drawn = { source: (code[0] as { props?: { source?: string } } | undefined)?.props?.source, lines: (await diff.findAll({ type: 'Text' })).map(found => found.text ?? '') }
    await diff.unmount()
    return drawn
  }
  const tracked = await shown('src/a.ts')
  expect(opened).toEqual(['loopscope-diff'])
  expect(tracked.source).toBe('@@ -1 +1 @@\n-one\n+two')
  // the state outlives the process: no file's text goes there
  expect(stored.some(set => set.includes('src/a.ts'))).toBe(true)
  expect(stored.some(set => set.includes('+two'))).toBe(false)
  expect(tracked.lines.join('\n')).toMatch(/src\/a\.ts/)
  expect(asked.every(line => line.startsWith(`${root} `))).toBe(true)
  // git diffs nothing for a file it does not track: it is held against an empty one
  expect((await shown('new.ts')).source).toBe('@@ -0,0 +1 @@\n+fresh')
  const committed = await shown('done.ts')
  expect(committed.source).toBeUndefined()
  expect(committed.lines.join('\n')).toMatch(/no change against HEAD/)
  // the press of a file opens no row of the pane
  expect((await linesOf(ui)).filter(line => /[├└]/.test(line))).toEqual([])
  await ui.unmount()
})

// ── Limits ──────────────────────────────────────────────────────────────────

const HOUR = 3_600_000
const MINUTE = 60_000

test("pure helpers: a limit window's state, on both sides of each border", () => {
  const now = Date.parse('2026-12-16T10:00:00Z')
  const fiveHour = (percentUsed: number, resetsInMs?: number) =>
    limitWindow({ kind: 'five_hour', percentUsed, resetsAt: resetsInMs === undefined ? undefined : now + resetsInMs }, now)
  const sevenDay = (percentUsed: number, resetsInMs: number) => limitWindow({ kind: 'seven_day', percentUsed, resetsAt: now + resetsInMs }, now)
  // the time left to its reset once this much of the window is gone
  const gone5h = (ms: number) => 5 * HOUR - ms
  const gone7d = (ms: number) => 7 * 24 * HOUR - ms
  expect(fiveHour(40, 0)?.state).toBe('past')
  expect(fiveHour(40, 1)?.state).not.toBe('past')
  expect(fiveHour(100, HOUR)?.state).toBe('reached')
  expect(fiveHour(99.9, gone5h(4 * HOUR))?.state).toBe('fills')
  expect(fiveHour(50)?.state).toBe('unknown')
  expect(fiveHour(50, gone5h(15 * MINUTE - 1))?.state).toBe('measuring')
  expect(fiveHour(50, gone5h(15 * MINUTE))?.state).toBe('fills')
  expect(sevenDay(1, gone7d(24 * HOUR - 1))?.state).toBe('measuring')
  expect(sevenDay(1, gone7d(24 * HOUR))?.state).toBe('resets first')
  expect(fiveHour(40, gone5h(2 * HOUR))?.state).toBe('resets first')
  expect(fiveHour(40.1, gone5h(2 * HOUR))?.state).toBe('fills')
  const empty = fiveHour(0, gone5h(2 * HOUR))!
  expect(empty.state).toBe('resets first')
  expect(limitBarCells(empty, 20)).toEqual({ filled: 0, mark: 8 })
  expect(limitWindow({ kind: 'spend_limit', percentUsed: 10 }, now)).toBeUndefined()
  // the spec's sample: full in 48 minutes, 1h18m before the reset in 2h7m
  const sample = fiveHour(78, 2 * HOUR + 7 * MINUTE)!
  expect(sample.state).toBe('fills')
  expect(Math.floor(sample.fullInMs! / MINUTE)).toBe(48)
  expect(Math.floor((sample.resetsInMs! - sample.fullInMs!) / MINUTE)).toBe(78)
})

test('pure helpers: the limit bar is coloured past its mark only when the window fills', () => {
  const wrong: string[] = []
  for (const width of [20, 10]) {
    for (let used = 0; used <= 99; used += 1) {
      for (let gone = 1; gone <= 99; gone += 1) {
        const state = used > gone ? 'fills' : 'resets first'
        const { filled, mark } = limitBarCells({ state, usedShare: used / 100, goneShare: gone / 100 }, width)
        const isColouredPast = mark !== undefined && filled > mark + 1
        if (mark === undefined || mark < 0 || mark > width - 2 || filled > width || isColouredPast !== (state === 'fills')) {
          wrong.push(`${width} ${used}% used ${gone}% gone: ${filled} filled, mark ${mark}`)
        }
      }
    }
  }
  expect(wrong).toEqual([])
  for (const state of ['past', 'reached', 'unknown', 'measuring'] as const) {
    expect(limitBarCells({ state, usedShare: 0.5, goneShare: 0.3 }, 20).mark).toBeUndefined()
  }
})

const SAMPLE_WINDOWS = [
  { kind: 'five_hour', percentUsed: 78, resetsAt: '2026-12-08T12:07:00Z' },
  { kind: 'seven_day', percentUsed: 34, resetsAt: '2026-12-12T10:00:00Z' },
]

test('Limits: each window with its pace, as the spec draws it', async ($, on) => {
  await planSession($, on, false, SAMPLE_WINDOWS)
  const wide = await $.ui.mount(pane())
  const lines = await linesOf(wide)
  expect(lines.find(line => line.startsWith('╭─ Limits'))).toBe('╭─ Limits ─────────────── 5h fills 1h18m before its reset ──')
  expect(lines).toContain('  5h ━━━━━━━━━━━┃━━━━╌╌╌╌  78%  full in ~48m   resets 2h7m  ')
  expect(lines).toContain('  7d ━━━━━━━╌┃╌╌╌╌╌╌╌╌╌╌╌  34%  resets first     resets 4d  ')
  const at = (start: string) => lines.findIndex(line => line.startsWith(start))
  expect(at('╭─ Limits')).toBeGreaterThan(at('╭─ Now'))
  expect(at('╭─ Limits')).toBeLessThan(at('╭─ Context'))
  await wide.unmount()
  const narrow = await $.ui.mount(pane(36))
  const short = await linesOf(narrow, 36)
  expect(short).toContain('  5h ━━━━━┃━━╌╌  78%  ~48m    2h7m  ')
  expect(short).toContain('  7d ━━━╌┃╌╌╌╌╌  34%  ok        4d  ')
  await narrow.unmount()
})

const turnsHead = async (ui: Mounted) => (await lineWith(ui, /^╭─ Turns/)) ?? (await lineWith(ui, /^─ Turns/))
const hasLimits = async (ui: Mounted) => (await linesOf(ui)).some(line => /^(╭─|─) Limits/.test(line))

test("Limits: the windows are in Limits or in Turns' header, never both, never neither", async ($, on) => {
  await planSession($, on)
  const roomy = await $.ui.mount(pane(WIDTH, 40))
  expect(await hasLimits(roomy)).toBe(true)
  expect(await turnsHead(roomy)).toMatch(/ 2 turns ──$/)
  await roomy.unmount()
  // both windows reset before they fill: a tighter pane leaves them to Turns' header
  const tight = await $.ui.mount(pane(WIDTH, 24))
  expect(await hasLimits(tight)).toBe(false)
  expect(await turnsHead(tight)).toMatch(/ 5h 34% · 7d 61% ──$/)
  await tight.unmount()
})

test('Limits: a window that fills early is drawn in a tighter pane too, and the header counts turns', async ($, on) => {
  await planSession($, on, false, SAMPLE_WINDOWS)
  const tight = await $.ui.mount(pane(WIDTH, 24))
  expect(await hasLimits(tight)).toBe(true)
  expect(await turnsHead(tight)).toMatch(/ 2 turns ──$/)
  await tight.unmount()
})

test('Limits: with the footer on, the windows are only in Limits while one fills, never in Turns\' header', { options: { footer: true } }, async ($, on) => {
  await planSession($, on)
  const ui = await $.ui.mount(pane(WIDTH, 40))
  expect(await hasLimits(ui)).toBe(false)
  expect(await turnsHead(ui)).toMatch(/ 2 turns ──$/)
  await ui.unmount()
})

test('Limits: with the footer on, a window that fills early is drawn', { options: { footer: true } }, async ($, on) => {
  await planSession($, on, false, SAMPLE_WINDOWS)
  const ui = await $.ui.mount(pane(WIDTH, 40))
  expect(await hasLimits(ui)).toBe(true)
  expect(await turnsHead(ui)).toMatch(/ 2 turns ──$/)
  await ui.unmount()
})

const NOW_LIMITS = Date.parse('2026-12-08T10:00:00Z')
const turnSeed = (turn: number) => ({
  turn, title: `turn ${turn}`, startedAt: NOW_LIMITS - HOUR, durationMs: 1000, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, modelMs: 0, thinkMs: 0,
  writeMs: 0, toolsMs: 0, youMs: 0, hooksMs: 0, requests: 0, calls: 0, agents: 0,
})

test('Limits: with a key there is no box and no window in Turns\' header; one turn is a turn', async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, { ...storedActivity([], [turnSeed(1)]), billing: 'api', sessionCostUsd: 1 })
  const key = await $.ui.mount(pane(WIDTH, 40))
  expect(await hasLimits(key)).toBe(false)
  expect(await turnsHead(key)).toMatch(/ session ~\$1\.00 ──$/)
  await key.unmount()
})

test('Limits: one turn on a plan is said in the singular', async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, { ...storedActivity([], [turnSeed(1)]), billing: 'plan', rateLimits: [{ kind: 'five_hour', percentUsed: 34, resetsAt: NOW_LIMITS + 2 * HOUR }] })
  const ui = await $.ui.mount(pane(WIDTH, 40))
  expect(await turnsHead(ui)).toMatch(/ 1 turn ──$/)
  await ui.unmount()
})

test("Limits: a roomy pane where Limits does not fit stays roomy, the windows in Turns' header", async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  const compactions = Array.from({ length: 5 }, (_, i) => ({ at: NOW_LIMITS - (5 - i) * MINUTE, trigger: 'auto', tokensBefore: 168_000, tokensAfter: 41_000 }))
  const files = [repository(Array.from({ length: 6 }, (_, i) => fileRow(`f${i}.ts`, 'M', 1, 1, 60 - i)))]
  const stored = {
    ...storedActivity([], [turnSeed(1), turnSeed(2)]), billing: 'plan', compactions, files,
    rateLimits: [{ kind: 'five_hour', percentUsed: 34, resetsAt: NOW_LIMITS + 2 * HOUR }, { kind: 'seven_day', percentUsed: 61, resetsAt: NOW_LIMITS + 48 * HOUR }],
    context: { tokens: 124_000, window: 200_000, percent: 62 }, contextFills: Array.from({ length: 20 }, (_, i) => 40_000 + i * 4_000),
  }
  seed(on as never, stored)
  // roomy with Limits needs 37 rows; without, 32
  const fits = await $.ui.mount(pane(WIDTH, 37))
  expect(await hasLimits(fits)).toBe(true)
  await fits.unmount()
  const ui = await $.ui.mount(pane(WIDTH, 34))
  const lines = await linesOf(ui)
  expect(await hasLimits(ui)).toBe(false)
  // still roomy: every compaction is listed, where a tighter pane lists one
  expect(lines.filter(line => /compacted/.test(line))).toHaveLength(5)
  expect(await turnsHead(ui)).toMatch(/ 5h 34% · 7d 61% ──$/)
  await ui.unmount()
})

test('Limits: the worst times stay whole, in short words', async ($, on) => {
  // a quarter of an hour gone and 5.1% used: full in 4h39m, beside a reset in 4h45m
  await planSession($, on, false, [{ kind: 'five_hour', percentUsed: 5.1, resetsAt: '2026-12-08T14:45:00Z' }])
  for (const columns of [56, 57, 60]) {
    const ui = await $.ui.mount(pane(columns, 40))
    const row = await lineWith(ui, /^ {2}5h /, columns)
    expect(row).toBeDefined()
    expect(row).not.toMatch(/…/)
    expect(row).toMatch(/ {2}~4h39m +4h45m {2}$/)
    await ui.unmount()
  }
})

test('while idle, Limits is redrawn each minute until its last reset, then rests', { timeoutMs: 30_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_LIMITS })
  let tickWrites = 0
  ;(on as unknown as StateOn)('state.set', (_, e, next) => {
    if (e.key === 'tick') tickWrites += 1
    return next(e)
  })
  on('command.register', () => ({ value: { command: 'loopscope' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.measure', () => ({ changed: ['rateLimits'] }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.measure({
    changed: ['rateLimits'], context: { window: 200_000 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 34, resetsAt: new Date(NOW_LIMITS + 3 * MINUTE).toISOString() }],
  } as never)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /^ {2}5h /)).toMatch(/resets 3m {2}$/)
  await clock.advance(60_000)
  expect(await lineWith(ui, /^ {2}5h /)).toMatch(/resets 2m {2}$/)
  await clock.advance(3 * 60_000)
  // a reset gone by has no time at the right
  expect(await lineWith(ui, /^ {2}5h /)).toMatch(/ 34% {2}reset passed +$/)
  const afterReset = tickWrites
  await clock.advance(5 * 60_000)
  expect(tickWrites).toBe(afterReset)
  await ui.unmount()
})

// ── a turn's time ───────────────────────────────────────────────────────────

test("pure helpers: a bar's cells add up to its width, and a part not zero has one", () => {
  expect(splitCells([1, 1_000_000, 0, 3], 54)).toEqual([1, 52, 0, 1])
  expect(splitCells([1, 1, 1], 10)).toEqual([4, 3, 3])
  expect(splitCells([0, 0], 10)).toEqual([0, 0])
  for (const width of [54, 30]) {
    const split = splitCells([14, 52, 32, 101, 48], width)
    expect(split.reduce((n, c) => n + c, 0)).toBe(width)
    expect(split.every(c => c > 0)).toBe(true)
  }
})

// A finished turn whose time went as given, in seconds: the model's is its wait, think and write together.
const timedTurn = (turn: number, s: { wait?: number; think?: number; write?: number; tools?: number; you?: number; hooks?: number }, more: Record<string, unknown> = {}) => ({
  ...turnSeed(turn), modelMs: ((s.wait ?? 0) + (s.think ?? 0) + (s.write ?? 0)) * 1000, thinkMs: (s.think ?? 0) * 1000, writeMs: (s.write ?? 0) * 1000,
  toolsMs: (s.tools ?? 0) * 1000, youMs: (s.you ?? 0) * 1000, hooksMs: (s.hooks ?? 0) * 1000, cacheReadTokens: 0, ...more,
})
const openTurn = async ($: Body[0], columns: number, turn = 1) => {
  const ui = await $.ui.mount(pane(columns))
  await ui.press({ key: `turn:${turn}` })
  return ui
}

test("an open turn's names take two lines at 60 columns with long times, and the spec's take two at 36", async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, storedActivity([], [
    timedTurn(1, { wait: 14, think: 52, write: 32, tools: 101, you: 48 }),
    timedTurn(2, { wait: 74, think: 772, write: 212, tools: 701, you: 288, hooks: 120 }),
  ]))
  const wide = await openTurn($, WIDTH)
  expect(await lineWith(wide, /^ {4}━/)).toMatch(/^ {4}━{54} {2}$/)
  expect((await linesOf(wide)).filter(line => /^ {4}(wait|tools) /.test(line))).toEqual([
    expect.stringMatching(/^ {4}wait 14s {2}think 52s {2}write 32s {2}tools 1m41s {2}you 48s +$/),
  ])
  await wide.press({ key: 'turn:1' })
  await wide.press({ key: 'turn:2' })
  expect((await linesOf(wide)).filter(line => /^ {4}(wait|you) /.test(line))).toEqual([
    expect.stringMatching(/^ {4}wait 1m14s {2}think 12m52s {2}write 3m32s {2}tools 11m41s +$/),
    expect.stringMatching(/^ {4}you 4m48s {2}hooks 2m0s +$/),
  ])
  await wide.unmount()
  const narrow = await openTurn($, 36)
  expect(await lineWith(narrow, /^ {4}━/, 36)).toMatch(/^ {4}━{30} {2}$/)
  expect((await linesOf(narrow, 36)).filter(line => /^ {4}(wait|tools) /.test(line))).toEqual([
    '    wait 14s  think 52s  write 32s  ',
    expect.stringMatching(/^ {4}tools 1m41s {2}you 48s +$/),
  ])
  await narrow.unmount()
})

test('hooks below 5% of a turn are neither in its bar nor named; a turn cut short has no wait', async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, storedActivity([], [
    timedTurn(1, { tools: 96, hooks: 4 }),
    timedTurn(2, { tools: 95, hooks: 5 }),
    // a request cut short: its think and write pass its time
    { ...timedTurn(3, {}), modelMs: 1000, thinkMs: 800, writeMs: 400 },
  ]))
  const ui = await openTurn($, WIDTH)
  expect(await lineWith(ui, /^ {4}tools /)).toMatch(/^ {4}tools 1m36s +$/)
  await ui.press({ key: 'turn:1' })
  await ui.press({ key: 'turn:2' })
  expect(await lineWith(ui, /^ {4}tools /)).toMatch(/^ {4}tools 1m35s {2}hooks 5\.0s +$/)
  await ui.press({ key: 'turn:2' })
  await ui.press({ key: 'turn:3' })
  expect(await lineWith(ui, /^ {4}think /)).toMatch(/^ {4}think 0\.8s {2}write 0\.4s +$/)
  expect(await lineWith(ui, /^ {4}━/)).toMatch(/^ {4}━{54} {2}$/)
  await ui.unmount()
})

test('a turn with no time yet draws neither bar nor names', async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, storedActivity([], [timedTurn(1, {})]))
  const ui = await openTurn($, WIDTH)
  expect((await linesOf(ui)).filter(line => /━|wait|think|write/.test(line))).toEqual([])
  await ui.unmount()
})

test("a turn's requests say the share of their prompts read from cache", async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, storedActivity([], [
    timedTurn(1, { wait: 1 }, { requests: 1 }),
    timedTurn(2, { wait: 1 }, { requests: 2, tokensIn: 10_000, cacheReadTokens: 9_100 }),
  ]))
  const ui = await openTurn($, WIDTH, 2)
  expect(await lineWith(ui, / requests \(/)).toMatch(/ requests \(2\) {2}91% cached +$/)
  await ui.press({ key: 'turn:2' })
  await ui.press({ key: 'turn:1' })
  // no usage heard: no share
  expect(await lineWith(ui, / requests \(/)).toMatch(/ requests \(1\) +$/)
  await ui.unmount()
})

test('a request adds what it read from cache to its turn', async ($, on) => {
  mock.clock(on)
  const stateOf = watchState(on as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    yield { kind: 'text', index: 0, text: 'ok' }
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(1_000, 50, 9_100, 0) }
  })
  await $.turn.start({ text: 'go', turnId: 't1' })
  for (const index of [0, 1]) {
    const stream = $.turn.step({ turnId: 't1', index, model: 'claude-opus-5-5', messageCount: 1 })
    while (!(await stream.next()).done) {}
  }
  expect(stateOf().turns[0]).toMatchObject({ tokensIn: 20_200, cacheReadTokens: 18_200 })
})

// ── Files: bars and the branch ──────────────────────────────────────────────

test("pure helpers: the branch from git's own header lines", () => {
  // git 2.53's own output, `--branch` with `-z`
  const ahead = '# branch.oid 08cb38add46d7740dda31efee2cf5b67c2978e57\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -0\0? b.txt\0'
  expect(branchOf(ahead)).toEqual({ name: 'main', ahead: 2, behind: 0 })
  expect(changedFilesOf(ahead, '')).toEqual([{ path: 'b.txt', letter: 'A', added: 0, removed: 0 }])
  expect(branchOf(ahead.replace('+2 -0', '+2 -1'))).toEqual({ name: 'main', ahead: 2, behind: 1 })
  expect(branchOf('# branch.oid 08cb38add46d7740dda31efee2cf5b67c2978e57\0# branch.head local-only\0? b.txt\0')).toEqual({ name: 'local-only' })
  expect(branchOf('# branch.oid 08cb38add46d7740dda31efee2cf5b67c2978e57\0# branch.head (detached)\0? b.txt\0')).toEqual({ name: '(detached)' })
  expect(branchOf('# branch.oid (initial)\0# branch.head main\0? a.txt\0')).toEqual({ name: 'main' })
  expect(branchOf('# branch.head evil\u001b[31m\0')).toEqual({ name: 'evil?[31m' })
  expect(branchOf('? a.txt\0')).toBeUndefined()
})

const SAMPLE_FILES = [
  fileRow('hooks/register.tsx', 'M', 128, 14, 40), fileRow('hooks/limits.ts', 'A', 96, 0, 30),
  fileRow('tests/loopscope.test.tsx', 'M', 42, 9, 20), fileRow('docs/reference.md', 'M', 17, 31, 10),
]

test('Files draws a bar per file and the branch, as the spec draws it', async ($, on) => {
  mock.clock(on)
  seed(on as never, { ...storedActivity([]), files: [{ ...repository(SAMPLE_FILES), branch: { name: 'main', ahead: 2, behind: 0 } }] })
  const ui = await $.ui.mount(pane(WIDTH, 40))
  const lines = await linesOf(ui)
  expect(lines.find(line => line.includes('Files'))).toMatch(/^╭─ Files ─+ main ↑2 · 4 files · \+283 −54 ──$/)
  const ends = ['+128 −14  ━━━━━━━━━━━━  ', ' +96      ━━━━━━━━      ', ' +42  −9  ━━━━━         ', ' +17 −31  ━━━━          ']
  SAMPLE_FILES.forEach((file, i) => {
    const line = lines.find(found => found.includes(` ${file.path} `))!
    // a file row is a button: its text starts a cell in, at the frame's margin
    const start = ` ${file.letter} ${file.path} `
    expect([line.slice(0, start.length), line.slice(-ends[i]!.length), cells(line)]).toEqual([start, ends[i], WIDTH - 1])
  })
  await ui.unmount()
  const narrow = await $.ui.mount(pane(50, 40))
  expect(await lineWith(narrow, /register\.tsx/, 50)).toMatch(/^ +M hooks\/register\.tsx +\+128 −14 {2}$/)
  expect((await linesOf(narrow, 50)).some(line => line.includes('━') && line.includes('.ts'))).toBe(false)
  await narrow.unmount()
})

test("Files' header drops the branch, never its figures; a long branch is cut and keeps its arrows", async ($, on) => {
  mock.clock(on)
  const name = 'feature/a-branch-name-of-forty-six-characters-'
  expect(name.length).toBe(46)
  seed(on as never, { ...storedActivity([]), files: [{ ...repository(SAMPLE_FILES), branch: { name, ahead: 3, behind: 1 } }] })
  const wide = await $.ui.mount(pane(WIDTH, 40))
  // 24 cells: the name to 18 with its ellipsis, then its arrows
  expect(await lineWith(wide, /Files/)).toMatch(/ feature\/a-branch-… ↑3 ↓1 · 4 files · \+283 −54 ──$/)
  await wide.unmount()
  const narrow = await $.ui.mount(pane(36, 40))
  const head = await lineWith(narrow, /Files/, 36)
  expect(head).toMatch(/─ 4 files · \+283 −54 ─+$/)
  expect(head).not.toMatch(/feature|↑/)
  await narrow.unmount()
})

test('a file without figures draws no bar, every one of them', async ($, on) => {
  mock.clock(on)
  seed(on as never, { ...storedActivity([]), files: [repository([fileRow('a.txt', 'A', 0, 0, 20), fileRow('b.txt', 'A', 0, 0, 10)])] })
  const ui = await $.ui.mount(pane(WIDTH, 40))
  expect((await linesOf(ui)).filter(line => /^ +A [ab]\.txt +$/.test(line)).length).toBe(2)
  await ui.unmount()
})

test('beside a file without figures, only the one with figures has a bar', async ($, on) => {
  mock.clock(on)
  seed(on as never, { ...storedActivity([]), files: [repository([fileRow('a.txt', 'A', 0, 0, 20), fileRow('c.ts', 'M', 5, 0, 10)])] })
  const both = await $.ui.mount(pane(WIDTH, 40))
  expect(await lineWith(both, /a\.txt/)).toMatch(/^ +A a\.txt +$/)
  expect(await lineWith(both, /c\.ts/)).toMatch(/^ +M c\.ts +\+5 {2}━{12} {2}$/)
  await both.unmount()
})

test("with more than one repository each name row has its branch at its right, and the header none", async ($, on) => {
  mock.clock(on)
  const other = { ...repository([fileRow('core.py', 'M', 12, 3, 50)], { root: '/work/silica-wt/core-index-image', isStart: false }), branch: { name: 'image', ahead: 1, behind: 0 } }
  const start = { ...repository([fileRow('README.md', 'M', 2, 2, 30)]), branch: { name: 'main' } }
  seed(on as never, { ...storedActivity([]), files: [start, other] })
  const ui = await $.ui.mount(pane(WIDTH, 40))
  expect(await lineWith(ui, /core-index-image/)).toMatch(/^ +core-index-image +image ↑1 {2}$/)
  expect(await lineWith(ui, /^ +loopscope /)).toMatch(/^ +loopscope +main {2}$/)
  expect(await lineWith(ui, /Files/)).toMatch(/─ 2 files · \+14 −5 ──$/)
  await ui.unmount()
})

test('a read of git keeps the branch it says; a read git refuses keeps the last one', { timeoutMs: 20_000 }, async ($, on) => {
  mock.clock(on, { now: NOW_PEERS })
  const session = filesSession($, on)
  let status: string | { exitCode: number; stderr: string } = '# branch.oid 08cb38add46d7740dda31efee2cf5b67c2978e57\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +1 -0\0'
  fakeGit(on as never, { [START]: { status: () => status } })
  await session.start()
  expect(session.stateOf().files[0]?.branch).toEqual({ name: 'main', ahead: 1, behind: 0 })
  status = { exitCode: 128, stderr: 'fatal: index file corrupt' }
  await endBatch($, 'make')
  expect(session.stateOf().files[0]).toMatchObject({ unknown: 'fatal: index file corrupt', branch: { name: 'main', ahead: 1, behind: 0 } })
})

// ── Now: strips, speed, effort ──────────────────────────────────────────────

// A finished main-thread request writing `output` tokens in ten seconds.
const timedStep = (reqNo: number, output: number) => ({
  key: `s${reqNo}`, index: reqNo - 1, model: 'claude-opus-5-5', effort: 'xhigh', startedAt: reqNo * 20_000, turn: 1, reqNo,
  durationMs: 10_000, input: 0, output, cacheRead: 0, cacheWrite: 0, stop: 'end_turn', serverTools: [],
})
const endedCall = (i: number, tool: string, summary: string, status: string) => ({ id: `t${i}`, tool, summary, callHash: `h${i}`, turn: 1, startedAt: i, status, durationMs: 10 })

test("Now shows each station's last five calls and the model's speed and effort", async ($, on) => {
  mock.clock(on)
  const shell = ['ok', 'ok', 'err', 'deny', 'deny', 'err', 'err'].map((status, i) => endedCall(i, 'Bash', 'npm test', status))
  seed(on as never, {
    ...storedActivity([...shell, endedCall(9, 'Read', 'a.ts', 'ok')]), stations: { shell: { calls: 7, failed: 0, ranMs: 0 }, files: { calls: 1, failed: 0, ranMs: 0 } },
    steps: [40, 60, 20, 80].map((rate, i) => timedStep(i + 1, rate * 10)), reqCounts: { main: 4 },
  })
  const ui = await $.ui.mount(pane(WIDTH, 40))
  expect(await lineWith(ui, /^ {2}· model/)).toMatch(/^ {2}· model {3}opus-5-5 xhigh {2}800 out + ▄▆▂█ {3}4 {4}10s {2}$/)
  expect(await lineWith(ui, /^ ✗ shell/)).toMatch(/^ ✗ shell {3}Bash npm test +✗⊘⊘✗✗ {3}7 {3}0\.0s {2}$/)
  expect(await lineWith(ui, /^ · files/)).toMatch(/^ · files {3}Read a\.ts + {4}▪ {3}1 {3}0\.0s {2}$/)
  await ui.unmount()
  const narrow = await $.ui.mount(pane(49, 40))
  expect(await lineWith(narrow, /^ {2}· model/, 49)).toMatch(/^ {2}· model {3}opus-5-5 {2}800 out +10s {2}$/)
  expect(await lineWith(narrow, /^ ✗ shell/, 49)).toMatch(/^ ✗ shell {3}Bash npm test +0\.0s {2}$/)
  await narrow.unmount()
})

test("the model's phase stays whole: its effort goes first, then its name", async ($, on) => {
  mock.clock(on, { now: 100_000 })
  seed(on as never, {
    ...storedActivity([]), reqCounts: { main: 1 },
    live: [{ key: 'k1', index: 0, model: 'claude-opus-5-5', effort: 'xhigh', startedAt: 98_000, turn: 1, reqNo: 1, phase: 'thinking', thinkingChars: 12_000, textChars: 0, inputChars: 0, phaseSince: 98_000, thinkMs: 0, writeMs: 0 }],
  })
  for (const [columns, text] of [[60, 'opus-5-5 xhigh  thinking 12k'], [55, 'opus-5-5  thinking 12k'], [50, 'thinking 12k']] as const) {
    const ui = await $.ui.mount(pane(columns, 40))
    // the row opens with exactly this text, then the gap before its count
    expect(await lineWith(ui, /^ {2}● model/, columns)).toMatch(new RegExp(`^ {2}● model {3}${text} {2,}1 {3}2\\.0s {2}$`))
    await ui.unmount()
  }
})

// ── Context: where compaction comes ─────────────────────────────────────────

const curveRows = async ($: Body[0]) => {
  const ui = await $.ui.mount(pane(WIDTH, 40))
  const rows = (await linesOf(ui)).filter(line => line.includes('┤'))
  await ui.unmount()
  return rows
}

test('the curve marks the row compaction comes in, with few requests too', async ($, on) => {
  mock.clock(on)
  seed(on as never, contextOf([60_000, 90_000, 120_000], { compactAt: 334_000 }))
  const rows = await curveRows($)
  // labels pad to the widest, the mark's included; the mark's row runs to its end, before the curve's ▸
  expect(rows[0]).toMatch(/^ ⇣334k ┤╌{47} ▸ {2}$/)
  expect(rows.slice(1).map(row => row.slice(0, 8))).toEqual(['  300k ┤', '  200k ┤', '  100k ┤'])
})

test('a compaction at 300k of 400k marks the second row', async ($, on) => {
  mock.clock(on)
  seed(on as never, contextOf([60_000, 90_000, 120_000], { compactAt: 300_000 }))
  expect((await curveRows($)).map(row => row.slice(0, 8))).toEqual(['  400k ┤', ' ⇣300k ┤', '  200k ┤', '  100k ┤'])
})

test("the mark's row keeps its blocks, the line only in its empty cells", async ($, on) => {
  mock.clock(on)
  seed(on as never, contextOf([60_000, 90_000, 120_000], { compactAt: 100_000 }))
  expect((await curveRows($))[3]).toMatch(/^ ⇣100k ┤[▁▂▃▄▅▆▇█]{3}╌{44} {4}$/)
})

// ── widths ──────────────────────────────────────────────────────────────────

test('a branch of wide characters is cut by cells, its arrows kept', async ($, on) => {
  mock.clock(on)
  seed(on as never, { ...storedActivity([]), files: [{ ...repository([fileRow('a.ts', 'M', 1, 0, 10)]), branch: { name: 'ブランチ名前がとても長いです', ahead: 1 } }] })
  const ui = await $.ui.mount(pane(WIDTH, 40))
  const head = (await lineWith(ui, /Files/))!
  expect(head).toMatch(/ ブランチ名前がとても… ↑1 · 1 file · \+1 ──$/)
  expect(cells(head)).toBe(WIDTH)
  await ui.unmount()
})

test('every new row is as wide as the pane at 36, 50, 56 and 60 columns', async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, {
    ...contextOf(Array.from({ length: 30 }, (_, i) => 60_000 + i * 8_000), { compactAt: 334_000 }),
    billing: 'plan',
    rateLimits: [{ kind: 'five_hour', percentUsed: 78, resetsAt: NOW_LIMITS + 113 * MINUTE }, { kind: 'seven_day', percentUsed: 34, resetsAt: NOW_LIMITS + 50 * HOUR }],
    tools: ['ok', 'err', 'deny'].map((status, i) => endedCall(i, 'Bash', 'npm test', status)), stations: { shell: { calls: 3, failed: 0, ranMs: 0 } },
    steps: [40, 60, 20, 80].map((rate, i) => timedStep(i + 1, rate * 10)), reqCounts: { main: 4 },
    turn: 1, turns: [timedTurn(1, { wait: 74, think: 772, write: 212, tools: 701, you: 288, hooks: 120 }, { requests: 4, tokensIn: 10_000, cacheReadTokens: 9_100 })],
    files: [{ ...repository([fileRow('hooks/register.tsx', 'M', 128, 14, 40), fileRow('hooks/limits.ts', 'A', 96, 0, 30), fileRow('docs/reference.md', 'M', 17, 31, 10)]), branch: { name: 'main', ahead: 1, behind: 0 } }],
  })
  for (const columns of [36, 50, 56, 60]) {
    const ui = await $.ui.mount(pane(columns, 60))
    await ui.press({ key: 'turn:1' })
    const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
    expect([columns, texts.filter(text => cells(text) > columns)]).toEqual([columns, []])
    const lines = await linesOf(ui, columns)
    const holds = (pattern: RegExp) => lines.some(line => pattern.test(line))
    expect([columns, holds(/^ {2}5h .*┃/), holds(/^ {4}━+ {2}$/), holds(/^ {4}wait /), holds(/register\.tsx +\+128 −14 {2}━/), holds(/✗⊘/), holds(/⇣334k ┤/)])
      .toEqual([columns, true, true, true, columns >= 56, columns >= 50, true])
    // the open turn outlives the pane: closed again for the next width
    await ui.press({ key: 'turn:1' })
    await ui.unmount()
    // too short for frames: title rules, and still no row past the pane
    const short = await $.ui.mount(pane(columns, 14))
    expect([columns, (await short.findAll({ type: 'Text' })).map(found => found.text ?? '').filter(text => cells(text) > columns)]).toEqual([columns, []])
    expect((await linesOf(short, columns)).length).toBeLessThanOrEqual(14)
    await short.unmount()
  }
})

test('a part of a turn that would read 0.0s is neither in its bar nor named', async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  // seen live: auto mode answered in a few milliseconds, a request thought for as few
  seed(on as never, storedActivity([], [timedTurn(1, { think: 0.01, write: 2, tools: 1, you: 0.02 })]))
  const ui = await openTurn($, WIDTH)
  expect((await linesOf(ui)).filter(line => /^ {4}\S/.test(line) && !/━/.test(line))).toEqual([expect.stringMatching(/^ {4}write 2\.0s {2}tools 1\.0s +$/)])
  // two parts in the bar: write's cells, then tools'
  expect(await lineWith(ui, /^ {4}━/)).toMatch(/^ {4}━{54} {2}$/)
  await ui.unmount()
})

test('a reached window says so whole at every width, its short word fitting beside its reset', async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, { ...storedActivity([]), billing: 'plan', rateLimits: [{ kind: 'five_hour', percentUsed: 100, resetsAt: NOW_LIMITS + 150 * MINUTE }] })
  for (const columns of [36, 50, 56, 60]) {
    const ui = await $.ui.mount(pane(columns, 40))
    const row = await lineWith(ui, /^ {2}5h /, columns)
    expect([columns, row]).toEqual([columns, columns < 56 ? expect.stringMatching(/^ {2}5h ━{10} 100% {2}full +2h30m {2}$/) : expect.stringMatching(/ 100% {2}reached +resets 2h30m {2}$/)])
    expect(cells(row!)).toBe(columns)
    await ui.unmount()
  }
})

test('with more than one repository a name row has its branch only where the name stays whole', async ($, on) => {
  mock.clock(on)
  const other = { ...repository([fileRow('core.py', 'M', 1, 0, 50)], { root: '/work/silica-wt/core-index-image', isStart: false }), branch: { name: 'feature/very-long-branch-name-here', ahead: 12, behind: 3 } }
  const start = { ...repository([fileRow('README.md', 'M', 1, 0, 30)]), branch: { name: 'main' } }
  seed(on as never, { ...storedActivity([]), files: [start, other] })
  const ui = await $.ui.mount(pane(36, 40))
  expect(await lineWith(ui, /core-index-image/, 36)).toMatch(/^ {2}core-index-image +$/)
  expect(await lineWith(ui, /^ {2}loopscope /, 36)).toMatch(/^ {2}loopscope +main {2}$/)
  await ui.unmount()
})

// ── spec 1 review fixes ─────────────────────────────────────────────────────

test('a window about to fill says under a minute with no tilde', async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  // 4 h gone at 99.9%: full in about 14 s, and not full yet: 99%
  seed(on as never, { ...storedActivity([]), billing: 'plan', rateLimits: [{ kind: 'five_hour', percentUsed: 99.9, resetsAt: NOW_LIMITS + HOUR }] })
  const wide = await $.ui.mount(pane(WIDTH, 40))
  expect(await lineWith(wide, /^ {2}5h /)).toMatch(/ 99% {2}full in <1m +resets 1h0m {2}$/)
  await wide.unmount()
  const narrow = await $.ui.mount(pane(36, 40))
  expect(await lineWith(narrow, /^ {2}5h /, 36)).toMatch(/ 99% {2}<1m +1h0m {2}$/)
  await narrow.unmount()
})

test('with the pane closed the minute redraw rests after one more tick', { timeoutMs: 30_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_LIMITS })
  let tickWrites = 0
  ;(on as unknown as StateOn)('state.set', (_, e, next) => {
    if (e.key === 'tick') tickWrites += 1
    return next(e)
  })
  on('command.register', () => ({ value: { command: 'loopscope' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.measure', () => ({ changed: ['rateLimits'] }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.measure({
    changed: ['rateLimits'], context: { window: 200_000 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 34, resetsAt: new Date(NOW_LIMITS + 2 * HOUR).toISOString() }],
  } as never)
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /^ {2}5h /)).toMatch(/resets 2h0m {2}$/)
  await clock.advance(60_000)
  expect(await lineWith(ui, /^ {2}5h /)).toMatch(/resets 1h59m {2}$/)
  await ui.unmount()
  const closedAt = tickWrites
  await clock.advance(5 * 60_000)
  expect(tickWrites - closedAt).toBeLessThanOrEqual(1)
})

test("the branch is read from git's header lines alone, never from a file's name", () => {
  const rename = '2 R. N... 100644 100644 100644 aaaaaaa aaaaaaa R100 new.ts\0# branch.head x\0'
  expect(branchOf(`# branch.oid 08cb38add46d7740dda31efee2cf5b67c2978e57\0# branch.head main\0${rename}`)).toEqual({ name: 'main' })
})

// ── failures by kind ────────────────────────────────────────────────────────

// Errors as the engine handed them to PostToolUseFailure and PostToolBatch, captured live on 2026-12-16; only the
// home paths are made neutral.
const REAL_ERRORS = {
  unittest: 'Exit code 1\n.F\n======================================================================\nFAIL: test_sub (test_calc.CalcTest.test_sub)\n----------------------------------------------------------------------\nTraceback (most recent call last):\n  File "/home/dev/calc/test_calc.py", line 11, in test_sub\n    self.assertEqual(sub(5, 3), 3)\n    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^\nAssertionError: 2 != 3\n\n----------------------------------------------------------------------\nRan 2 tests in 0.001s\n\nFAILED (failures=1)',
  missingCommand: 'Exit code 127\n/bin/bash: line 2: nosuchcommand-xyz: command not found',
  exitOnly: 'Exit code 3',
  readMissing: 'File does not exist. Note: your current working directory is /home/dev/calc.',
  mcp: 'Record 4711 not found at /srv/data/records.db',
  editNotFound: '<tool_use_error>String to replace not found in file.\nString: return a * b</tool_use_error>',
  editSame: '<tool_use_error>No changes to make: old_string and new_string are exactly the same.</tool_use_error>',
}

test('pure: the kind of each real error', () => {
  expect(errorKindOf(REAL_ERRORS.unittest)).toBe('AssertionError: # != #')
  expect(errorKindOf(REAL_ERRORS.missingCommand)).toBe('#: line #: nosuchcommand-xyz: command not found')
  expect(errorKindOf(REAL_ERRORS.exitOnly)).toBe('Exit code 3')
  expect(errorKindOf(REAL_ERRORS.readMissing)).toBe('File does not exist. Note: your current working directory is #.')
  expect(errorKindOf(REAL_ERRORS.mcp)).toBe('Record # not found at #')
  expect(errorKindOf(REAL_ERRORS.editNotFound)).toBe('String to replace not found in file.')
  expect(errorKindOf(REAL_ERRORS.editSame)).toBe('No changes to make: old_string and new_string are exactly the same.')
})

test('pure: the line is picked by its words, not by a path or a zero', () => {
  expect(errorKindOf('see src/errors.ts\nTypeError: x is undefined')).toBe('TypeError: x is undefined')
  expect(errorKindOf('Tests: 0 failed, 4 passed\nlint: 2 errors')).toBe('lint: # errors')
  expect(errorKindOf('Tests: 10 failed, 0 passed')).toBe('Tests: # failed, # passed')
  expect(errorKindOf('Found 0 errors. Watching.\nbuild: cannot write out')).toBe('build: cannot write out')
  expect(errorKindOf('Tests run: 4, Failures: 0, Errors: 0\nBUILD FAILURE')).toBe('Tests run: #, Failures: #, Errors: #')
  expect(errorKindOf('summary errors=0\nsegfault: denied')).toBe('segfault: denied')
  expect(errorKindOf('read: Input/output error')).toBe('read: Input/output error')
})

test('pure: what is left when nothing names a failure', () => {
  expect(errorKindOf('Exit code 137')).toBe('Exit code 137')
  expect(errorKindOf('Exit code 1\n\nall good here')).toBe('all good here')
  expect(errorKindOf('')).toBe('no message')
  expect(errorKindOf('  \n\n')).toBe('no message')
})

test('pure: what is masked, and what is not', () => {
  expect(errorKindOf('GET https://x.dev/a?id=9 failed: 404')).toBe('GET # failed: #')
  expect(errorKindOf('Traceback error: File "/srv/x.py", line 5')).toBe('Traceback error: File "#", line #')
  expect(errorKindOf('error at (src/a.ts:12:5)')).toBe('error at (#)')
  expect(errorKindOf("error: cannot open '/x/y'")).toBe("error: cannot open '#'")
  expect(errorKindOf('error in ~/notes.md and ./b and ../c/d')).toBe('error in # and # and #')
  expect(errorKindOf('error: missing.py and src/lib')).toBe('error: missing.py and src/lib')
  expect(errorKindOf('session 3f2b8c1e-7d4a-4b9e-9c1a-2e5f6a7b8c9d failed')).toBe('session # failed')
  expect(errorKindOf('commit deadbeef1 failed')).toBe('commit # failed')
  expect(errorKindOf('error TS2345: E404 after 12.3s')).toBe('error TS2345: E404 after #s')
  expect(errorKindOf('\u001b[31merror\u001b[0m: bad \u0007 bell')).toBe('error: bad ? bell')
  expect(errorKindOf(`error ${'x'.repeat(200)}`)).toHaveLength(120)
})


type BatchCall = { tool_name: string; tool_input: unknown; tool_use_id: string; tool_response?: unknown }
type ToolEvents = {
  tool: { check: (e: never) => Promise<unknown> }
  classic: { PostToolUse: (e: never) => Promise<unknown>; PostToolUseFailure: (e: never) => Promise<unknown>; PostToolBatch: (e: never) => Promise<unknown> }
}
const batch = ($: ToolEvents, calls: BatchCall[]) => $.classic.PostToolBatch({ tool_calls: calls } as never)
type Check = (_: unknown, e: { tool_use_id?: string }) => unknown
const quietTools = (on: (event: never, hook: unknown) => void, check: Check = () => ({ decision: 'allow' })) => {
  for (const event of ['classic.PostToolUse', 'classic.PostToolUseFailure', 'classic.PostToolBatch'] as const) on(event as never, () => ({}))
  on('tool.check' as never, check)
}
const EDIT_INPUT = { file_path: '/home/dev/calc/calc.py', old_string: 'return x', new_string: 'return y' }

test('a failed call keeps the kind of its error, and its error as before', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  quietTools(on as never)
  const events = $ as unknown as ToolEvents
  await events.tool.check({ tool: 'Bash', input: { command: 'python3 -m unittest' }, tool_use_id: 'tu-test' } as never)
  await events.classic.PostToolUseFailure({ tool_name: 'Bash', tool_input: { command: 'python3 -m unittest' }, tool_use_id: 'tu-test', duration_ms: 250, error: REAL_ERRORS.unittest } as never)
  const row = stateOf().tools.find(t => t.id === 'tu-test')!
  expect(row.status).toBe('err')
  expect(row.errorKind).toBe('AssertionError: # != #')
  expect(row.error).toMatch(/^Exit code 1 \.F =+ FAIL: test_sub/)
})

test('an input error heard in the batch ends its call as failed, with no run time', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  quietTools(on as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  const events = $ as unknown as ToolEvents
  await $.turn.start({ text: 'go', turnId: 't1' })
  const read = { tool_name: 'Read', tool_input: { file_path: '/home/dev/calc/test_calc.py' }, tool_use_id: 'tu-read' }
  await events.tool.check({ tool: 'Read', input: read.tool_input, tool_use_id: 'tu-read' } as never)
  await clock.advance(1500)
  await events.classic.PostToolUse({ ...read, duration_ms: 1500, tool_response: 'import unittest' } as never)
  // the Edit never reached its check: the batch alone tells of it
  await batch(events, [
    { ...read, tool_response: '1\timport unittest' },
    { tool_name: 'Edit', tool_input: EDIT_INPUT, tool_use_id: 'tu-edit', tool_response: REAL_ERRORS.editNotFound },
  ])
  const a = stateOf()
  expect(a.tools.find(t => t.id === 'tu-read')!.status).toBe('ok')
  const edit = a.tools.find(t => t.id === 'tu-edit')!
  expect(edit).toMatchObject({ status: 'err', errorKind: 'String to replace not found in file.', error: 'String to replace not found in file.', turn: 1 })
  expect(edit.ranAt).toBeUndefined()
  expect(a.outcomes).toEqual({ ok: 1, err: 1, deny: 0 })
  expect(a.stations.files).toEqual({ calls: 2, failed: 1, ranMs: 1500 })
  expect(a.turns.find(t => t.turn === 1)!.toolsMs).toBe(1500)
})

test('an input error on a call already checked ends it failed, its run time dropped', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  quietTools(on as never)
  const events = $ as unknown as ToolEvents
  await events.tool.check({ tool: 'Edit', input: EDIT_INPUT, tool_use_id: 'tu-edit' } as never)
  await clock.advance(400)
  await batch(events, [{ tool_name: 'Edit', tool_input: EDIT_INPUT, tool_use_id: 'tu-edit', tool_response: REAL_ERRORS.editSame }])
  const a = stateOf()
  expect(a.tools).toHaveLength(1)
  expect(a.tools[0]).toMatchObject({ status: 'err', errorKind: 'No changes to make: old_string and new_string are exactly the same.' })
  expect(a.tools[0]!.ranAt).toBeUndefined()
  expect(a.stations.files).toEqual({ calls: 1, failed: 1, ranMs: 0 })
})

test('the batch ends no call twice, and reads the tag only at the start', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  quietTools(on as never, (_, e) => (e.tool_use_id === 'tu-denied' ? { decision: 'deny', reason: 'no' } : { decision: 'allow' }))
  const events = $ as unknown as ToolEvents
  const bash = { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'tu-ok' }
  await events.tool.check({ tool: 'Bash', input: bash.tool_input, tool_use_id: 'tu-ok' } as never)
  await events.classic.PostToolUse({ ...bash, tool_response: '' } as never)
  await events.tool.check({ tool: 'Bash', input: { command: 'rm x' }, tool_use_id: 'tu-denied' } as never)
  await events.tool.check({ tool: 'Read', input: { file_path: '/home/dev/a.md' }, tool_use_id: 'tu-file' } as never)
  const before = stateOf()
  await batch(events, [
    { ...bash, tool_response: '<tool_use_error>late</tool_use_error>' },
    { tool_name: 'Bash', tool_input: { command: 'rm x' }, tool_use_id: 'tu-denied', tool_response: '<tool_use_error>no</tool_use_error>' },
    { tool_name: 'Read', tool_input: { file_path: '/home/dev/a.md' }, tool_use_id: 'tu-file', tool_response: 'notes\n<tool_use_error>quoted</tool_use_error>' },
  ])
  const a = stateOf()
  expect(a.tools.map(t => t.status)).toEqual(['ok', 'deny', 'run'])
  expect(a.outcomes).toEqual(before.outcomes)
  expect(a.stations).toEqual(before.stations)
})

test('a station counts its calls, its failures and its run, the main thread alone', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  quietTools(on as never)
  const events = $ as unknown as ToolEvents
  const run = async (id: string, ms: number, waitedMs: number, ending: 'ok' | 'err', agentId?: string) => {
    const call = { tool_name: 'Bash', tool_input: { command: id }, tool_use_id: id, agent_id: agentId }
    await events.tool.check({ tool: 'Bash', input: call.tool_input, tool_use_id: id, agentId } as never)
    await clock.advance(waitedMs + ms)
    if (ending === 'ok') await events.classic.PostToolUse({ ...call, duration_ms: ms, tool_response: '' } as never)
    else await events.classic.PostToolUseFailure({ ...call, duration_ms: ms, error: 'Exit code 1' } as never)
  }
  await run('build', 2000, 0, 'ok')
  await run('test', 1000, 0, 'err')
  // approved after 5 s, it ran 3 s
  await run('deploy', 3000, 5000, 'ok')
  await run('sub', 4000, 0, 'err', 'agent-1')
  // no check, no run time: a failure all the same
  await events.classic.PostToolUseFailure({ tool_name: 'Bash', tool_input: { command: 'lost' }, tool_use_id: 'lost', error: 'Exit code 2' } as never)
  expect(stateOf().stations.shell).toEqual({ calls: 4, failed: 2, ranMs: 6000 })
})

test('the same input error three times in a row is a stall', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  quietTools(on as never)
  const events = $ as unknown as ToolEvents
  for (const n of [1, 2, 3]) {
    await batch(events, [{ tool_name: 'Edit', tool_input: { ...EDIT_INPUT, old_string: `return x${n}` }, tool_use_id: `tu-edit-${n}`, tool_response: REAL_ERRORS.editNotFound }])
  }
  expect(findStalls(stateOf().tools)).toEqual([expect.objectContaining({ tool: 'Edit', count: 3, error: 'String to replace not found in file.' })])
})

// ── Permissions: failed calls by kind ───────────────────────────────────────

const at = (hour: number, minute: number) => new Date(2026, 11, 16, hour, minute).getTime()
const KINDS = {
  bash: 'AssertionError: # != #',
  edit: 'String to replace not found in file.',
  read: 'File does not exist. Note: your current working directory is #.',
}
const failedCall = (id: string, tool: string, summary: string, errorKind: string, endedAt: number) =>
  ({ id, tool, summary, callHash: `h-${id}`, turn: 1, startedAt: endedAt - 2000, ranAt: endedAt - 2000, durationMs: 2000, status: 'err', error: errorKind, errorKind })
// Seven failures in three kinds: five of one, the latest at 09:17.
const SEVEN_FAILURES = [
  failedCall('read-1', 'Read', 'missing.py', KINDS.read, at(9, 4)),
  ...[1, 2, 3, 4].map(n => failedCall(`bash-${n}`, 'Bash', `python3 -m unittest ${n}`, KINDS.bash, at(9, n))),
  failedCall('edit-1', 'Edit', 'calc.py', KINDS.edit, at(9, 12)),
  failedCall('bash-5', 'Bash', 'python3 -m unittest 5', KINDS.bash, at(9, 17)),
]
// A section's box as drawn: from its title to its closing line, a one-run line found twice kept once.
const boxOf = (lines: string[], title: string) => {
  const from = lines.findIndex(line => line.startsWith(`╭─ ${title}`))
  const to = lines.findIndex((line, i) => i > from && line.startsWith('╰'))
  return lines.slice(from, to + 1).filter((line, i, all) => line !== all[i - 1]).map(line => line.trimEnd())
}
const kindKey = (tool: string, kind: string) => `perm/err/${hashText(`${tool}\0${kind}`)}`

test('failed calls by kind, as the spec draws it', async ($, on) => {
  mock.clock(on, { now: at(9, 30) })
  const friction = { waitedOnPersonMs: 0, ranMs: 0, approvals: {} }
  seed(on as never, { ...storedActivity(SEVEN_FAILURES), outcomes: { ok: 0, err: 7, deny: 0 }, friction })
  const ui = await $.ui.mount(pane())
  expect(await lineWith(ui, /failed \(/)).toMatch(/^ ✗ failed \(7\) {2}3 kinds +$/)
  await ui.press({ key: 'perm/err' })
  const kinds = (await linesOf(ui)).filter(line => /^ {5}✗ /.test(line))
  expect(kinds).toEqual([
    expect.stringMatching(/^ {5}✗ Bash {2}AssertionError: # != # +×5 {2}09:17 {2}$/),
    expect.stringMatching(/^ {5}✗ Edit {2}String to replace not found in fi… ×1 {2}09:12 {2}$/),
    expect.stringMatching(/^ {5}✗ Read {2}File does not exist\. Note: your .*… ×1 {2}09:04 {2}$/),
  ])
  await ui.press({ key: kindKey('Edit', KINDS.edit) })
  console.log(`REFERENCE-FAILED\n${boxOf(await linesOf(ui), 'Permissions').join('\n')}\nREFERENCE-END`)
  await ui.press({ key: kindKey('Edit', KINDS.edit) })
  await ui.press({ key: 'perm/err' })
  await ui.unmount()
})

test('a kind opened lists its calls, the latest first, and a call opens as before', async ($, on) => {
  mock.clock(on, { now: at(9, 30) })
  seed(on as never, { ...storedActivity(SEVEN_FAILURES), outcomes: { ok: 0, err: 7, deny: 0 } })
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'perm/err' })
  const bash = kindKey('Bash', KINDS.bash)
  await ui.press({ key: bash })
  expect((await linesOf(ui)).filter(line => /^ {7}✗ Bash /.test(line)).map(line => /unittest (\d)/.exec(line)![1])).toEqual(['5', '4', '3', '2', '1'])
  // a kind of one call opens the same way
  await ui.press({ key: kindKey('Read', KINDS.read) })
  expect(await lineWith(ui, /^ {7}✗ Read missing\.py/)).toBeDefined()
  await ui.press({ key: `${kindKey('Read', KINDS.read)}/read-1` })
  expect(await lineWith(ui, /├ error/)).toMatch(/File does not exist/)
  await ui.press({ key: kindKey('Read', KINDS.read) })
  await ui.press({ key: 'perm/err' })
  await ui.unmount()
})

test('one kind has no count of kinds', async ($, on) => {
  mock.clock(on, { now: at(9, 30) })
  seed(on as never, { ...storedActivity(SEVEN_FAILURES.filter(t => t.tool === 'Bash').slice(0, 2)), outcomes: { ok: 0, err: 2, deny: 0 } })
  const ui = await $.ui.mount(pane())
  expect((await lineWith(ui, /failed \(/))!.trimEnd()).toBe(' ✗ failed (2)')
  await ui.unmount()
})

test('failed calls no longer kept are counted as calls, not kinds', async ($, on) => {
  mock.clock(on, { now: at(9, 30) })
  seed(on as never, { ...storedActivity(SEVEN_FAILURES), outcomes: { ok: 0, err: 130, deny: 0 } })
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'perm/err' })
  expect(await lineWith(ui, /not kept/)).toMatch(/^ {6}… 123 not kept +$/)
  await ui.press({ key: 'perm/err' })
  await ui.unmount()
})

test('every Permissions row is as wide as the pane at 36 and 60 columns, a long kind cut', async ($, on) => {
  mock.clock(on, { now: at(9, 30) })
  const long = failedCall('long-1', 'mcp__records__lookup', 'id 4711', `Record # not found ${'x'.repeat(100)}`, at(9, 20))
  seed(on as never, { ...storedActivity([...SEVEN_FAILURES, long]), outcomes: { ok: 0, err: 8, deny: 0 } })
  for (const columns of [36, 60]) {
    const ui = await $.ui.mount(pane(columns, 60))
    await ui.press({ key: 'perm/err' })
    await ui.press({ key: kindKey('mcp__records__lookup', long.errorKind) })
    const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
    expect([columns, texts.filter(text => cells(text) > columns)]).toEqual([columns, []])
    const lines = await linesOf(ui, columns)
    // narrow, the tool's long name leaves the kind no room: the calls under it say it
    const kindRow = columns === 36 ? /^ {5}✗ records__lookup… ×1 {2}09:20 {2}$/ : /^ {5}✗ records__lookup {2}Record # not found x+… ×1 {2}09:20 {2}$/
    expect([columns, lines.filter(line => /records__lookup/.test(line))])
      .toEqual([columns, [expect.stringMatching(kindRow), expect.stringMatching(/^ {7}✗ records__lookup id.* auto {2}$/)]])
    await ui.press({ key: kindKey('mcp__records__lookup', long.errorKind) })
    await ui.press({ key: 'perm/err' })
    await ui.unmount()
  }
})

test('a call pressed under a kind stays, and the pane never draws past its height', async ($, on) => {
  mock.clock(on, { now: at(9, 30) })
  seed(on as never, { ...storedActivity(SEVEN_FAILURES), outcomes: { ok: 0, err: 7, deny: 0 } })
  const ui = await $.ui.mount(pane(WIDTH, 14))
  await ui.press({ key: 'perm/err' })
  await ui.press({ key: kindKey('Edit', KINDS.edit) })
  await ui.press({ key: `${kindKey('Edit', KINDS.edit)}/edit-1` })
  const lines = await linesOf(ui)
  expect(lines.length).toBeLessThanOrEqual(14)
  expect(lines.some(line => /✗ Edit calc\.py/.test(line))).toBe(true)
  await ui.press({ key: kindKey('Edit', KINDS.edit) })
  await ui.press({ key: 'perm/err' })
  await ui.unmount()
})


// ── Now: a station opened ───────────────────────────────────────────────────

const shellCall = (id: string, summary: string, status: string, startedAt: number, runMs: number, waitedMs = 0) =>
  ({ id, tool: 'Bash', summary, callHash: `h-${id}`, turn: 1, startedAt, ranAt: startedAt + waitedMs, durationMs: waitedMs + runMs, status })
// Seven ended runs, the median 3.1s; and `npm run build` at work for 12 s.
const SHELL_RUNS = [
  shellCall('build', 'npm run build', 'ok', at(9, 12), 108_000),
  shellCall('test', 'npm test', 'err', at(9, 17), 52_000),
  shellCall('auth', 'npm test -- auth', 'ok', at(9, 20), 41_000),
  shellCall('ls-1', 'ls', 'ok', at(9, 21), 3100),
  shellCall('ls-2', 'ls', 'ok', at(9, 22), 3100),
  shellCall('ls-3', 'ls', 'ok', at(9, 23), 2000),
  shellCall('ls-4', 'ls', 'ok', at(9, 24), 1000),
]
const SHELL_AT_WORK = { id: 'dev', tool: 'Bash', summary: 'npm run build', callHash: 'h-dev', turn: 1, startedAt: at(9, 30) - 12_000, status: 'run' }
const SHELL_TOTALS = { shell: { calls: 23, failed: 4, ranMs: 372_000 } }

test('a station opened, as the spec draws it', async ($, on) => {
  mock.clock(on, { now: at(9, 30) })
  seed(on as never, { ...storedActivity([...SHELL_RUNS, SHELL_AT_WORK]), stations: SHELL_TOTALS })
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'station/shell' })
  const lines = await linesOf(ui)
  const at_ = lines.findIndex(line => /^ ● shell {3}Bash npm run build .* 23 +12s {2}$/.test(line))
  expect(at_).toBeGreaterThanOrEqual(0)
  expect(lines.slice(at_ + 1, at_ + 6)).toEqual([
    expect.stringMatching(/^ {6}4 failed · 6m12s in all · typical 3\.1s +$/),
    expect.stringMatching(/^ {6}slowest +$/),
    expect.stringMatching(/^ {6}1m48s {2}✓ Bash npm run build +09:12 {2}$/),
    expect.stringMatching(/^ {8}52s {2}✗ Bash npm test +09:17 {2}$/),
    expect.stringMatching(/^ {8}41s {2}✓ Bash npm test -- auth +09:20 {2}$/),
  ])
  console.log(`REFERENCE-STATION\n${boxOf(lines, 'Now').join('\n')}\nREFERENCE-END`)
  await ui.press({ key: 'station/shell' })
  await ui.unmount()
})

test('a press on each kind of station; you, model and hooks are not buttons', async ($, on) => {
  mock.clock(on, { now: at(9, 30) })
  const tools = ['Bash', 'mcp__claude-in-chrome__navigate', 'WebFetch', 'mcp__docs__query', 'Agent', 'Skill', 'TodoWrite']
    .map((tool, i) => ({ ...shellCall(`c${i}`, 'x', 'ok', at(9, i), 1000), tool }))
  const stations = Object.fromEntries(tools.map(t => [stationOf(t.tool), { calls: 1, failed: 0, ranMs: 1000 }]))
  seed(on as never, { ...storedActivity([...tools, { ...SHELL_AT_WORK, id: 'first', tool: 'Grep', summary: 'TODO' }]), stations, steps: [timedStep(1, 400)], reqCounts: { main: 1 } })
  const ui = await $.ui.mount(pane())
  for (const station of ['browser', 'web', 'mcp', 'agents', 'skills', 'other', 'shell']) {
    await ui.press({ key: `station/${station}` })
    const lines = await linesOf(ui)
    const row = lines.findIndex(line => new RegExp(`^ · ${station} `).test(line))
    // one ended call: its run in all, nothing typical, no slowest
    expect([station, lines[row + 1]]).toEqual([station, expect.stringMatching(/^ {6}1\.0s in all +$/)])
    expect([station, lines.some(line => /slowest/.test(line))]).toEqual([station, false])
    await ui.press({ key: `station/${station}` })
  }
  // files is at work with its first call: nothing has ended there yet
  await ui.press({ key: 'station/files' })
  expect(await lineWith(ui, /no call ended yet/)).toMatch(/^ {6}no call ended yet +$/)
  await ui.press({ key: 'station/files' })
  expect(await lineWith(ui, /· model/)).toMatch(/^ {2}· model /)
  await ui.unmount()
})

test('a slowest call opens as a call does', async ($, on) => {
  mock.clock(on, { now: at(9, 30) })
  seed(on as never, { ...storedActivity([...SHELL_RUNS, SHELL_AT_WORK]), stations: SHELL_TOTALS })
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'station/shell' })
  await ui.press({ key: 'station/shell/test' })
  expect(await lineWith(ui, /├ input/)).toMatch(/├ input {4}Bash npm test/)
  expect(await lineWith(ui, /├ ran/)).toMatch(/├ ran +52s/)
  await ui.press({ key: 'station/shell' })
  await ui.unmount()
})

test('a wait for approval is left out of a run', async ($, on) => {
  const clock = mock.clock(on, { now: at(9, 0) })
  quietTools(on as never, () => ({ decision: 'ask', reason: 'Bash needs approval' }))
  const events = $ as unknown as ToolEvents
  const run = async (id: string, waitedMs: number, ms: number) => {
    const call = { tool_name: 'Bash', tool_input: { command: id }, tool_use_id: id }
    await events.tool.check({ tool: 'Bash', input: call.tool_input, tool_use_id: id, approver: 'person' } as never)
    await clock.advance(waitedMs + ms)
    await events.classic.PostToolUse({ ...call, duration_ms: ms, tool_response: '' } as never)
  }
  await run('deploy', 5000, 1000)
  await run('build', 0, 2000)
  const ui = await $.ui.mount(pane())
  await ui.press({ key: 'station/shell' })
  expect(await lineWith(ui, /in all/)).toMatch(/^ {6}3\.0s in all +$/)
  expect((await linesOf(ui)).filter(line => /^ {6}\s*\d\.\ds {2}✓/.test(line)).map(line => line.trim().split(' ')[0])).toEqual(['2.0s', '1.0s'])
  await ui.press({ key: 'station/shell' })
  await ui.unmount()
})

test('an open station whose call ends in a tight pane stays, and the layout does not move', async ($, on) => {
  const clock = mock.clock(on, { now: at(9, 0) })
  quietTools(on as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  const events = $ as unknown as ToolEvents
  await $.turn.start({ text: 'go', turnId: 't1' })
  for (const id of ['a', 'b']) {
    await events.tool.check({ tool: 'Bash', input: { command: id }, tool_use_id: id } as never)
    await clock.advance(1000)
    await events.classic.PostToolUse({ tool_name: 'Bash', tool_input: { command: id }, tool_use_id: id, duration_ms: 1000, tool_response: '' } as never)
  }
  await events.tool.check({ tool: 'Bash', input: { command: 'npm run dev' }, tool_use_id: 'tu-dev' } as never)
  const ui = await $.ui.mount(pane(WIDTH, 24))
  await ui.press({ key: 'station/shell' })
  const frames = async () => (await linesOf(ui)).filter(line => /^╭─/.test(line)).map(line => line.split(' ')[1])
  const before = await frames()
  expect(await lineWith(ui, /in all/)).toBeDefined()
  await clock.advance(3000)
  await events.classic.PostToolUse({ tool_name: 'Bash', tool_input: { command: 'npm run dev' }, tool_use_id: 'tu-dev', duration_ms: 3000, tool_response: '' } as never)
  const lines = await linesOf(ui)
  expect(lines.some(line => /^ · shell {3}Bash npm run dev/.test(line))).toBe(true)
  expect(await lineWith(ui, /in all/)).toMatch(/5\.0s in all/)
  expect(await frames()).toEqual(before)
  expect(lines.length).toBeLessThanOrEqual(24)
  await ui.press({ key: 'station/shell' })
  await ui.unmount()
})

test('a pane too short for the open rows keeps the pressed call, and never draws past its height', async ($, on) => {
  mock.clock(on, { now: at(9, 30) })
  seed(on as never, { ...storedActivity([...SHELL_RUNS, SHELL_AT_WORK]), stations: SHELL_TOTALS })
  const ui = await $.ui.mount(pane(WIDTH, 14))
  await ui.press({ key: 'station/shell' })
  await ui.press({ key: 'station/shell/auth' })
  const lines = await linesOf(ui)
  expect(lines.length).toBeLessThanOrEqual(14)
  expect(lines.some(line => /41s {2}✓ Bash npm test -- auth/.test(line))).toBe(true)
  await ui.press({ key: 'station/shell' })
  await ui.unmount()
})

test('every Now row is as wide as the pane at 36 and 60 columns, a station open', async ($, on) => {
  mock.clock(on, { now: at(9, 30) })
  seed(on as never, { ...storedActivity([...SHELL_RUNS, SHELL_AT_WORK]), stations: SHELL_TOTALS })
  for (const columns of [36, 60]) {
    const ui = await $.ui.mount(pane(columns, 40))
    await ui.press({ key: 'station/shell' })
    const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
    expect([columns, texts.filter(text => cells(text) > columns)]).toEqual([columns, []])
    const lines = await linesOf(ui, columns)
    // packed over two lines where one does not hold it
    const summary = columns === 36 ? [/^ {6}4 failed · 6m12s in all +$/, /^ {6}typical 3\.1s +$/] : [/^ {6}4 failed · 6m12s in all · typical 3\.1s +$/]
    expect([columns, summary.map(pattern => lines.some(line => pattern.test(line)))]).toEqual([columns, summary.map(() => true)])
    expect([columns, lines.some(line => /1m48s {2}✓ Bash npm/.test(line))]).toEqual([columns, true])
    await ui.press({ key: 'station/shell' })
    await ui.unmount()
  }
})

// ── final review fixes ──────────────────────────────────────────────────────

test('pure: a very long line is read in a moment', () => {
  // contract bytecode: a 60 KB run of word characters, zeros all through it
  const line = `Error: transaction={"data":"0x${'6080604052348015600f57'.repeat(2_800)}"}`
  const startedAt = Date.now()
  expect(errorKindOf(`Exit code 1\n${line}`)).toMatch(/^Error: transaction=\{"data":"#/)
  expect(Date.now() - startedAt).toBeLessThan(200)
})

test("pure: a zero beside an exception's name is not a count", () => {
  expect(errorKindOf('Traceback (most recent call last):\nAssertionError: 0 != 3\n\nFAILED (failures=1)')).toBe('AssertionError: # != #')
  expect(errorKindOf('Traceback (most recent call last):\n  File "/srv/a.py", line 3, in f\nKeyError: 0')).toBe('KeyError: #')
  expect(errorKindOf('ValueError: 0 is not in list')).toBe('ValueError: # is not in list')
  expect(errorKindOf('Record 0 not found')).toBe('Record # not found')
})

test('a call asked about and failing before it ran is refused: no kind, no failure', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  quietTools(on as never, () => ({ decision: 'ask', reason: 'Bash needs approval' }))
  const events = $ as unknown as ToolEvents
  await events.tool.check({ tool: 'Bash', input: { command: 'rm x' }, tool_use_id: 'tu-rm', approver: 'person' } as never)
  await events.classic.PostToolUseFailure({ tool_name: 'Bash', tool_input: { command: 'rm x' }, tool_use_id: 'tu-rm', error: 'The user said no' } as never)
  const a = stateOf()
  expect(a.tools[0]).toMatchObject({ status: 'deny' })
  expect(a.tools[0]!.errorKind).toBeUndefined()
  expect(a.stations.shell).toEqual({ calls: 1, failed: 0, ranMs: 0 })
})

test('an opened station with nothing else to say says its run in all', async ($, on) => {
  mock.clock(on, { now: at(9, 30) })
  const quickRead = { ...shellCall('quick', 'a.ts', 'ok', at(9, 1), 20), tool: 'Read' }
  const refused = { ...shellCall('no', 'rm x', 'deny', at(9, 2), 0), ranAt: undefined, durationMs: 10 }
  seed(on as never, { ...storedActivity([quickRead, refused]), stations: { files: { calls: 1, failed: 0, ranMs: 20 }, shell: { calls: 1, failed: 0, ranMs: 0 } } })
  const ui = await $.ui.mount(pane())
  for (const station of ['files', 'shell']) {
    await ui.press({ key: `station/${station}` })
    const lines = await linesOf(ui)
    const row = lines.findIndex(line => new RegExp(`^ [·⊘] ${station} `).test(line))
    expect([station, lines[row + 1]]).toEqual([station, expect.stringMatching(/^ {6}0\.0s in all +$/)])
    await ui.press({ key: `station/${station}` })
  }
  await ui.unmount()
})

// ── spec 2 review fixes ─────────────────────────────────────────────────────

test('pure: every terminal control sequence comes off, not only colours', () => {
  expect(errorKindOf('\u001b[2K\u001b[1Gnpm error code ELIFECYCLE')).toBe('npm error code ELIFECYCLE')
  expect(errorKindOf('\u001b[?25lerror: build failed\u001b[?25h')).toBe('error: build failed')
})

test('pure: an ISO timestamp is masked whole, so the hour makes no new kind', () => {
  const kind = '# ERROR db timeout after #s'
  expect(errorKindOf('2026-12-16T09:17:03.123Z ERROR db timeout after 30s')).toBe(kind)
  expect(errorKindOf('2026-12-16T10:02:44Z ERROR db timeout after 30s')).toBe(kind)
  expect(errorKindOf('2026-12-16T10:02:44 ERROR db timeout after 30s')).toBe(kind)
  expect(errorKindOf('2026-12-16T10:02:44+01:00 ERROR db timeout after 30s')).toBe(kind)
})

// ── review of specs 1 and 2 ─────────────────────────────────────────────────

test('a 7d window in its last day keeps its words whole at 36 columns: both bars give up the cells', async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, { ...storedActivity([], [turnSeed(1)]), billing: 'plan', rateLimits: [
    { kind: 'five_hour', percentUsed: 70, resetsAt: NOW_LIMITS + 2 * HOUR },
    { kind: 'seven_day', percentUsed: 90, resetsAt: NOW_LIMITS + 21 * HOUR + 36 * MINUTE },
  ] })
  const ui = await $.ui.mount(pane(36, 40))
  const rows = [await lineWith(ui, /^ {2}5h /, 36), await lineWith(ui, /^ {2}7d /, 36)]
  expect(rows).toEqual([
    expect.stringMatching(/^ {2}5h [━╌┃]{8} {2}70% {2}~1h17m +2h0m {2}$/),
    expect.stringMatching(/^ {2}7d [━╌┃]{8} {2}90% {2}~16h15m 21h36m {2}$/),
  ])
  await ui.unmount()
})

test('at 32 columns, framed, the widest short row fits with bars of 4; at 31 it does not', async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  // full in ~17h49m, resets in 23h50m: the longest short words a row can have
  seed(on as never, { ...storedActivity([], [turnSeed(1)]), billing: 'plan', rateLimits: [
    { kind: 'five_hour', percentUsed: 70, resetsAt: NOW_LIMITS + 2 * HOUR },
    { kind: 'seven_day', percentUsed: 89, resetsAt: NOW_LIMITS + 23 * HOUR + 50 * MINUTE },
  ] })
  const fits = await $.ui.mount(pane(32, 40))
  expect([await lineWith(fits, /^ {2}5h /, 32), await lineWith(fits, /^ {2}7d /, 32)]).toEqual([
    expect.stringMatching(/^ {2}5h [━╌┃]{4} {2}70% {2}~1h17m +2h0m {2}$/),
    expect.stringMatching(/^ {2}7d [━╌┃]{4} {2}89% {2}~17h49m 23h50m {2}$/),
  ])
  await fits.unmount()
  const cut = await $.ui.mount(pane(31, 40))
  expect(await lineWith(cut, /^ {2}7d /, 31)).toMatch(/…/)
  await cut.unmount()
})

test('a pressed slowest call stays under the press when slower calls end', async ($, on) => {
  const clock = mock.clock(on, { now: at(9, 0) })
  quietTools(on as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  const events = $ as unknown as ToolEvents
  await $.turn.start({ text: 'go', turnId: 't1' })
  const run = async (id: string, ms: number) => {
    await events.tool.check({ tool: 'Bash', input: { command: id }, tool_use_id: id } as never)
    await clock.advance(ms)
    await events.classic.PostToolUse({ tool_name: 'Bash', tool_input: { command: id }, tool_use_id: id, duration_ms: ms, tool_response: '' } as never)
  }
  await run('three', 3000); await run('two', 2000); await run('one', 1000)
  const ui = await $.ui.mount(pane(WIDTH, 40))
  await ui.press({ key: 'station/shell' })
  await ui.press({ key: 'station/shell/one' })
  expect(await lineWith(ui, /├ input/)).toMatch(/Bash one/)
  for (const id of ['d', 'e', 'f']) await run(id, 10_000)
  const lines = await linesOf(ui)
  const slowest = lines.filter(line => /^ +[\d.]+s {2}✓ Bash /.test(line)).map(line => line.trim().split(/ +/).slice(0, 3).join(' '))
  expect(slowest).toEqual(['10s ✓ Bash', '10s ✓ Bash', '1.0s ✓ Bash'])
  expect(await lineWith(ui, /├ input/)).toMatch(/Bash one/)
  await ui.press({ key: 'station/shell/one' })
  await ui.press({ key: 'station/shell' })
  await ui.unmount()
})

test('a window not yet full never reads 100%: in Limits and in Turns\' header', async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  const stored = { ...storedActivity([], [turnSeed(1)]), billing: 'plan' }
  let rateLimits: unknown[] = [{ kind: 'five_hour', percentUsed: 99.6, resetsAt: NOW_LIMITS + 2 * HOUR }]
  on('state.get', (_, e, next) => (e.key === 'activity' ? { value: { value: { shape: 'activity-17', value: { ...stored, rateLimits } }, version: 1 } } : next(e)))
  const roomy = await $.ui.mount(pane(WIDTH, 40))
  expect(await lineWith(roomy, /^ {2}5h /)).toMatch(/ 99% {2}full in <1m /)
  await roomy.unmount()
  // no reset known: not drawn in a tighter pane, so the header has the window
  rateLimits = [{ kind: 'five_hour', percentUsed: 99.6 }]
  const tight = await $.ui.mount(pane(WIDTH, 24))
  expect(await lineWith(tight, /Turns/)).toMatch(/5h 99%/)
  await tight.unmount()
})

test('a window not yet full never reads 100% in the footer', { options: { footer: true } }, async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  on('session.measure', () => ({ changed: ['rateLimits'] }))
  await $.session.measure({ changed: ['rateLimits'], context: { window: 200_000, tokens: 124_000, percent: 62 }, rateLimits: [{ kind: 'five_hour', percentUsed: 99.6, resetsAt: '2026-12-08T12:00:00Z' }] } as never)
  const footer = await $.ui.mount({
    plugin: 'loopscope', component: 'StatusLine', requestId: 'status', surface: 'terminal',
    props: { text: null, isManaged: false, isWorking: false, maxRows: 5, columns: 234 },
  } as never)
  const texts = (await footer.findAll({ type: 'Text' })).map(found => found.text ?? '')
  expect(texts.filter(text => /^5h .+ used/.test(text))).toEqual([expect.stringMatching(/ 99% used/)])
  await footer.unmount()
})

// The pane's height as drawn, from its outer Box down: a Text is a line, a Box its margin and what it stacks.
type DrawnElement = { type: string; props: Record<string, unknown>; children: (string | DrawnElement)[] }
const linesBelow = (element: string | DrawnElement): number => typeof element === 'string' ? 0
  : element.type === 'Text' ? 1
  : Number(element.props.marginTop ?? 0) + element.children.reduce((n, child) => n + linesBelow(child), 0)
const heightOf = async (ui: { findAll: (query: { type: string }) => Promise<unknown[]> }) =>
  linesBelow((await ui.findAll({ type: 'Box' }))[0] as DrawnElement)
const FAILED_KIND = 'AssertionError: # != #'
// Limits filling (or not), Context, Permissions with failures of four kinds, two shell runs, one turn, three files:
// footer off. No call at work: an open station stays listed in a tight pane as it is open.
const fullState = (percentUsed: number) => {
  const failed = (i: number) => ({ ...endedCall(10 + i, i < 3 ? 'Bash' : 'Edit', `x ${i}`, 'err'), errorKind: i < 3 ? FAILED_KIND : `kind ${i}`, error: 'x' })
  return {
    ...contextOf(Array.from({ length: 30 }, (_, i) => 60_000 + i * 8_000), { compactAt: 334_000 }),
    billing: 'plan',
    rateLimits: [{ kind: 'five_hour', percentUsed, resetsAt: NOW_LIMITS + 113 * MINUTE }, { kind: 'seven_day', percentUsed: 34, resetsAt: NOW_LIMITS + 50 * HOUR }],
    tools: [
      ...['ok', 'err', 'deny', 'ok', 'ok'].map((status, i) => endedCall(i, 'Bash', 'npm test', status)), ...[0, 1, 2, 3, 4, 5].map(failed),
      shellCall('build', 'npm run build', 'ok', NOW_LIMITS - 20 * MINUTE, 108_000), shellCall('test', 'npm test', 'ok', NOW_LIMITS - 10 * MINUTE, 52_000),
    ],
    stations: { shell: { calls: 11, failed: 4, ranMs: 169_000 }, files: { calls: 3, failed: 3, ranMs: 0 } },
    outcomes: { ok: 5, err: 7, deny: 1 },
    steps: [40, 60, 20, 80].map((rate, i) => timedStep(i + 1, rate * 10)), reqCounts: { main: 4 },
    turn: 1, turns: [timedTurn(1, { wait: 74, think: 772, write: 212, tools: 701, you: 288, hooks: 120 }, { requests: 4, tokensIn: 10_000, cacheReadTokens: 9_100 })],
    files: [{ ...repository([fileRow('hooks/register.tsx', 'M', 128, 14, 40), fileRow('hooks/limits.ts', 'A', 96, 0, 30), fileRow('docs/reference.md', 'M', 17, 31, 10)]), branch: { name: 'main', ahead: 1, behind: 0 } }],
  }
}
const KIND_KEY = kindKey('Bash', FAILED_KIND)
// Each press path, from the top; the row its last press leaves drawn; the first height checked. An open station is
// listed closed too, so its row and Now's title rule are two more than this state's sections hold at 14 and 15 rows:
// there nothing else gives way (known-issues).
const PRESS_PATHS: [string[], RegExp, number][] = [
  [[], /^ ?[▶ ] /, 14],
  [['perm/err'], /✗ failed \(7\)/, 14],
  [['perm/err', KIND_KEY], /✗ Bash {2}Assertion/, 14],
  [['perm/err', KIND_KEY, `${KIND_KEY}/t10`], /Bash x 0/, 14],
  [['station/shell'], /[·●✗⊘] shell /, 16],
  [['station/shell', 'station/shell/build'], /1m48s {2}✓ Bash npm/, 16],
  [['turn:1'], /1 {2}turn 1/, 14],
]
test('under title rules Limits goes where Turns would keep under three rows, and Turns\' header has the windows', async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, fullState(78))
  const fits = await $.ui.mount(pane(WIDTH, 18))
  expect((await linesOf(fits)).some(line => /^─ Limits /.test(line))).toBe(true)
  expect(await lineWith(fits, /^─ Turns /)).toMatch(/ 1 turn ─$/)
  await fits.unmount()
  const gone = await $.ui.mount(pane(WIDTH, 17))
  expect((await linesOf(gone)).some(line => /Limits/.test(line))).toBe(false)
  expect(await lineWith(gone, /^─ Turns /)).toMatch(/ 5h 78% · 7d 34% ─$/)
  await gone.unmount()
})

// Every press path opened in a pane tall enough for each row, then the pane drawn at every height from 14 rows: never taller than its
// height, the row pressed last still drawn.
const sweepHeights = async ($: Body[0], paths = PRESS_PATHS) => {
  const wrong: string[] = []
  for (const [presses, pressed, fromRows] of paths) {
    const tall = await $.ui.mount(pane(WIDTH, 80))
    for (const key of presses) await tall.press({ key })
    await tall.unmount()
    // Every height at 60 columns; at 36 and 56, every other height between them: each height at one narrow width too.
    for (const columns of [36, 56, 60]) {
      for (let rows = fromRows; rows <= 40; rows += 1) {
        if ((columns === 36 && rows % 2 === 1) || (columns === 56 && rows % 2 === 0)) continue
        const ui = await $.ui.mount(pane(columns, rows))
        const height = await heightOf(ui as never)
        const lines = await linesOf(ui, columns)
        if (height > rows) wrong.push(`${columns}x${rows} [${presses.join(' ')}]: ${height} lines`)
        if (!lines.some(line => pressed.test(line))) wrong.push(`${columns}x${rows} [${presses.join(' ')}]: pressed row not drawn`)
        await ui.unmount()
      }
    }
    const closing = await $.ui.mount(pane(WIDTH, 80))
    for (const key of [...presses].reverse()) await closing.press({ key })
    await closing.unmount()
  }
  return wrong
}

test('the pane is never taller than its height from 14 to 40 rows (an open station from 16), Limits filling, with every press path', { timeoutMs: 240_000 }, async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, fullState(78))
  expect(await sweepHeights($)).toEqual([])
})

test('the pane is never taller than its height from 14 to 40 rows (an open station from 16), no window filling, with every press path', { timeoutMs: 240_000 }, async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, fullState(30))
  expect(await sweepHeights($)).toEqual([])
})

// ── colours ──────────────────────────────────────────────────────────────────

type Run = { text: string; color?: string; isDim: boolean }
const textOf = (element: string | DrawnElement): string => (typeof element === 'string' ? element : (element.children ?? []).map(textOf).join(''))
// The colored runs of the first whole line matching `pattern`, the empty ones left out.
const runsOf = async (ui: { findAll: (query: { type: string }) => Promise<unknown[]> }, pattern: RegExp): Promise<Run[]> => {
  const line = ((await ui.findAll({ type: 'Text' })) as DrawnElement[]).find(found => (found.children ?? []).some(child => typeof child !== 'string') && pattern.test(textOf(found)))
  if (line === undefined) throw new Error(`no line matches ${pattern}`)
  return line.children.flatMap(child => (typeof child === 'string' ? [] : [{ text: textOf(child), color: child.props?.color as string | undefined, isDim: child.props?.dimColor === true }]))
    .filter(run => run.text !== '')
}
// A Limits row's bar: the colors of its filled runs before `┃`, and after it.
const barColors = (runs: Run[]) => {
  const mark = runs.findIndex(run => run.text === '┃')
  const filled = (list: Run[]) => list.filter(run => run.text.includes('━')).map(run => run.color ?? (run.isDim ? 'dim' : 'none'))
  return mark === -1 ? { before: filled(runs), after: [] } : { before: filled(runs.slice(0, mark)), after: filled(runs.slice(mark + 1)) }
}

test("colors: Limits' bar by state, the color past its mark only while it fills", async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  let rateLimits: unknown[] = [
    { kind: 'five_hour', percentUsed: 78, resetsAt: NOW_LIMITS + 113 * MINUTE },
    { kind: 'seven_day', percentUsed: 34, resetsAt: NOW_LIMITS + 50 * HOUR },
  ]
  const stored = { ...storedActivity([], [turnSeed(1)]), billing: 'plan' }
  on('state.get', (_, e, next) => (e.key === 'activity' ? { value: { value: { shape: 'activity-17', value: { ...stored, rateLimits } }, version: 1 } } : next(e)))
  const first = await $.ui.mount(pane(WIDTH, 40))
  expect(barColors(await runsOf(first, /^ {2}5h /))).toEqual({ before: ['warning'], after: ['warning'] })
  expect(barColors(await runsOf(first, /^ {2}7d /))).toEqual({ before: ['success'], after: [] })
  await first.unmount()
  rateLimits = [{ kind: 'five_hour', percentUsed: 100, resetsAt: NOW_LIMITS + HOUR }, { kind: 'seven_day', percentUsed: 34, resetsAt: NOW_LIMITS - MINUTE }]
  const second = await $.ui.mount(pane(WIDTH, 40))
  const reached = await runsOf(second, /^ {2}5h /)
  expect(barColors(reached)).toEqual({ before: ['error'], after: [] })
  expect(reached.find(run => run.text === 'reached')?.color).toBe('error')
  expect(barColors(await runsOf(second, /^ {2}7d /))).toEqual({ before: ['dim'], after: [] })
  await second.unmount()
  // no reset known; a week an hour old, measuring
  rateLimits = [{ kind: 'five_hour', percentUsed: 50 }, { kind: 'seven_day', percentUsed: 10, resetsAt: NOW_LIMITS + 7 * 24 * HOUR - HOUR }]
  const third = await $.ui.mount(pane(WIDTH, 40))
  expect(barColors(await runsOf(third, /^ {2}5h /))).toEqual({ before: ['success'], after: [] })
  expect(barColors(await runsOf(third, /^ {2}7d /))).toEqual({ before: ['success'], after: [] })
  await third.unmount()
})

test("colors: a turn's bar part by part", async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, { ...storedActivity([], [timedTurn(1, { wait: 74, think: 772, write: 212, tools: 701, you: 288, hooks: 120 })]) })
  const ui = await $.ui.mount(pane(WIDTH, 40))
  await ui.press({ key: 'turn:1' })
  const bar = (await runsOf(ui, /━{20}/)).filter(run => run.text.includes('━'))
  expect(bar.map(run => run.color ?? (run.isDim ? 'dim' : 'none'))).toEqual(['dim', 'claude', 'success', 'suggestion', 'warning', 'merged'])
  await ui.press({ key: 'turn:1' })
  await ui.unmount()
})

test('colors: a station\'s strip, ▪ ok, ✗ failed, ⊘ refused', async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, storedActivity(['ok', 'err', 'deny'].map((status, i) => endedCall(i, 'Bash', 'npm test', status))))
  const ui = await $.ui.mount(pane(WIDTH, 40))
  const strip = (await runsOf(ui, / shell /)).filter(run => /^[▪✗⊘]$/.test(run.text)).slice(-3)
  expect(strip.map(run => [run.text, run.color])).toEqual([['▪', 'success'], ['✗', 'error'], ['⊘', 'error']])
  await ui.unmount()
})

test("colors: Files' lines added and removed, figures and bar", async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, { ...storedActivity([]), files: [repository([fileRow('hooks/register.tsx', 'M', 128, 14, 40)])] })
  const ui = await $.ui.mount(pane(WIDTH, 40))
  const runs = (await runsOf(ui, /register\.tsx/)).filter(run => /[+−━]/.test(run.text))
  expect(runs.map(run => [run.text.trim().replace(/━+/, '━'), run.color])).toEqual([['+128', 'success'], ['−14', 'error'], ['━', 'success'], ['━', 'error']])
  await ui.unmount()
})

test("colors: the curve's mark of the compaction", async ($, on) => {
  mock.clock(on, { now: NOW_LIMITS })
  seed(on as never, { ...storedActivity([]), ...contextOf(Array.from({ length: 30 }, (_, i) => 60_000 + i * 8_000), { compactAt: 334_000 }) })
  const ui = await $.ui.mount(pane(WIDTH, 40))
  expect((await runsOf(ui, /⇣334k ┤/)).find(run => run.text.includes('⇣'))?.color).toBe('suggestion')
  await ui.unmount()
})

// ── lanes: the record, pure ─────────────────────────────────────────────────

const T: TurnBounds = { startedAt: 0 }
const ONE_LANE: TurnLanes = { stepMs: FIRST_STEP_MS, rows: [{ samples: '' }] }
const samplesOf = (lanes: TurnLanes, row = 0) => lanes.rows[row]!.samples
type Paint = [from: number, to: number, kind: LaneKind]
const painted = (lanes: TurnLanes, spans: Paint[], row = 0, turn = T) =>
  spans.reduce((l, [from, to, kind]) => paintSpan(l, row, turn, from, to, kind), lanes)

test('pure: a span paints the samples whose instant falls in it; on a blank lane, the sample it falls in', () => {
  const held: TurnLanes = { stepMs: FIRST_STEP_MS, rows: [{ samples: 'w' }] }
  expect(samplesOf(paintSpan(held, 0, T, 999, 1000, 'c'))).toBe('w')
  expect(samplesOf(paintSpan(held, 0, T, 1000, 1001, 'c'))).toBe('wc')
  expect(samplesOf(paintSpan(held, 0, T, 1001, 2000, 'c'))).toBe('w ')
  expect(samplesOf(paintSpan(held, 0, T, 1001, 2001, 'c'))).toBe('w c')
  // the owner's ruling: a lane painted shows, so a span with no instant in it keeps the sample it falls in
  expect(samplesOf(paintSpan(ONE_LANE, 0, T, 999, 1000, 'c'))).toBe('c')
  expect(samplesOf(paintSpan(ONE_LANE, 0, T, 1001, 2000, 'c'))).toBe(' c')
  expect(samplesOf(markFailure(ONE_LANE, 0, T, 999))).toBe('x')
  expect(samplesOf(markFailure(ONE_LANE, 0, T, 1000))).toBe(' x')
})

test("pure: a wait that begins in the turn's first second counts from its start, a call does not", () => {
  expect(samplesOf(paintSpan(ONE_LANE, 0, T, 270, 2500, 'w'))).toBe('www')
  expect(samplesOf(paintSpan(ONE_LANE, 0, T, 270, 2500, 'c'))).toBe(' cc')
  expect(samplesOf(paintSpan(ONE_LANE, 0, T, 1000, 2500, 'w'))).toBe(' ww')
})

test('pure: where spans overlap the stronger stays, and a failure is marked on top', () => {
  const spans: Paint[] = [[0, 5000, 'c'], [2000, 4000, 'o'], [1000, 3000, 'y']]
  expect(samplesOf(painted(ONE_LANE, spans))).toBe('cyycc')
  expect(samplesOf(painted(ONE_LANE, [...spans].reverse()))).toBe('cyycc')
  expect(samplesOf(markFailure(painted(ONE_LANE, [[0, 5000, 'c'], [2000, 8000, 'c']]), 0, T, 5000))).toBe('cccccCcc')
})

test('pure: past 120 samples the step doubles, and a failure moves to the sample kept before it', () => {
  let lanes: TurnLanes = { stepMs: FIRST_STEP_MS, rows: [{ samples: '' }, { agentId: 'a1', samples: '' }] }
  lanes = markFailure(paintSpan(lanes, 1, T, 0, 10_000, 'c'), 1, T, 7500)
  const seen: [number, string, number][] = []
  for (const end of [120_000, 121_000, 241_000, 481_000]) {
    lanes = paintSpan(lanes, 0, T, end - 1000, end, 'o')
    seen.push([lanes.stepMs, samplesOf(lanes, 1), samplesOf(lanes, 0).length])
    expect(samplesOf(lanes, 1).search(/[A-Z]/)).toBe(Math.floor(7500 / lanes.stepMs))
  }
  expect(seen).toEqual([[1000, 'cccccccCcc', 120], [2000, 'cccCc', 61], [4000, 'cCc', 61], [8000, 'Cc', 61]])
})

test('pure: a short agent in a long turn keeps one sample, whether painted before the step doubles or after', () => {
  const two = (agent: string, stepMs = FIRST_STEP_MS): TurnLanes => ({ stepMs, rows: [{ samples: '' }, { agentId: 'a1', samples: agent }] })
  // painted at 1 s, then the turn grows to 20 minutes: the step goes to 16 s and every sample of it would be dropped
  const grown = paintSpan(paintSpan(two(''), 1, T, 100_000, 109_000, 'c'), 0, T, 0, 1_200_000, 'w')
  expect(grown.stepMs).toBe(16_000)
  expect(samplesOf(grown, 1)).toBe('      c')
  expect(laneCells(samplesOf(grown, 1), grown.stepMs, 1_200_000, 30).trim()).toBe('c')
  // painted once the step is 16 s: no sample's instant falls in it
  expect(samplesOf(paintSpan(two('', 16_000), 1, T, 100_000, 109_000, 'c'), 1)).toBe('      c')
  // a lane with something else keeps the sampling: what falls between instants does not show
  expect(samplesOf(paintSpan(two('w', 16_000), 1, T, 100_000, 109_000, 'c'), 1)).toBe('w      ')
})

test('pure: painting after a halving lands where painting before it would', () => {
  const before: Paint[] = [[0, 30_500, 'w'], [30_500, 61_000, 't'], [61_000, 119_000, 'o']]
  const late = paintSpan(markFailure(painted(ONE_LANE, before), 0, T, 45_300), 0, T, 119_000, 200_000, 'c')
  const early = markFailure(painted(paintSpan(ONE_LANE, 0, T, 119_000, 200_000, 'c'), before), 0, T, 45_300)
  expect(late.stepMs).toBe(2000)
  expect(late).toEqual(early)
})

test("pure: what goes on after the turn's end is cut", () => {
  const ended: TurnBounds = { startedAt: 0, endsAt: 1500 }
  let lanes: TurnLanes = { stepMs: FIRST_STEP_MS, rows: [{ samples: 'w' }, { agentId: 'agent-bg', samples: '' }] }
  lanes = painted(lanes, [[0, 1500, 'w'], [1500, 3500, 't']], 1, ended)
  lanes = markFailure(lanes, 1, ended, 4000)
  expect(lanes).toEqual({ stepMs: 1000, rows: [{ samples: 'w' }, { agentId: 'agent-bg', samples: 'ww' }] })
})

test('pure: a cell is the sample at its start, and a failure shows once with no hole', () => {
  expect(laneCells('cccccCcccc', 1000, 10_000, 30)).toBe(`${'c'.repeat(15)}x${'c'.repeat(14)}`)
  expect(laneCells(`${' '.repeat(13)}${'c'.repeat(8)}Cc`, 4000, 252_000, 30)).toBe(`${' '.repeat(7)}cccx${' '.repeat(19)}`)
})

test('pure: a lane with something painted shows at least one cell', () => {
  expect(laneCells(`${' '.repeat(19)}c`, 4000, 252_000, 21)).toBe(`${' '.repeat(6)}c${' '.repeat(14)}`)
  expect(laneCells(`${' '.repeat(19)}c`, 4000, 252_000, 30)).toBe(`${' '.repeat(9)}c${' '.repeat(20)}`)
  expect(laneCells(`${' '.repeat(18)}cc`, 4000, 252_000, 21)).toBe(`${' '.repeat(6)}c${' '.repeat(14)}`)
  expect(laneCells('', 4000, 252_000, 21)).toBe(' '.repeat(21))
  expect(laneCells('   ', 4000, 252_000, 21)).toBe(' '.repeat(21))
})

test("pure: the scale's marks", () => {
  expect(scaleMarks(252_000, 30)).toBe('0      1m     2m     3m     4m')
  expect(scaleMarks(252_000, 21)).toBe('0         2m         ')
  expect(scaleMarks(252_000, 23)).toBe('0         2m         4m')
  expect(scaleMarks(128_000, 30)).toBe('0      30s    1m     1m30s  2m')
  expect(scaleMarks(43_000, 30)).toBe(`0${' '.repeat(19)}30s${' '.repeat(7)}`)
  expect(scaleMarks(5_000, 30)).toBe(`0${' '.repeat(29)}`)
  expect(scaleMarks(0, 30)).toBe(`0${' '.repeat(29)}`)
  expect(scaleMarks(32_400_000, 30)).toBe('0            4h           8h  ')
})

test('pure: an hour of thirteen lanes stays small', () => {
  let lanes: TurnLanes = { stepMs: FIRST_STEP_MS, rows: [{ samples: '' }, ...Array.from({ length: 12 }, (_, i) => ({ agentId: `a${String(i).padStart(16, '0')}`, samples: '' }))] }
  for (let minute = 0; minute < 60; minute += 1) {
    const at = minute * 60_000
    for (let row = 0; row < 13; row += 1) {
      lanes = painted(lanes, [[at, at + 20_000, 'w'], [at + 20_000, at + 35_000, 't'], [at + 35_000, at + 60_000, 'c']], row)
      if ((minute + row) % 7 === 0) lanes = markFailure(lanes, row, T, at + 59_000)
    }
  }
  expect(lanes.stepMs).toBe(32_000)
  expect(Math.max(...lanes.rows.map(row => row.samples.length))).toBeLessThanOrEqual(120)
  expect(JSON.stringify(lanes).length).toBeLessThanOrEqual(2_300)
})

// ── lanes: the record, fed from what is heard ───────────────────────────────

const SPAWN = { prompt: 'look', subagentType: 'Explore', parentModel: 'claude-opus-5-5', background: true, fork: false }
const finished = (e: { turnId: string; index: number }): TurnStepResult =>
  ({ turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(10, 5, 0, 900) })
const NOW_LANES = 10_000_000
const runStep = async ($: Parameters<TestBody>[0], index: number, agentId?: string) => {
  const stream = $.turn.step({ turnId: agentId === undefined ? 't1' : `${agentId}-t`, index, model: 'claude-opus-5-5', messageCount: 1, agentId } as never)
  while (!(await stream.next()).done) {}
}

test("a turn's lane is painted from what is heard: phases, your approval, the run, a failure", { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  quietTools(on as never, (_: unknown, e: { tool_use_id?: string; input?: { command?: string } }) => (e.input?.command === 'rm -rf build' ? { decision: 'ask', reason: 'needs approval' } : { decision: 'allow' }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  // The model answers late, as the test moves the clock.
  on('turn.step', async function* (_, e) {
    if (e.index === 0) {
      await clock.sleep(1500)
      yield { kind: 'thinking', index: 0, text: 'hmm' }
      await clock.sleep(2000)
      yield { kind: 'text', index: 1, text: 'ok' }
      await clock.sleep(1000)
    } else {
      await clock.sleep(1000)
      yield { kind: 'text', index: 0, text: 'done' }
      await clock.sleep(1000)
    }
    return finished(e)
  })
  const timedStep = async (index: number, ms: number) => {
    const done = runStep($, index)
    await clock.advance(ms)
    await done
  }
  await $.turn.start({ text: 'clean and test', turnId: 't1' })
  await timedStep(0, 4500)
  await $.tool.check({ tool: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'tu-rm', approver: 'person' } as never)
  await clock.advance(5000)
  await $.classic.PostToolUse({ tool_name: 'Bash', tool_input: { command: 'rm -rf build' }, tool_use_id: 'tu-rm', duration_ms: 2000, tool_response: '' } as never)
  await $.tool.check({ tool: 'Bash', input: { command: 'npm test' }, tool_use_id: 'tu-test' } as never)
  await clock.advance(1200)
  await $.classic.PostToolUseFailure({ tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'tu-test', duration_ms: 1200, error: 'Exit code 1' } as never)
  await timedStep(1, 2000)
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  const a = stateOf()
  // a person's ask, as the event said it
  expect(a.tools.find(t => t.id === 'tu-rm')!.permission).toMatchObject({ decision: 'ask', approver: 'person' })
  expect(a.turns[0]!.lanes).toEqual({ stepMs: 1000, rows: [{ samples: 'wwttoyyyccCwo' }] })
  // no new write: the lane rides the request's and the call's own
  expect(stateOf.writes()).toBe(20) // as many as before lanes, measured
})

test("a subagent's lane is in the turn that started it, and goes on past that turn's end", { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  quietTools(on as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: 'agent-bg' }))
  on('turn.step', async function* (_, e) {
    // its later request: a wait alone
    if (e.index === 1) {
      await clock.sleep(1000)
      return finished(e)
    }
    await clock.sleep(1500)
    yield { kind: 'thinking', index: 0, text: 'hmm' }
    await clock.sleep(1000)
    yield { kind: 'text', index: 1, text: 'ok' }
    await clock.sleep(1000)
    return finished(e)
  })
  await $.turn.start({ text: 'look around', turnId: 't1' })
  await $.agent.spawn({ ...SPAWN, tool_use_id: 'tu-bg', description: 'look around' } as never)
  await $.tool.check({ tool: 'Bash', input: { command: 'npm test' }, tool_use_id: 'tu-agent-test', agentId: 'agent-bg' } as never)
  await clock.advance(1200)
  await $.classic.PostToolUseFailure({ tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'tu-agent-test', agent_id: 'agent-bg', duration_ms: 1200, error: 'Exit code 1' } as never)
  const request = $.turn.step({ turnId: 'agent-bg-t', index: 0, model: 'claude-haiku-5-5', messageCount: 1, agentId: 'agent-bg' } as never)
  const waited = request.next()
  await clock.advance(1500) // its wait
  await waited
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  const rest = (async () => { while (!(await request.next()).done) {} })()
  await clock.advance(2000)
  await rest
  await $.turn.start({ text: 'and then', turnId: 't2' })
  const later = runStep($, 1, 'agent-bg')
  await clock.advance(1000)
  await later
  const [first, second] = stateOf().turns
  expect(first!.durationMs).toBe(2700)
  // the call over 0 s and 1 s, its failure at 1.2 s, the wait at 2 s; past the turn's end the think, the write, and the
  // wait of a request begun in the next turn
  expect(first!.lanes!.rows).toEqual([{ samples: '' }, { agentId: 'agent-bg', samples: 'cCwtow' }])
  expect(second!.lanes!.rows).toEqual([{ samples: '' }])
})

test('the first twelve agents of a turn have a lane, and only the latest ten turns keep theirs', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  quietTools(on as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('agent.spawn', (_, e) => (e.description === 'refused' ? ({ deny: 'not now' } as never) : { model: 'claude-haiku-5-5', agentId: `agent-${e.description}` }))
  await $.turn.start({ text: 'fan out', turnId: 't1' })
  // a fork started with no tool call is one of them
  await $.agent.spawn({ ...SPAWN, tool_use_id: '', description: 'fork', fork: true } as never)
  for (let i = 1; i <= 14; i += 1) await $.agent.spawn({ ...SPAWN, tool_use_id: `tu-${i}`, description: `look ${i}` } as never)
  await $.agent.spawn({ ...SPAWN, tool_use_id: 'tu-refused', description: 'refused' } as never)
  const rows = stateOf().turns[0]!.lanes!.rows
  expect(rows.map(row => row.agentId)).toEqual([undefined, 'agent-fork', ...Array.from({ length: 11 }, (_, i) => `agent-look ${i + 1}`)])
  for (let turn = 2; turn <= 11; turn += 1) await $.turn.start({ text: 'again', turnId: `t${turn}` })
  const turns = stateOf().turns
  expect(turns.length).toBe(11)
  expect(turns[0]!.lanes).toBeUndefined()
  expect(turns.slice(1).map(t => t.lanes)).toEqual(Array.from({ length: 10 }, () => ({ stepMs: 1000, rows: [{ samples: '' }] })))
})

test('a lane that cannot be painted costs no count: the call ends, the request is counted', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_LANES })
  // Every write keeps a record no write could have made, a lane row with no samples, as the store would hand it back.
  let last: Activity | undefined
  ;(on as unknown as StateOn)('state.set', (_, e, next) => {
    if (e.key !== 'activity') return next(e)
    const kept = e.value as { shape: string; value: Activity }
    const broken = { ...kept.value, turns: kept.value.turns.map(t => (t.lanes === undefined ? t : { ...t, lanes: { stepMs: 1000, rows: [{}] } })) }
    last = broken as Activity
    return next({ ...e, value: { ...kept, value: broken } })
  })
  quietTools(on as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_, e) {
    await clock.advance(1000)
    yield { kind: 'text', index: 0, text: 'ok' }
    return finished(e)
  })
  await $.turn.start({ text: 'go', turnId: 't1' })
  await $.tool.check({ tool: 'Bash', input: { command: 'ls' }, tool_use_id: 'tu-ls' } as never)
  await clock.advance(500)
  await $.classic.PostToolUse({ tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'tu-ls', duration_ms: 500, tool_response: '' } as never)
  await runStep($, 0)
  expect(last!.turns[0]!.lanes).toEqual({ stepMs: 1000, rows: [{}] })
  expect(last!.tools[0]!.status).toBe('ok')
  expect(last!.outcomes.ok).toBe(1)
  expect(last!.turns[0]!.toolsMs).toBe(500)
  expect(last!.turns[0]!.requests).toBe(1)
})

// ── lanes: drawn ────────────────────────────────────────────────────────────

const SAMPLE_START = NOW_LANES - 252_000
const laneLoop = (agentId: string, input: number) =>
  ({ agentId, requests: 1, input, output: 0, cacheRead: 0, cacheWrite: 0, tools: 0, toolErrors: 0, lastPromptTokens: 0, lastOutputTokens: 0, thinkMs: 0, writeMs: 0, toolsMs: 0 })
const laneAgent = (toolUseId: string, agentId: string, type: string, fromS: number, forS: number | undefined, more: Record<string, unknown> = {}) => ({
  toolUseId, agentId, type, description: `${type} ${agentId}`, isBackground: false, turn: 1, startedAt: SAMPLE_START + fromS * 1000,
  durationMs: forS === undefined ? undefined : forS * 1000, status: forS === undefined ? 'run' : 'completed', ...more,
})
const SAMPLE_LANES = {
  stepMs: 4000,
  rows: [
    { samples: `www${'t'.repeat(10)}${'o'.repeat(8)}${'c'.repeat(41)}o` },
    { agentId: 'a-rev', samples: `${' '.repeat(13)}${'o'.repeat(20)}` },
    { agentId: 'a-exc', samples: `${' '.repeat(18)}cc` },
    { agentId: 'a-exp', samples: `${' '.repeat(13)}${'c'.repeat(8)}Cc` },
  ],
}
const SAMPLE_AGENTS = [
  laneAgent('tu-rev', 'a-rev', 'reviewer', 50, 80),
  laneAgent('tu-exc', 'a-exc', 'Explore', 70, 9, { parentAgentId: 'a-rev' }),
  laneAgent('tu-exp', 'a-exp', 'Explore', 50, 42),
]
const SAMPLE_LOOPS = [laneLoop('a-rev', 210_000), laneLoop('a-exc', 38_000), laneLoop('a-exp', 96_000)]
// The spec's sample turn: 4m12s, three agents, one under another, one with a failed call.
const sampleLanes = (turn: Record<string, unknown> = {}, agents: unknown[] = SAMPLE_AGENTS, loops: unknown[] = SAMPLE_LOOPS) => ({
  ...storedActivity([], [timedTurn(1, { wait: 14, think: 52, write: 32, tools: 101, you: 48 }, {
    startedAt: SAMPLE_START, durationMs: 252_000, requests: 9, calls: 14, agents: agents.length,
    tokensIn: 412_000, tokensOut: 3_100, cacheReadTokens: 375_000, lanes: SAMPLE_LANES, ...turn,
  })]),
  billing: 'plan', agents, loops,
})
// The open turn's lines after its own row, whose title a narrow pane cuts.
const turnLines = async (ui: Mounted, columns: number) => {
  const lines = await linesOf(ui, columns)
  const at = lines.findIndex(line => /^ *[▶ ] ?1 {2}\S/.test(line))
  expect(at).toBeGreaterThanOrEqual(0)
  return lines.slice(at + 1)
}
// The turn opened by a press, which outlives the mount: a later mount in the same test finds it open.
const openSample = async ($: Body[0], columns: number, rows: number) => {
  const ui = await $.ui.mount(pane(columns, rows))
  await ui.press({ key: 'turn:1' })
  return ui
}
// A lane line's runs of `━` and `✗`, by color.
const laneRuns = (runs: Run[]) => runs.filter(run => /^[━✗]+$/.test(run.text)).map(run => [cells(run.text), run.color ?? (run.isDim ? 'dim' : 'plain')])

test('a turn with subagents draws a lane per agent, as the spec draws it', async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  seed(on as never, sampleLanes())
  const wide = await openSample($, 60, 40)
  expect((await turnLines(wide, 60)).slice(0, 5)).toEqual([
    '               0      1m     2m     3m     4m               ',
    '    main       ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━               ',
    '   reviewer          ━━━━━━━━━                210k  1m20s  ',
    '   └ Explore           ━                       38k   9.0s  ',
    '   Explore           ━━━✗                      96k    42s  ',
  ])
  const after = (await turnLines(wide, 60)).slice(5, 8)
  expect(after[0]).toMatch(/^ {4}wait 14s {2}think 52s {2}write 32s {2}tools 1m41s {2}you 48s +$/)
  expect(after[1]).toMatch(/^ {3}requests \(9\) {2}91% cached +$/)
  expect(after[2]).toMatch(/^ {3}calls \(14\) +$/)
  expect(await lineWith(wide, /agents \(/)).toBeUndefined()
  expect(await lineWith(wide, /━{54}/)).toBeUndefined()
  // the bar's colors, run by run
  expect(laneRuns(await runsOf(wide, /^ {4}main /))).toEqual([[2, 'dim'], [5, 'claude'], [3, 'success'], [20, 'suggestion']])
  expect(laneRuns(await runsOf(wide, /^ {3}Explore +━/))).toEqual([[3, 'suggestion'], [1, 'error']])
  await wide.unmount()

  // narrower: the name in 9, the lane alone; 4m does not fit whole. The 9 s agent shows by sampling alone.
  const narrow = await $.ui.mount(pane(36, 40))
  expect((await turnLines(narrow, 36)).slice(0, 5)).toEqual([
    '             0         2m           ',
    '    main     ━━━━━━━━━━━━━━━━━━━━━  ',
    '   reviewer      ━━━━━━            ',
    '   └ Explo…       ━                ',
    '   Explore       ━━✗               ',
  ])
  await narrow.unmount()

  // no frames: a lane of 23
  const unframed = await $.ui.mount(pane(36, 16))
  expect((await turnLines(unframed, 36)).slice(0, 5)).toEqual([
    '            0         2m         4m ',
    '   main     ━━━━━━━━━━━━━━━━━━━━━━━ ',
    '  reviewer      ━━━━━━━━           ',
    '  └ Explo…        ━                ',
    '  Explore       ━━✗━               ',
  ])
  await unframed.unmount()
})

test('a lane with something painted shows at least one cell', async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  const lanes = { ...SAMPLE_LANES, rows: SAMPLE_LANES.rows.map(row => (row.agentId === 'a-exc' ? { ...row, samples: `${' '.repeat(19)}c` } : row)) }
  const agents = SAMPLE_AGENTS.map(ag => (ag.toolUseId === 'tu-exc' ? { ...ag, startedAt: SAMPLE_START + 76_000, durationMs: 4000 } : ag))
  seed(on as never, sampleLanes({ lanes }, agents))
  const wide = await openSample($, 60, 40)
  expect(await lineWith(wide, /└ Explore/)).toBe('   └ Explore           ━                       38k   4.0s  ')
  await wide.unmount()
  const narrow = await $.ui.mount(pane(36, 40))
  expect(await lineWith(narrow, /└ Explo/, 36)).toBe('   └ Explo…       ━                ')
  await narrow.unmount()
})

test("a subagent's own follow it, two cells further in each level, three at most", async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  let status = 'completed'
  const chain = () => ['a', 'b', 'c', 'd', 'e'].map((id, i) =>
    laneAgent(`tu-${id}`, `a-${id}`, 'Explore', 10 + i, 5, { ...(i === 0 ? {} : { parentAgentId: `a-${'abcde'[i - 1]}` }), ...(id === 'b' ? { status } : {}) }))
  seedFrom(on as never, () => sampleLanes({}, chain(), []))
  let isOpen = false
  const fields = async (columns: number) => {
    const ui = isOpen ? await $.ui.mount(pane(columns, 40)) : await openSample($, columns, 40)
    isOpen = true
    const field = columns >= 56 ? 11 : 9
    const names = (await turnLines(ui, columns)).filter(line => /Exp|E…/.test(line)).map(line => line.slice(3, 3 + field))
    await ui.unmount()
    return names
  }
  expect(await fields(60)).toEqual(['Explore    ', '└ Explore  ', '  └ Explo… ', '    └ Exp… ', '    └ Exp… '])
  expect(await fields(36)).toEqual(['Explore  ', '└ Explo… ', '  └ Exp… ', '    └ E… ', '    └ E… '])
  status = 'failed'
  expect((await fields(60))[1]).toBe('└ ✗ Explo… ')
  expect((await fields(36))[1]).toBe('└ ✗ Exp… ')
  status = 'stopped'
  expect((await fields(60))[1]).toBe('└ ■ Explo… ')
  expect((await fields(36))[1]).toBe('└ ■ Exp… ')
})

// The order of the agents named first, second and third in the sample turn, opened by the first call's press.
const agentOrder = ($: Body[0]) => {
  let isOpen = false
  return async () => {
    const ui = isOpen ? await $.ui.mount(pane(60, 40)) : await openSample($, 60, 40)
    isOpen = true
    const names = (await turnLines(ui, 60)).flatMap(line => /^ {3}(first|second|third) /.exec(line)?.[1] ?? [])
    await ui.unmount()
    return names
  }
}

test('the costliest first once the turn has ended, by start while it runs', async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  let durationMs: number | undefined = 252_000
  const agents = [laneAgent('tu-a', 'a-a', 'first', 10, 20), laneAgent('tu-b', 'a-b', 'second', 20, 20), laneAgent('tu-c', 'a-c', 'third', 30, 20)]
  const loops = [laneLoop('a-a', 10_000), laneLoop('a-b', 90_000)]
  seedFrom(on as never, () => sampleLanes({ durationMs }, agents, loops))
  const order = agentOrder($)
  expect(await order()).toEqual(['second', 'first', 'third'])
  durationMs = undefined
  expect(await order()).toEqual(['first', 'second', 'third'])
})

test('an ended turn whose agents still run keeps them by start, so their rows do not trade places', async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  let isRunning = true
  const agents = () => [laneAgent('tu-a', 'a-a', 'first', 10, isRunning ? undefined : 20), laneAgent('tu-b', 'a-b', 'second', 20, 20), laneAgent('tu-c', 'a-c', 'third', 30, 20)]
  seedFrom(on as never, () => sampleLanes({}, agents(), [laneLoop('a-a', 10_000), laneLoop('a-b', 90_000)]))
  const order = agentOrder($)
  expect(await order()).toEqual(['first', 'second', 'third'])
  isRunning = false
  expect(await order()).toEqual(['second', 'first', 'third'])
})

test('more than eight agents: eight rows, how many more, how many not kept', async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  const agents = Array.from({ length: 10 }, (_, i) => laneAgent(`tu-${i}`, `a-${i}`, `agent${i}`, 10 + i, 20))
  seed(on as never, sampleLanes({ agents: 12 }, agents, []))
  const ui = await openSample($, 60, 40)
  const lines = await turnLines(ui, 60)
  expect(lines.filter(line => /^ {3}agent\d /.test(line))).toHaveLength(8)
  expect(lines.filter(line => /^ {6}… 2 more +$/.test(line))).toHaveLength(1)
  expect(lines.filter(line => /^ {6}… 2 not kept +$/.test(line))).toHaveLength(1)
  await ui.unmount()
})

test('a turn without its lanes has the bar, its names, then its agents', async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  seed(on as never, sampleLanes({ lanes: undefined }))
  const ui = await openSample($, 60, 40)
  const lines = await turnLines(ui, 60)
  expect(lines[0]).toMatch(/^ {4}━{54} {2}$/)
  expect(lines[1]).toMatch(/^ {4}wait 14s /)
  expect(lines.slice(2, 5)).toEqual([
    `   reviewer   ${' '.repeat(30)}  210k  1m20s  `,
    `   └ Explore  ${' '.repeat(30)}   38k   9.0s  `,
    `   Explore    ${' '.repeat(30)}   96k    42s  `,
  ])
  expect(lines.some(line => /^ +0 {6}1m/.test(line))).toBe(false)
  await ui.unmount()
})

test('pressing an open agent row closes it and leaves its turn open; the next press on the turn closes the turn', async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  seed(on as never, sampleLanes())
  const ui = await openSample($, 60, 40)
  await ui.press({ key: 'turn:1/agents/a-rev' })
  expect(await lineWith(ui, /├ task {5}reviewer a-rev/)).toBeDefined()
  await ui.press({ key: 'turn:1/agents/a-rev' })
  expect(await lineWith(ui, /├ task/)).toBeUndefined()
  expect(await lineWith(ui, /^ {4}main /)).toBeDefined()
  await ui.press({ key: 'turn:1' })
  expect(await lineWith(ui, /^ {4}main /)).toBeUndefined()
  await ui.unmount()
})

// The tallest pane in which `calls (14)` is cut, found by a first run: there the open path fits whole.
const TIGHT_ROWS = 16
test('in a tight pane the open agent row stays', async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  seed(on as never, sampleLanes())
  // pressed where it is drawn; the press outlives the mount
  const roomy = await openSample($, 60, 40)
  await roomy.press({ key: 'turn:1/agents/a-exc' })
  await roomy.unmount()
  const ui = await $.ui.mount(pane(60, TIGHT_ROWS))
  const lines = await turnLines(ui, 60)
  expect(await lineWith(ui, /calls \(14\)/)).toBeUndefined()
  expect(await lineWith(ui, /requests \(9\)/)).toBeUndefined()
  for (const label of ['├ task', '├ model', '├ requests', '└ status']) expect(lines.some(line => line.includes(label))).toBe(true)
  const scale = lines.findIndex(line => /^ +0 {6}1m/.test(line))
  expect(lines[scale + 1]).toMatch(/^ +main {7}━/)
  const names = lines.findIndex(line => /^ +wait 14s/.test(line))
  expect(lines[names + 1]).toMatch(/^ +… +$/)
  expect(await heightOf(ui)).toBeLessThanOrEqual(TIGHT_ROWS)
  await ui.unmount()
})

test('every lane row is as wide as the pane', { timeoutMs: 30_000 }, async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  const agents = [
    ...SAMPLE_AGENTS,
    laneAgent('tu-mid', 'a-mid', 'Plan', 72, 5, { parentAgentId: 'a-exc' }),
    laneAgent('tu-wide', 'a-wide', '世界の検査員', 73, 3, { parentAgentId: 'a-mid' }),
  ]
  const lanes = { ...SAMPLE_LANES, rows: [...SAMPLE_LANES.rows, { agentId: 'a-mid', samples: `${' '.repeat(18)}c` }, { agentId: 'a-wide', samples: `${' '.repeat(18)}o` }] }
  seed(on as never, sampleLanes({ lanes }, agents, [...SAMPLE_LOOPS, laneLoop('a-wide', 5_000)]))
  // the cell at `at`, by cells: a wide character covers two
  const cellAt = (line: string, at: number) => {
    let used = 0
    for (const ch of line) {
      used += cells(ch)
      if (used > at) return ch
    }
    return ''
  }
  const first = await openSample($, 36, 40)
  await first.press({ key: 'turn:1/agents/a-wide' })
  await first.unmount()
  for (const columns of [36, 50, 56, 60]) {
    for (const rows of [40, 16]) {
      const ui = await $.ui.mount(pane(columns, rows))
      expect(await lineWith(ui, /└ status/, columns)).toBeDefined()
      const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text ?? '')
      expect(texts.filter(text => cells(text) > columns)).toEqual([])
      const margin = rows >= 20 ? 2 : 1
      const field = columns >= 56 ? 11 : 9
      // whole lines start with their margin; a lane's own runs start with `━`
      const laneLines = texts.filter(text => text.includes('━') && text.startsWith(' '))
      // in the short pane the row below the pressed one is cut, as any row off the open path
      expect(laneLines).toHaveLength(rows === 40 ? 6 : 5)
      for (const line of laneLines) {
        expect([columns, columns - 1]).toContain(cells(line))
        const isMain = /^ *main /.test(line)
        expect(cellAt(line, (isMain ? margin : margin - 1) + 2 + field - 1)).toBe(' ')
      }
      expect(await heightOf(ui)).toBeLessThanOrEqual(rows)
      await ui.unmount()
    }
  }
})

// ── lanes: while the turn runs ──────────────────────────────────────────────

// A turn 10 s in: main waited 2 s, then started an agent that thinks since 5 s in.
const runningLanes = (more: Record<string, unknown> = {}, turn: Record<string, unknown> = {}) => ({
  ...storedActivity(
    [{ id: 'tu-a', tool: 'Agent', summary: 'look', callHash: 'h-a', turn: 1, startedAt: NOW_LANES - 8000, ranAt: NOW_LANES - 8000, status: 'run' }],
    [{ ...turnSeed(1), startedAt: NOW_LANES - 10_000, durationMs: undefined, agents: 1, lanes: { stepMs: 1000, rows: [{ samples: 'ww' }, { agentId: 'a1', samples: '' }] }, ...turn }],
  ),
  billing: 'plan',
  agents: [{ toolUseId: 'tu-a', agentId: 'a1', type: 'Explore', description: 'look', isBackground: false, turn: 1, startedAt: NOW_LANES - 8000, status: 'run' }],
  live: [{ key: 'a1:t:0', index: 0, agentId: 'a1', model: 'claude-haiku-5-5', startedAt: NOW_LANES - 6000, turn: 1, reqNo: 1, phase: 'thinking', thinkingChars: 3, textChars: 0, inputChars: 0, phaseSince: NOW_LANES - 5000, thinkMs: 0, writeMs: 0 }],
  ...more,
})

test('a running turn draws what has not ended, from its start to now', async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  const stateOf = watchState(on as never)
  seed(on as never, runningLanes())
  const wide = await openSample($, 60, 40)
  expect((await turnLines(wide, 60)).slice(0, 3)).toEqual([
    `               0${' '.repeat(44)}`,
    `    main       ${'━'.repeat(37)}${' '.repeat(8)}`,
    `   Explore${' '.repeat(23)}${'━'.repeat(18)}  8.0s  `,
  ])
  await wide.unmount()
  const narrow = await $.ui.mount(pane(36, 40))
  expect((await turnLines(narrow, 36)).slice(0, 3)).toEqual([
    `             0${' '.repeat(22)}`,
    `    main     ${'━'.repeat(21)}  `,
    `   Explore${' '.repeat(13)}${'━'.repeat(10)}  `,
  ])
  await narrow.unmount()
  // drawn, never written: no write of the state across two mounts
  expect(stateOf.writes()).toBe(0)
})

test("an ended turn's lanes run to its last agent's end, to now while one runs", async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  const stateOf = watchState(on as never)
  // the turn ended 4 s in; its agent went on, thinking since 5 s in
  const running = runningLanes({ tools: [] }, { durationMs: 4000 })
  let stored: unknown = running
  seedFrom(on as never, () => stored)
  const live = await openSample($, 60, 40)
  expect((await turnLines(live, 60)).slice(0, 3)).toEqual([
    `               0${' '.repeat(44)}`,
    `    main       ${'━'.repeat(8)}${' '.repeat(37)}`,
    `   Explore${' '.repeat(23)}${'━'.repeat(18)}  8.0s  `,
  ])
  await live.unmount()
  // the agent ended 2 s ago, its lane painted: the scale stops there. A call it left unended paints nothing.
  stored = {
    ...running, live: [],
    tools: [{ id: 'tu-left', tool: 'Bash', summary: 'npm test', callHash: 'h', turn: 1, startedAt: NOW_LANES - 7000, ranAt: NOW_LANES - 7000, status: 'run', agentId: 'a1' }],
    agents: [{ ...running.agents[0], status: 'completed', durationMs: 6000 }],
    turns: [{ ...(running.turns[0] as object), lanes: { stepMs: 1000, rows: [{ samples: 'ww' }, { agentId: 'a1', samples: '    tttt' }] } }],
  }
  const ended = await $.ui.mount(pane(60, 40))
  expect((await turnLines(ended, 60)).slice(1, 3)).toEqual([
    `    main       ${'━'.repeat(10)}${' '.repeat(35)}`,
    `   Explore${' '.repeat(23)}${'━'.repeat(18)}  6.0s  `,
  ])
  await ended.unmount()
  expect(stateOf.writes()).toBe(0)
})

test('a call waiting on your answer is yours on its lane until you answer', async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  const tools = [
    { id: 'tu-a', tool: 'Agent', summary: 'look', callHash: 'h-a', turn: 1, startedAt: NOW_LANES - 8000, ranAt: NOW_LANES - 8000, status: 'run' },
    { id: 'tu-ask', tool: 'Bash', summary: 'rm -rf build', callHash: 'h-ask', turn: 1, startedAt: NOW_LANES - 3000, status: 'run', agentId: 'a1', permission: { decision: 'ask', approver: 'person' } },
  ]
  seed(on as never, runningLanes({ tools, waiting: { since: NOW_LANES - 3000 } }))
  const ui = await openSample($, 60, 40)
  expect(laneRuns(await runsOf(ui, /^ {4}main /))).toEqual([[8, 'dim'], [29, 'suggestion']])
  expect(laneRuns(await runsOf(ui, /^ {3}Explore /))).toEqual([[7, 'claude'], [11, 'warning']])
  await ui.unmount()
})

test('thirteen requests streaming at once each paint their lane', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW_LANES })
  const stateOf = watchState(on as never)
  quietTools(on as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('agent.spawn', (_, e) => ({ model: 'claude-haiku-5-5', agentId: `a-${e.description}` }))
  let release!: () => void
  const released = new Promise<void>(resolve => { release = resolve })
  on('turn.step', async function* (_, e) {
    yield { kind: 'thinking', index: 0, text: 'hmm' }
    await released
    return finished(e)
  })
  await $.turn.start({ text: 'fan out', turnId: 't1' })
  const ids = Array.from({ length: 12 }, (_, i) => `${i + 1}`)
  for (const id of ids) await $.agent.spawn({ ...SPAWN, tool_use_id: `tu-${id}`, description: id } as never)
  const streams = [undefined, ...ids.map(id => `a-${id}`)].map(agentId =>
    $.turn.step({ turnId: 't1', index: 0, model: 'claude-haiku-5-5', messageCount: 1, agentId } as never))
  for (const stream of streams) await stream.next()
  await clock.advance(2000)
  await settle()
  expect(stateOf().live).toHaveLength(13)
  const ui = await openSample($, 60, 40)
  const lines = await turnLines(ui, 60)
  // the lane's last cell, the one just left of the time
  expect(lines.find(line => /^ {4}main /.test(line))).toMatch(/━ {8}$/)
  expect(lines.filter(line => /^ {3}Explore +.*━ {2}2\.0s {2}$/.test(line))).toHaveLength(8)
  await ui.unmount()
  release()
  for (const stream of streams) while (!(await stream.next()).done) {}
})

test('a turn just begun draws its scale and blank lanes', async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  seed(on as never, runningLanes({ tools: [], live: [] }, { startedAt: NOW_LANES, lanes: { stepMs: 1000, rows: [{ samples: '' }, { agentId: 'a1', samples: '' }] } }))
  const ui = await openSample($, 60, 40)
  const lines = (await turnLines(ui, 60)).slice(0, 3)
  expect(lines[0]).toMatch(/^ {15}0 +$/)
  expect(lines[1]).toMatch(/^ {4}main +$/)
  expect(lines[2]).toMatch(/^ {3}Explore +-?\d/)
  expect(lines.some(line => line.includes('━'))).toBe(false)
  await ui.unmount()
})

test("the pane is never taller than its height from 14 to 40 rows with a turn's lanes open, an agent pressed", { timeoutMs: 120_000 }, async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  const rateLimits = [{ kind: 'five_hour', percentUsed: 78, resetsAt: NOW_LANES + 113 * MINUTE }, { kind: 'seven_day', percentUsed: 34, resetsAt: NOW_LANES + 50 * HOUR }]
  seed(on as never, { ...sampleLanes(), rateLimits })
  expect(await sweepHeights($, [[['turn:1'], /^ +main /, 14], [['turn:1', 'turn:1/agents/a-exc'], /└ status/, 14]])).toEqual([])
})

// ── lanes: from the independent review ──────────────────────────────────────

test('a child a background agent starts during the next turn stays under its parent, in its turn', { timeoutMs: 20_000 }, async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  quietTools(on as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('agent.spawn', (_, e) => ({ model: 'claude-haiku-5-5', agentId: e.tool_use_id === 'tu-parent' ? 'agent-parent' : 'agent-child' }))
  await $.turn.start({ text: 'start a helper', turnId: 't1' })
  await $.agent.spawn({ ...SPAWN, tool_use_id: 'tu-parent', description: 'parent' } as never)
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  await $.turn.start({ text: 'something else', turnId: 't2' })
  // the parent, still at work in the background, starts a child
  await $.agent.spawn({ ...SPAWN, tool_use_id: 'tu-child', description: 'child', parentAgentId: 'agent-parent' } as never)
  const { agents, turns } = stateOf()
  expect(agents.map(ag => ag.turn)).toEqual([1, 1])
  expect(turns.map(t => [t.agents, t.lanes!.rows.map(row => row.agentId)])).toEqual([[2, [undefined, 'agent-parent', 'agent-child']], [0, [undefined]]])
})

test('two forks in one turn are two rows, each pressed on its own', async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  const forks = [laneAgent('', 'a-f1', 'fork', 50, 30), laneAgent('', 'a-f2', 'fork', 60, 20)]
  seed(on as never, sampleLanes({}, [...SAMPLE_AGENTS, ...forks], [...SAMPLE_LOOPS, laneLoop('a-f1', 50_000), laneLoop('a-f2', 40_000)]))
  const ui = await openSample($, 60, 50)
  await ui.press({ key: 'turn:1/agents/a-f1' })
  expect((await turnLines(ui, 60)).filter(line => /├ task/.test(line))).toHaveLength(1)
  await ui.unmount()
})

test('agents of one workflow run, sharing its call id, each keep their own lane', { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  quietTools(on as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  let spawned = 0
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: `wf-${(spawned += 1)}` }))
  await $.turn.start({ text: 'run the workflow', turnId: 't1' })
  // a workflow run's agents share its Workflow call's id (AgentSpawnInput.tool_use_id)
  await $.agent.spawn({ ...SPAWN, tool_use_id: 'tu-wf', description: 'step one' } as never)
  await $.agent.spawn({ ...SPAWN, tool_use_id: 'tu-wf', description: 'step two' } as never)
  // only the second agent works: a 3 s call from 2 s in
  await clock.advance(2000)
  await $.tool.check({ tool: 'Bash', input: { command: 'make' }, tool_use_id: 'tu-make', agentId: 'wf-2' } as never)
  await clock.advance(3000)
  await $.classic.PostToolUse({ tool_name: 'Bash', tool_input: { command: 'make' }, tool_use_id: 'tu-make', agent_id: 'wf-2', duration_ms: 3000, tool_response: '' } as never)
  // the first agent did nothing: its lane stays blank
  expect(stateOf().turns[0]!.lanes!.rows).toEqual([{ samples: '' }, { agentId: 'wf-1', samples: '' }, { agentId: 'wf-2', samples: '  ccc' }])
})

test("a main request heard after its turn's end, before the next turn, does not paint main past the end", async ($, on) => {
  mock.clock(on, { now: NOW_LANES })
  const running = runningLanes({ tools: [] }, { durationMs: 4000 })
  const mainLive = { key: 'main:t:9', index: 0, model: 'claude-opus-5-5', startedAt: NOW_LANES - 3000, turn: 1, reqNo: 2, phase: 'waiting', thinkingChars: 0, textChars: 0, inputChars: 0, phaseSince: NOW_LANES - 3000, thinkMs: 0, writeMs: 0 }
  let stored: unknown = running
  seedFrom(on as never, () => stored)
  const without = await openSample($, 60, 40)
  const before = (await turnLines(without, 60))[1]
  await without.unmount()
  stored = { ...running, live: [...(running.live as unknown[]), mainLive] }
  const withLive = await $.ui.mount(pane(60, 40))
  const after = (await turnLines(withLive, 60))[1]
  await withLive.unmount()
  expect(after).toBe(before)
})

test("main's request still streaming at its turn's end paints main only to the end", { timeoutMs: 20_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const stateOf = watchState(on as never)
  quietTools(on as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('turn.step', async function* (_, e) {
    await clock.sleep(500)
    yield { kind: 'text', index: 0, text: 'ok' }
    await clock.sleep(4000)
    return finished(e)
  })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const request = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 } as never)
  const first = request.next()
  await clock.advance(1000)
  await first
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, reason: 'answer' } as never)
  const rest = (async () => { while (!(await request.next()).done) {} })()
  await clock.advance(4000)
  await rest
  const t = stateOf().turns[0]!
  expect(t.lanes!.rows[0]!.samples.length).toBeLessThanOrEqual(Math.ceil(t.durationMs! / t.lanes!.stepMs))
})
