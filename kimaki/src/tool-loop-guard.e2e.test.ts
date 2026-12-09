// The tool loop guard (plugin/tool-loop-guard.ts): a model that repeats the
// byte-identical tool call gets the third call failed with a recovery error,
// instead of burning quota in a loop (observed as ~50 identical background
// subagent spawns over 1h22m, kimaki issue #269).

import fs from 'node:fs'
import { afterAll, beforeAll, expect, test } from 'vitest'

import type { BotHandle } from './main.ts'
import {
  TEST_USER_ID,
  afterToolCall,
  seedProjectChannel,
  startOpencodeTestServer,
  startTestBot,
  startTwin,
  tempDataDir,
  textParts,
  toolParts,
  waitForFooter,
  warmUp,
  type OpencodeTestServer,
  type TestTwin,
} from './test/harness.ts'

let server: OpencodeTestServer
let twin: TestTwin
let bot: BotHandle
const dataDir = tempDataDir()

beforeAll(async () => {
  twin = await startTwin()
  server = await startOpencodeTestServer({
    matchers: [
      // Three identical shell calls: same command, so the same guard key. The
      // guard fails the third call; the model reads the deny and stops. Every
      // loop matcher excludes the second test's marker: the thread name
      // carries `repeat-loop-marker` into every later `<discord-user>` line,
      // so an unscoped `latestUserTextIncludes` would re-match this turn's
      // matchers forever (the deny loop, recreated by the harness itself).
      { id: 'loop-step-1', priority: 100, when: { latestUserTextIncludes: 'repeat-loop-marker', latestUserTextExcludes: 'fresh-call-marker' }, then: { parts: toolParts({ toolCallId: 'loop-call-1', toolName: 'shell', input: { command: 'echo loop-guard-probe', description: 'Probe', hasSideEffect: false } }) } },
      { id: 'loop-step-2', priority: 101, when: { ...afterToolCall({ marker: 'repeat-loop-marker', toolCallId: 'loop-call-1' }), latestUserTextExcludes: 'fresh-call-marker' }, then: { parts: toolParts({ toolCallId: 'loop-call-2', toolName: 'shell', input: { command: 'echo loop-guard-probe', description: 'Probe', hasSideEffect: false } }) } },
      { id: 'loop-step-3', priority: 102, when: { ...afterToolCall({ marker: 'repeat-loop-marker', toolCallId: 'loop-call-2' }), latestUserTextExcludes: 'fresh-call-marker' }, then: { parts: toolParts({ toolCallId: 'loop-call-3', toolName: 'shell', input: { command: 'echo loop-guard-probe', description: 'Probe', hasSideEffect: false } }) } },
      { id: 'loop-final', priority: 103, when: { ...afterToolCall({ marker: 'repeat-loop-marker', toolCallId: 'loop-call-3' }), latestUserTextExcludes: 'fresh-call-marker' }, then: { parts: textParts('Stopped after the guard blocked the third call.') } },
      // A distinct call afterwards proves the session is not locked out.
      { id: 'fresh-step', priority: 100, when: { latestUserTextIncludes: 'fresh-call-marker' }, then: { parts: toolParts({ toolCallId: 'after-call', toolName: 'shell', input: { command: 'echo after-guard', description: 'After', hasSideEffect: true } }) } },
      { id: 'fresh-final', priority: 103, when: afterToolCall({ marker: 'fresh-call-marker', toolCallId: 'after-call' }), then: { parts: textParts('Fresh calls still work after a deny.') } },
    ],
  })
  await seedProjectChannel({ dataDir, channelId: twin.channelId, guildId: twin.discord.guildId, directory: server.projectDirectory })
  await warmUp({ server })
  bot = await startTestBot({ dataDir, twin, server })
}, 60_000)

afterAll(async () => {
  await bot?.stop()
  await twin?.stop()
  await server?.stop()
  fs.rmSync(dataDir, { recursive: true, force: true })
})

test('the third identical tool call is denied and the error reaches the model', async () => {
  const { discord, channelId } = twin
  await discord.channel(channelId).user(TEST_USER_ID).sendMessage({ content: 'Loop it repeat-loop-marker' })
  const thread = await discord.channel(channelId).waitForThread({ timeout: 8_000 })
  await waitForFooter({ discord, threadId: thread.id })

  expect(await discord.thread(thread.id).text()).toMatchInlineSnapshot(`
    "--- from: user (tommy)
    Loop it repeat-loop-marker
    --- from: assistant (TestBot)
    -# *using deterministic-provider/deterministic-v2 ⋅ build*
    -#  ⨯  shell _Tool loop guard: the same shell call with the same input was already made twice in a row in this session and was blocked. Do not repeat it. If you ar…_

    Stopped after the guard blocked the third call.
    -# *main ⋅ Ns ⋅ N% ⋅ deterministic-v2*"
  `)

  // The deny text is in the prompt the model answered last: the tool result
  // of the third call failed with the guard error.
  const last = server.model.requests.at(-1)
  expect(last?.latestUserText).toContain('repeat-loop-marker')
  expect(last?.raw).toContain('Tool loop guard: the same shell call')
})

test('after a deny the session still accepts a fresh call', async () => {
  const { discord, channelId } = twin
  const thread = await discord.channel(channelId).waitForThread({ timeout: 8_000 })
  await discord.thread(thread.id).user(TEST_USER_ID).sendMessage({ content: 'Once more fresh-call-marker' })
  await waitForFooter({ discord, threadId: thread.id, count: 2 })
  expect(await discord.thread(thread.id).text()).toMatchInlineSnapshot(`
    "--- from: user (tommy)
    Loop it repeat-loop-marker
    --- from: assistant (TestBot)
    -# *using deterministic-provider/deterministic-v2 ⋅ build*
    -#  ⨯  shell _Tool loop guard: the same shell call with the same input was already made twice in a row in this session and was blocked. Do not repeat it. If you ar…_

    Stopped after the guard blocked the third call.
    -# *main ⋅ Ns ⋅ N% ⋅ deterministic-v2*
    --- from: user (tommy)
    Once more fresh-call-marker
    --- from: assistant (TestBot)
    -# ┣ shell _After_

    Fresh calls still work after a deny.
    -# *main ⋅ Ns ⋅ N% ⋅ deterministic-v2*"
  `)
})
