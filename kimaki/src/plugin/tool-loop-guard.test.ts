import { expect, test } from 'vitest'
import {
  INTERRUPT_AFTER_CONSECUTIVE_DENIES,
  MAX_IDENTICAL_CONSECUTIVE,
  MAX_SESSIONS,
  WINDOW_SIZE,
  createEmptyState,
  evaluateToolCall,
  stableHash,
} from './tool-loop-guard.ts'

const SESSION = 'ses_test'
const allow = (state: ReturnType<typeof createEmptyState>, tool: string, input: unknown) =>
  evaluateToolCall(state, { sessionID: SESSION, tool, input })

test('identical call is allowed twice then denied on the third consecutive occurrence', () => {
  const state = createEmptyState()
  const input = { command: 'echo probe' }
  expect(allow(state, 'shell', input).decision).toBe('allow')
  expect(allow(state, 'shell', input).decision).toBe('allow')
  const third = allow(state, 'shell', input)
  expect(third.decision).toBe('deny')
  if (third.decision === 'deny') expect(third.error).toContain('Tool loop guard')
})

test('MAX_IDENTICAL_CONSECUTIVE is 3 and matches the deny cadence', () => {
  expect(MAX_IDENTICAL_CONSECUTIVE).toBe(3)
})

test('a different call in between resets the consecutive chain', () => {
  const state = createEmptyState()
  const input = { command: 'echo probe' }
  expect(allow(state, 'shell', input).decision).toBe('allow')
  expect(allow(state, 'shell', input).decision).toBe('allow')
  expect(allow(state, 'read', { filePath: 'a.ts' }).decision).toBe('allow')
  expect(allow(state, 'shell', input).decision).toBe('allow')
})

test('inputs that differ only in object key order are the same call', () => {
  const state = createEmptyState()
  expect(allow(state, 'shell', { command: 'x', description: 'd' }).decision).toBe('allow')
  expect(allow(state, 'shell', { description: 'd', command: 'x' }).decision).toBe('allow')
  expect(allow(state, 'shell', { command: 'x', description: 'd' }).decision).toBe('deny')
})

test('a denied call is not recorded, so the counter restarts after behavior changes', () => {
  const state = createEmptyState()
  const input = { command: 'echo probe' }
  allow(state, 'shell', input)
  allow(state, 'shell', input)
  expect(allow(state, 'shell', input).decision).toBe('deny')
  // Two different calls clear the tail, so the original pair is fresh again.
  allow(state, 'read', { filePath: 'a.ts' })
  allow(state, 'read', { filePath: 'b.ts' })
  expect(allow(state, 'shell', input).decision).toBe('allow')
  expect(allow(state, 'shell', input).decision).toBe('allow')
  expect(allow(state, 'shell', input).decision).toBe('deny')
})

test('duplicate subagent spawn is denied on the second occurrence even with calls in between', () => {
  const state = createEmptyState()
  const spawn = { agent: 'minion-builder', description: 'same task', prompt: 'do the thing' }
  expect(allow(state, 'subagent', spawn).decision).toBe('allow')
  expect(allow(state, 'read', { filePath: 'a.ts' }).decision).toBe('allow')
  const second = allow(state, 'subagent', spawn)
  expect(second.decision).toBe('deny')
  if (second.decision === 'deny') expect(second.error).toContain('already spawned')
})

test('a subagent follow-up with a sessionID is not a duplicate spawn', () => {
  const state = createEmptyState()
  const spawn = { agent: 'minion-builder', prompt: 'do the thing' }
  expect(allow(state, 'subagent', spawn).decision).toBe('allow')
  const followUp = { sessionID: 'ses_child', agent: 'minion-builder', prompt: 'do the thing' }
  expect(allow(state, 'subagent', followUp).decision).toBe('allow')
  expect(allow(state, 'subagent', followUp).decision).toBe('allow')
  // But a verbatim follow-up loop still trips the consecutive rule.
  expect(allow(state, 'subagent', followUp).decision).toBe('deny')
})

test('the task tool gets the same duplicate-spawn rule', () => {
  const state = createEmptyState()
  const spawn = { agent: 'builder', prompt: 'go' }
  expect(allow(state, 'task', spawn).decision).toBe('allow')
  expect(allow(state, 'task', spawn).decision).toBe('deny')
})

test('spawn dedup only covers agent+prompt: a changed prompt is a new spawn', () => {
  const state = createEmptyState()
  expect(allow(state, 'subagent', { agent: 'builder', prompt: 'go' }).decision).toBe('allow')
  expect(allow(state, 'subagent', { agent: 'builder', prompt: 'go, faster' }).decision).toBe('allow')
})

test('windows are per session', () => {
  const state = createEmptyState()
  const input = { command: 'echo probe' }
  expect(evaluateToolCall(state, { sessionID: 'ses_a', tool: 'shell', input }).decision).toBe('allow')
  expect(evaluateToolCall(state, { sessionID: 'ses_b', tool: 'shell', input }).decision).toBe('allow')
})

test('the rolling window evicts old keys so distant repeats are allowed again', () => {
  const state = createEmptyState()
  const spawn = { agent: 'builder', prompt: 'go' }
  expect(allow(state, 'subagent', spawn).decision).toBe('allow')
  for (let index = 0; index < WINDOW_SIZE; index++) {
    expect(allow(state, 'read', { filePath: `f${index}.ts` }).decision).toBe('allow')
  }
  expect(allow(state, 'subagent', spawn).decision).toBe('allow')
})

test('session state is evicted beyond MAX_SESSIONS without throwing', () => {
  const state = createEmptyState()
  for (let index = 0; index < MAX_SESSIONS + 10; index++) {
    const decision = evaluateToolCall(state, { sessionID: `ses_${index}`, tool: 'read', input: { filePath: 'a.ts' } })
    expect(decision.decision).toBe('allow')
  }
  expect(state.size).toBeLessThanOrEqual(MAX_SESSIONS)
})

test('stableHash is deterministic and order-insensitive', () => {
  expect(stableHash({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(stableHash({ b: [1, { d: 3, c: 2 }], a: 1 }))
  expect(stableHash({ a: 1 })).not.toBe(stableHash({ a: 2 }))
  expect(stableHash(undefined)).toBe(stableHash(undefined))
})

test('consecutive denies escalate to an interrupt request after the threshold', () => {
  const state = createEmptyState()
  const input = { command: 'echo probe' }
  allow(state, 'shell', input)
  allow(state, 'shell', input)
  let interrupt = false
  for (let index = 0; index < INTERRUPT_AFTER_CONSECUTIVE_DENIES; index++) {
    const decision = allow(state, 'shell', input)
    expect(decision.decision).toBe('deny')
    if (decision.decision === 'deny') interrupt = decision.interrupt
    expect(interrupt).toBe(index === INTERRUPT_AFTER_CONSECUTIVE_DENIES - 1)
  }
})

test('an allowed call resets the deny escalation counter', () => {
  const state = createEmptyState()
  const input = { command: 'echo probe' }
  allow(state, 'shell', input)
  allow(state, 'shell', input)
  for (let index = 0; index < INTERRUPT_AFTER_CONSECUTIVE_DENIES - 1; index++) {
    expect(allow(state, 'shell', input).decision).toBe('deny')
  }
  // The model changes behavior; the next deny cycle starts from zero again.
  expect(allow(state, 'read', { filePath: 'a.ts' }).decision).toBe('allow')
  expect(allow(state, 'shell', input).decision).toBe('allow')
  expect(allow(state, 'shell', input).decision).toBe('allow')
  const decision = allow(state, 'shell', input)
  expect(decision.decision).toBe('deny')
  if (decision.decision === 'deny') expect(decision.interrupt).toBe(false)
})
