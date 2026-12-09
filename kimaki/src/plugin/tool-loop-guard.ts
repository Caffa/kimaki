// Tool loop guard: fails repeated identical tool calls so a looping model
// cannot drain provider quota. Born from ses_da503ea5 (kimaki issue #269):
// a weak orchestrator re-issued the byte-identical background subagent spawn
// ~50 times over 1h22m until every provider in the fallback chain hit its
// limit, each duplicate also running a full test suite + build.
//
// Lives in the kimaki plugin (the only injected one), so it only sees
// kimaki-marked sessions, subagents included via the marker parent chain.
// Unmarked sessions (the user's own TUI) are never touched.
//
// Deny mechanism: per @opencode/plugin, only `tool.execute.before` may reject
// a call, and a rejection "fails that call alone" — the model gets the error
// text as the tool result and the run continues. Fail open: any guard-internal
// error must never block a tool call. State is in-memory and resets when
// OpenCode reloads the plugin; a loop guard does not need to survive restarts.

import { createHash } from 'node:crypto'
import type { Plugin } from '@opencode/plugin'

// Deny the 3rd identical call in a row: one accidental retry is tolerated,
// three is a loop.
export const MAX_IDENTICAL_CONSECUTIVE = 3
// After this many consecutive denies the model has proven it cannot stop, so
// the run is interrupted instead of fed another deny it will ignore. Each
// denied round still costs a full model request with a growing context.
export const INTERRUPT_AFTER_CONSECUTIVE_DENIES = 8
export const WINDOW_SIZE = 20
export const MAX_SESSIONS = 500
// OpenCode 2.3.x spawns background children through `subagent`; `task` was the
// v1 name. Both get the duplicate-spawn rule.
export const SPAWN_TOOLS = ['subagent', 'task'] as const

export type ToolLoopState = Map<string, { window: string[]; lastSeen: number; consecutiveDenies: number }>

export type GuardDecision = { decision: 'allow' } | { decision: 'deny'; error: string; interrupt: boolean }

export function createEmptyState(): ToolLoopState {
  return new Map()
}

// Object keys sorted recursively, so the same logical input hashes the same
// however the model ordered the JSON fields. Arrays keep their order.
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? '"undefined"'
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
}

export function stableHash(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 16)
}

// A fresh spawn of the same agent with the same prompt is a duplicate even
// when other calls sit in between (the observed incident: spawn, wake note,
// spawn, wake note, ...). A follow-up to an existing child carries its
// sessionID; repeating one verbatim falls under the consecutive rule instead.
function callKey(tool: string, input: unknown): { key: string; spawn: boolean } {
  if ((SPAWN_TOOLS as readonly string[]).includes(tool) && typeof input === 'object' && input !== null) {
    const record = input as Record<string, unknown>
    if (!('sessionID' in record) && typeof record['agent'] === 'string' && typeof record['prompt'] === 'string') {
      return { key: `${tool}\u0000spawn\u0000${stableHash({ agent: record['agent'], prompt: record['prompt'] })}`, spawn: true }
    }
  }
  return { key: `${tool}\u0000${stableHash(input)}`, spawn: false }
}

// Pure decision + recording, per session. Denied calls are NOT recorded in
// the window (once the model changes behavior the consecutive counter has
// already reset), but they do count toward the interrupt escalation.
// Consecutive denies escalate: after INTERRUPT_AFTER_CONSECUTIVE_DENIES the
// caller should interrupt the run, because another deny will be ignored too.
export function evaluateToolCall(
  state: ToolLoopState,
  call: { sessionID: string; tool: string; input: unknown },
): GuardDecision {
  const { key, spawn } = callKey(call.tool, call.input)
  const session = state.get(call.sessionID) ?? { window: [], lastSeen: 0, consecutiveDenies: 0 }

  // Re-insert on every touch for least-recently-seen eviction, in either path.
  const touch = () => {
    session.lastSeen = Date.now()
    state.delete(call.sessionID)
    state.set(call.sessionID, session)
    while (state.size > MAX_SESSIONS) {
      const oldest = [...state.entries()].sort(([, a], [, b]) => a.lastSeen - b.lastSeen)[0]?.[0]
      if (!oldest) break
      state.delete(oldest)
    }
  }

  const deny = (error: string): GuardDecision => {
    session.consecutiveDenies += 1
    touch()
    return { decision: 'deny', error, interrupt: session.consecutiveDenies >= INTERRUPT_AFTER_CONSECUTIVE_DENIES }
  }

  let trailing = 0
  for (let index = session.window.length - 1; index >= 0 && session.window[index] === key; index--) trailing += 1
  if (trailing >= MAX_IDENTICAL_CONSECUTIVE - 1) {
    return deny(
      `Tool loop guard: the same ${call.tool} call with the same input was already made twice in a row in this session and was blocked. ` +
        'Do not repeat it. If you are waiting on a background subagent, stop and wait for its <subagent> completion note, then report to the user. ' +
        'Otherwise change your approach or your inputs.',
    )
  }
  if (spawn && session.window.includes(key)) {
    return deny(
      'Tool loop guard: a subagent with the same agent and prompt was already spawned in this session. Do not spawn it again. ' +
        'Wait for its <subagent> completion note; to change its instructions, call subagent with its sessionID and a modified prompt (a follow-up with a sessionID is allowed).',
    )
  }

  session.consecutiveDenies = 0
  session.window.push(key)
  while (session.window.length > WINDOW_SIZE) session.window.shift()
  touch()
  return { decision: 'allow' }
}

export async function registerToolLoopGuard(ctx: Plugin.Context, marker: (sessionID: string) => Promise<unknown>) {
  const state: ToolLoopState = new Map()
  return ctx.tool.hook('execute.before', async (event) => {
    try {
      if (!(await marker(event.sessionID))) return
      const decision = evaluateToolCall(state, { sessionID: event.sessionID, tool: event.tool, input: event.input })
      if (decision.decision !== 'deny') return
      // The model ignored the deny instructions often enough: stop the run so
      // it cannot keep burning requests. Fire and forget — the deny below is
      // the model-facing part, and a failed interrupt must not mask it.
      if (decision.interrupt) {
        void ctx.session.interrupt({ sessionID: event.sessionID }).catch(() => {})
      }
      throw new Error(decision.error)
    } catch (error) {
      // Deny errors are the guard working: rethrow so OpenCode fails just
      // this call and the model reads the recovery instructions.
      if (error instanceof Error && error.message.startsWith('Tool loop guard:')) throw error
      // Fail open: a broken guard must never block tools. Plugins stay silent.
    }
  })
}
