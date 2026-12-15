// Dynamic slash command names: Discord allows lowercase [a-z0-9-] names of
// at most 32 chars and 100 commands per guild.

import { afterEach, expect, test, vi } from 'vitest'
import type { RESTPostAPIChatInputApplicationCommandsJSONBody } from 'discord.js'

import type { Bot } from './bot.ts'
import { attachCommandIds, buildCommands, buildGlobalEssentials, budgetRetryMs, createInteractionRegistry, diffCommands, registerSlashCommands } from './slash-commands.ts'
import type { LiveCommand, LiveOption } from './slash-commands.ts'

test('catalog names are sanitized, keep their suffix, skip collisions and MCP prompts, and stop at the dynamic cap', () => {
  const fixed = createInteractionRegistry().definitions
  const catalog = {
    agents: [
      { id: 'gpt5.4', name: 'GPT 5.4', mode: 'primary', hidden: false },
      { id: 'explore', name: 'Explore', mode: 'subagent', hidden: false },
      { id: 'secret', name: 'Secret', mode: 'primary', hidden: true },
    ],
    commands: [
      { name: 'init' },
      // MCP prompt: no slash command.
      { name: 'github:create-pull-request' },
      { name: 'a-very-long-command-name-that-goes-on-and-on' },
      // Sanitizes to the same Discord name as the one before: the first in name order wins (uppercase sorts first).
      { name: 'A_VERY_LONG_COMMAND_NAME_THAT_GOES_ON_AND_ON' },
      { name: 'queue' },
    ],
    skills: Array.from({ length: 90 }, (_, index) => ({ id: `skill-${index}` })),
  }
  const { commands, dynamic } = buildCommands({ fixed, catalog })
  // OpenCode's list order does not change which commands fit.
  const reversed = buildCommands({
    fixed,
    catalog: { agents: catalog.agents.toReversed(), commands: catalog.commands.toReversed(), skills: catalog.skills.toReversed() },
  })
  expect(reversed.commands).toEqual(commands)
  const names = commands.map((command) => command.name)
  expect(names.length).toBe(82)
  expect(names.filter((name) => !name.startsWith('skill-'))).toMatchInlineSnapshot(`
    [
      "cwd",
      "new-worktree",
      "worktrees",
      "merge-worktree",
      "login",
      "accounts",
      "transcription-key",
      "new-session",
      "resume",
      "fork",
      "fork-subagent",
      "btw",
      "abort",
      "reset-coordinator",
      "queue",
      "clear-queue",
      "queue-command",
      "compact",
      "undo",
      "redo",
      "diff",
      "context-usage",
      "session-id",
      "agent",
      "model",
      "model-variant",
      "verbosity",
      "toggle-coordinator",
      "mcp",
      "routines",
      "command",
      "skill",
      "gpt5-4-agent",
      "a-very-long-command-name-tha-cmd",
      "queue-cmd",
    ]
  `)
  expect(names.every((name) => /^[a-z0-9-]{1,32}$/.test(name))).toBe(true)
  expect(Object.fromEntries([...dynamic].filter(([name]) => !name.startsWith('skill-')))).toMatchInlineSnapshot(`
    {
      "a-very-long-command-name-tha-cmd": {
        "kind": "command",
        "name": "A_VERY_LONG_COMMAND_NAME_THAT_GOES_ON_AND_ON",
      },
      "gpt5-4-agent": {
        "kind": "agent",
        "name": "gpt5.4",
      },
      "queue-cmd": {
        "kind": "command",
        "name": "queue",
      },
    }
  `)
  expect(dynamic.has(names[names.length - 1]!)).toBe(true)
})

test('local fork: only agents matching the shortcut filter are registered', () => {
  const fixed = createInteractionRegistry().definitions
  const catalog = {
    agents: [
      { id: 'norm-orchestrator', name: 'Norm', mode: 'primary', hidden: false },
      { id: 'build', name: 'Orchestrator Helper', mode: 'primary', hidden: false },
      { id: 'blueprint-keeper', name: 'Keeper', mode: 'primary', hidden: false },
      { id: 'secret-orchestrator', name: 'Secret', mode: 'primary', hidden: true },
    ],
    commands: [],
    skills: [],
  }
  const { commands } = buildCommands({ fixed, catalog, agentShortcutFilter: 'orchestrator' })
  const names = commands.map((command) => command.name)
  expect(names).toContain('norm-orchestrator-agent')
  // The agent name matches even when the id does not.
  expect(names).toContain('build-agent')
  expect(names).not.toContain('blueprint-keeper-agent')
  // Hidden agents never register, filter or not.
  expect(names).not.toContain('secret-orchestrator-agent')
  // No filter registers everything.
  const all = buildCommands({ fixed, catalog })
  expect(all.commands.map((command) => command.name)).toContain('blueprint-keeper-agent')
})

test('attachCommandIds: name match adds id, no match leaves no id', () => {
  const commands = [{ name: 'agent', description: 'a' }, { name: 'model', description: 'm' }, { name: 'new-cmd', description: 'n' }]
  const liveByName = new Map([['agent', '123'], ['model', '456']])
  const withIds = attachCommandIds(commands, liveByName)
  expect(withIds).toEqual([
    { name: 'agent', description: 'a', id: '123' },
    { name: 'model', description: 'm', id: '456' },
    { name: 'new-cmd', description: 'n' },
  ])
  // Empty live map: no ids attached.
  expect(attachCommandIds(commands, new Map())).toEqual(commands)
})

// Live fixtures as plain objects, like the discord.js ApplicationCommand
// instances the real registerGuild fetch satisfies structurally.
function live(name: string, options: LiveOption[]): LiveCommand {
  return { id: `id-${name}`, name, description: `${name} description`, options }
}

test('diffCommands: an empty live list creates everything', () => {
  const wanted = [{ name: 'agent', description: 'Ask anything' }, { name: 'model', description: 'Pick a model' }, { name: 'queue-cmd', description: 'Queue a command' }]
  const plan = diffCommands({ live: [], wanted })
  expect(plan.creates).toEqual(wanted)
  expect(plan.edits).toEqual([])
  expect(plan.deletes).toEqual([])
})

test('diffCommands: identical description and options send nothing', () => {
  const wanted = [{ name: 'x-cmd', description: 'Run /x', options: [{ type: 3, name: 'arguments', description: 'Arguments', required: false }] }]
  const plan = diffCommands({
    live: [{ ...wanted[0]!, id: '1' }],
    wanted,
  })
  expect(plan).toEqual({ creates: [], edits: [], deletes: [] })
})

test('diffCommands: a changed description edits in place with the live id', () => {
  const wanted = [{ name: 'model', description: 'new' }]
  const plan = diffCommands({ live: [{ id: 'id-model', name: 'model', description: 'old', options: [] }], wanted })
  expect(plan.edits).toEqual([{ id: 'id-model', body: wanted[0] }])
  expect(plan.creates).toEqual([])
  expect(plan.deletes).toEqual([])
})

test('diffCommands: live names that are not wanted are deleted', () => {
  const liveCommands = [live('old-skill', []), live('kept-cmd', [])]
  const wanted = [{ name: 'kept-cmd', description: 'kept-cmd description' }]
  const plan = diffCommands({ live: liveCommands, wanted })
  expect(plan.deletes).toEqual(['id-old-skill'])
  expect(plan.creates).toEqual([])
  expect(plan.edits).toEqual([])
})

// Compares: description + per option, in order — name, type, description,
// required, autocomplete, choices, min/max value and length bounds.
test('diffCommands: option shape changes edit; unchanged and normalized shapes do not', () => {
  // camelCase on live (how discord.js patches) aliases the snake_case bounds
  // of the wanted REST JSON: max_length 6000 equals maxLength 6000.
  const liveCommands = [
    live('merge-worktree', [{ type: 3, name: 'strategy', description: 'Merge strategy', required: false, choices: [{ name: 'Rebase', value: 'rebase' }, { name: 'Squash', value: 'squash' }] }]),
    live('btw', [{ type: 3, name: 'files', description: 'Files', required: false, maxLength: 6000 }]),
    live('new-session', [{ type: 3, name: 'with', description: 'With whom', required: false, autocomplete: true }]),
  ]
  const wanted = [
    { name: 'merge-worktree', description: 'merge-worktree description', options: [{ type: 3, name: 'strategy', description: 'Merge strategy', required: false, choices: [{ name: 'Rebase', value: 'rebase' }, { name: 'Squash', value: 'squash' }] }] },
    { name: 'btw', description: 'btw description', options: [{ type: 3, name: 'files', description: 'Files', required: false, max_length: 6000 }] },
    { name: 'new-session', description: 'new-session description', options: [{ type: 3, name: 'with', description: 'With whom', required: false, autocomplete: true }] },
  ]
  expect(diffCommands({ live: liveCommands, wanted })).toEqual({ creates: [], edits: [], deletes: [] })
  // Absent and false compare equal for required (falsy normalization).
  const normalized = diffCommands({
    live: [{ id: '6', name: 'a', description: 'a', options: [{ type: 3, name: 'x', description: 'x', required: false }] }],
    wanted: [{ name: 'a', description: 'a', options: [{ type: 3, name: 'x', description: 'x' }] }],
  })
  expect(normalized).toEqual({ creates: [], edits: [], deletes: [] })
  // A changed choice value, a different bound, and a changed option count
  // (added option) each edit in place — with the live id.
  const changed = [
    { name: 'merge-worktree', description: 'merge-worktree description', options: [{ type: 3, name: 'strategy', description: 'Merge strategy', required: false, choices: [{ name: 'Rebase', value: 'rebase' }, { name: 'Squash', value: 'svelte' }] }] },
    { name: 'btw', description: 'btw description', options: [{ type: 3, name: 'files', description: 'Files', required: false, max_length: 4000 }] },
    { name: 'new-session', description: 'new-session description', options: [{ type: 3, name: 'with', description: 'With whom', required: true }, { type: 3, name: 'extra', description: 'Extra', required: false }] },
  ]
  const plan = diffCommands({ live: liveCommands, wanted: changed })
  expect(plan.edits).toEqual([
    { id: 'id-merge-worktree', body: changed[0] },
    { id: 'id-btw', body: changed[1] },
    { id: 'id-new-session', body: changed[2] },
  ])
  expect(plan.creates).toEqual([])
  expect(plan.deletes).toEqual([])
})

// The whole built list matches its own live copy — the unchanged-restart path
// with the fork's real option shapes (bounds, choices, autocomplete).
test('diffCommands: the built command list matches its own live copy', () => {
  const fixed = createInteractionRegistry().definitions
  const catalog = {
    agents: [{ id: 'orchestrator', name: 'Orchestrator', mode: 'primary', hidden: false }],
    commands: [{ name: 'hello', description: 'Say hello' }],
    skills: [],
  }
  const { commands } = buildCommands({ fixed, catalog, agentShortcutFilter: 'orchestrator' })
  // The REST JSON bounds become the camelCase fields discord.js patches.
  type OptionJson = { type: number; name: string; description: string; required?: boolean; autocomplete?: boolean; choices?: { name: string; value: string | number }[]; min_value?: number; max_value?: number; min_length?: number; max_length?: number }
  const toLive = (option: OptionJson): LiveOption => ({
    type: option.type,
    name: option.name,
    description: option.description,
    required: option.required ?? false,
    autocomplete: option.autocomplete,
    choices: option.choices,
    minValue: option.min_value,
    maxValue: option.max_value,
    minLength: option.min_length,
    maxLength: option.max_length,
  })
  const liveCommands: LiveCommand[] = commands.map((command) => ({
    id: `id-${command.name}`,
    name: command.name,
    description: command.description,
    options: (command.options ?? []).map(toLive),
  }))
  expect(diffCommands({ live: liveCommands, wanted: commands })).toEqual({ creates: [], edits: [], deletes: [] })
})

test('buildCommands: a description cut after a space does not keep a trailing space', () => {
  const fixed = createInteractionRegistry().definitions
  const longDescription = 'x'.repeat(99) + ' ' + 'y'.repeat(20)
  const catalog = { agents: [], commands: [], skills: [{ id: 'pdf-reading', description: longDescription }] }
  const { commands } = buildCommands({ fixed, catalog })
  const cmd = commands.find((command) => command.name === 'pdf-reading-skill')
  expect(cmd).toBeDefined()
  // Discord trims trailing whitespace; the built description must already be.
  expect(cmd!.description).toBe('x'.repeat(99))
})

test('diffCommands: a live description trimmed by Discord produces no edit', () => {
  const fixed = createInteractionRegistry().definitions
  const longDescription = 'x'.repeat(99) + ' ' + 'y'.repeat(20)
  const catalog = { agents: [], commands: [], skills: [{ id: 'pdf-reading', description: longDescription }] }
  const { commands } = buildCommands({ fixed, catalog })
  const target = commands.find((command) => command.name === 'pdf-reading-skill')!
  // Discord stores the description with its trailing space trimmed.
  const liveDescription = target.description.trimEnd() // simulates Discord trimming stored description
  // Live copy as discord.js would return it, with camelCase option fields.
  type OptionJson = { type: number; name: string; description: string; required?: boolean; autocomplete?: boolean; choices?: { name: string; value: string | number }[]; min_value?: number; max_value?: number; min_length?: number; max_length?: number }
  const toLive = (option: OptionJson): LiveOption => ({
    type: option.type,
    name: option.name,
    description: option.description,
    required: option.required ?? false,
    autocomplete: option.autocomplete,
    choices: option.choices,
    minValue: option.min_value,
    maxValue: option.max_value,
    minLength: option.min_length,
    maxLength: option.max_length,
  })
  const liveCommands: LiveCommand[] = commands.map((command) => ({
    id: `id-${command.name}`,
    name: command.name,
    description: command.name === target.name ? liveDescription : command.description,
    options: (command.options ?? []).map(toLive),
  }))
  // Pre-fix, the wanted description ended in a space that Discord trimmed,
  // so the live (trimmed) value never matched. After the fix both agree.
  expect(diffCommands({ live: liveCommands, wanted: commands })).toEqual({ creates: [], edits: [], deletes: [] })
})

test('global essentials: agent, model, queue plus orchestrator shortcuts, respects filter', () => {
  const fixed = createInteractionRegistry().definitions
  const catalog = {
    agents: [
      { id: 'orchestrator', name: 'Orchestrator', mode: 'primary', hidden: false },
      { id: 'build-orchestrator', name: 'Build', mode: 'primary', hidden: false },
      { id: 'other', name: 'Other', mode: 'primary', hidden: false },
    ],
    commands: [{ name: 'init' }, { name: 'test' }],
    skills: [{ id: 'debug' }],
  }
  const { commands, dynamic } = buildGlobalEssentials({ fixed, catalog, agentShortcutFilter: 'orchestrator' })
  const names = commands.map((command) => command.name)
  // Fixed essentials.
  expect(names).toContain('agent')
  expect(names).toContain('model')
  expect(names).toContain('queue')
  // Orchestrator agent shortcuts.
  expect(names).toContain('orchestrator-agent')
  expect(names).toContain('build-orchestrator-agent')
  // Non-matching agent filtered out.
  expect(names).not.toContain('other-agent')
  // No command or skill shortcuts in globals.
  expect(names).not.toContain('init-cmd')
  expect(names).not.toContain('test-cmd')
  expect(names).not.toContain('debug-skill')
  // Dynamic map has the agent shortcuts.
  expect(dynamic.has('orchestrator-agent')).toBe(true)
  expect(dynamic.has('build-orchestrator-agent')).toBe(true)
  // Stable: same catalog produces the same list.
  const again = buildGlobalEssentials({ fixed, catalog, agentShortcutFilter: 'orchestrator' })
  expect(again.commands).toEqual(commands)
})

test('budgetRetryMs: ignores sub-hour retry_after on a saturated budget, ladder doubles capped at 6h', () => {
  // Discord's short retry_after is not the budget free-time: the ladder paces re-probes.
  expect(budgetRetryMs(120_000, 0)).toBe(3_600_000)
  expect(budgetRetryMs(120_000, 3)).toBe(21_600_000)
  // A genuinely long retry_after is honored verbatim.
  expect(budgetRetryMs(3_600_001, 0)).toBe(3_600_001)
  // Exactly 1h is not trusted either (the threshold is strict).
  expect(budgetRetryMs(3_600_000, 3)).toBe(21_600_000)
  // Fallback: 1h, doubling, capped at 6h.
  expect(budgetRetryMs(null, 0)).toBe(3_600_000)
  expect(budgetRetryMs(null, 1)).toBe(7_200_000)
  expect(budgetRetryMs(null, 2)).toBe(14_400_000)
  expect(budgetRetryMs(null, 3)).toBe(21_600_000)
  expect(budgetRetryMs(null, 4)).toBe(21_600_000)
  // Past the cap the ladder stays flat: the counter never resets in here, only in the caller.
  expect(budgetRetryMs(null, 5)).toBe(21_600_000)
  // undefined treated as absent.
  expect(budgetRetryMs(undefined, 0)).toBe(3_600_000)
  // 0 is falsy: treated as absent (no retry_after).
  expect(budgetRetryMs(0, 0)).toBe(3_600_000)
})

// --- registerSlashCommands against a fake Discord REST: how the global
// agent shortcut fallback tracks the guild daily-create budget (30034).
// The reads (guild and global command lists) are answered from memory, and
// the writes go through a stubbed global fetch that mutates that memory, so
// a pass sees the list its earlier writes produced. The first guild create
// parks on a gate: the writes after it (the fallback PUT) are observed
// deterministically, and a dirty or closed flag set before releasing makes
// the pass skip its chunked budget-ladder wait (timers/promises sleeps are
// not faked, so tests avoid that wait entirely).

type OptionJson = { type: number; name: string; description: string; required?: boolean; autocomplete?: boolean; choices?: { name: string; value: string | number }[]; min_value?: number; max_value?: number; min_length?: number; max_length?: number }
// A recorded write body: the global PUT sends an array, the guild writes a single command.
type RestBody = { id?: string; name: string; description?: string }
type RestRequest = { method: string; url: string; body: RestBody | RestBody[] | null }

function response(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, headers: new Headers(), json: async () => body } as Response
}

const budgetResponse = (): Response =>
  response(429, { code: 30034, message: 'The application used too many application commands', retry_after: 300 })

// One orchestrator agent (matches the default KIMAKI_AGENT_SHORTCUT_FILTER)
// and one plain command: the guild wanted list is the fixed commands plus
// orchestrator-agent and hello-cmd.
const testCatalog = {
  agents: [{ id: 'orchestrator', name: 'Orchestrator', mode: 'primary', hidden: false }],
  commands: [{ name: 'hello', description: 'Say hello' }],
  skills: [],
}

function wantedCommands(): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  return buildCommands({ fixed: createInteractionRegistry().definitions, catalog: testCatalog, agentShortcutFilter: 'orchestrator' }).commands
}

// Live copies of wanted commands, as discord.js would return them, so a
// guild holding them diffs empty.
function asLive(commands: readonly RESTPostAPIChatInputApplicationCommandsJSONBody[]): LiveCommand[] {
  const toLive = (option: OptionJson): LiveOption => ({
    type: option.type,
    name: option.name,
    description: option.description,
    required: option.required ?? false,
    autocomplete: option.autocomplete,
    choices: option.choices,
    minValue: option.min_value,
    maxValue: option.max_value,
    minLength: option.min_length,
    maxLength: option.max_length,
  })
  return commands.map((command) => ({
    id: `live-${command.name}`,
    name: command.name,
    description: command.description,
    options: (command.options ?? []).map(toLive),
  }))
}

// The bot surface registerSlashCommands touches: an OpenCode client
// answering testCatalog and a Discord client whose command lists live in
// memory. Writes mutate the memory like the real API (a guild create adds
// the command, the global bulk overwrite replaces the global list).
function makeFakeBot({
  guildIds,
  guildLive,
  guildCreate,
  catalogGate,
}: {
  guildIds: string[]
  guildLive: ReadonlyMap<string, LiveCommand[]>
  guildCreate: () => Response | Promise<Response>
  // Parks the second catalog read (a queued pass, before its guild loop) so
  // the test can change Discord state in between.
  catalogGate?: ReturnType<typeof gate>
}) {
  const requests: RestRequest[] = []
  const globalLive = new Map<string, LiveCommand>()
  const guildMaps = new Map([...guildLive].map(([guildId, commands]) => [guildId, new Map(commands.map((command) => [command.id, command]))]))
  const fetchMock = vi.fn(async (url: string | URL, init?: { method?: string; body?: string }): Promise<Response> => {
    const method = init?.method ?? 'GET'
    const urlText = String(url)
    const body = init?.body ? (JSON.parse(init.body) as RestBody | RestBody[]) : null
    requests.push({ method, url: urlText, body })
    const guildMatch = urlText.match(/\/applications\/[^/]+\/guilds\/([^/]+)\/commands/)
    if (guildMatch) {
      const commands = guildMaps.get(guildMatch[1]!) ?? new Map<string, LiveCommand>()
      if (method === 'POST') {
        const outcome = await guildCreate()
        const create = Array.isArray(body) ? body[0] : body
        if (outcome.ok && create) {
          commands.set(`guild-${create.name}`, { id: `guild-${create.name}`, name: create.name, description: create.description ?? '', options: [] })
        }
        return outcome
      }
      return response(200, {})
    }
    if (method === 'PUT') {
      // Global bulk overwrite: the sent list replaces the global list.
      globalLive.clear()
      for (const command of Array.isArray(body) ? body : []) {
        globalLive.set(command.name, { id: command.id ?? `global-${command.name}`, name: command.name, description: command.description ?? '', options: [] })
      }
    }
    return response(200, {})
  })
  vi.stubGlobal('fetch', fetchMock)
  const guildCache = new Map(guildIds.map((id) => [id, { id }]))
  const discord = {
    token: 'token',
    application: {
      id: 'app-1',
      commands: {
        fetch: async (options?: { guildId?: string }) => (options?.guildId ? (guildMaps.get(options.guildId) ?? new Map<string, LiveCommand>()) : globalLive),
      },
    },
    guilds: { cache: guildCache },
    on: () => undefined,
  }
  const opencode = {
    subscribe: () => () => undefined,
    endpoint: {
      client: {
        integration: { list: async () => ({ data: [] }) },
        model: { default: async () => ({}) },
        agent: { list: async () => ({ data: [...testCatalog.agents] }) },
        command: { list: async () => ({ data: [...testCatalog.commands] }) },
        skill: { list: async () => ({ data: [] }) },
      },
    },
  }
  let catalogReads = 0
  const features = {
    waitForPlugin: async () => {
      catalogReads++
      if (catalogReads >= 2 && catalogGate) {
        catalogGate.arrive()
        await catalogGate.wait()
      }
      return {}
    },
  }
  const bot = { discord, opencode, features } as unknown as Bot
  return {
    bot,
    requests,
    // Replaces a guild's live list (the recovery: its creates landed elsewhere).
    setGuildLive: (guildId: string, commands: LiveCommand[]) => {
      guildMaps.set(guildId, new Map(commands.map((command) => [command.id, command])))
    },
    // A guild leaving between passes (the prune path).
    removeGuild: (guildId: string) => void guildCache.delete(guildId),
  }
}

const globalPuts = (requests: RestRequest[]): RestBody[][] =>
  requests.filter((request) => request.method === 'PUT').map((request) => (Array.isArray(request.body) ? request.body : []))
const guildPostNames = (requests: RestRequest[]): Array<string | undefined> =>
  requests.filter((request) => request.method === 'POST').map((request) => (Array.isArray(request.body) ? request.body[0] : request.body)?.name)

// Parks the pass inside the first guild create until released: after the
// gate the pass runs to its end in one go, and a dirty or closed flag set
// before releasing keeps it off the chunked budget-ladder wait.
function gatedBudgetCreate() {
  const park = gate()
  return {
    guildCreate: (): Promise<Response> => {
      park.arrive()
      return park.wait().then(() => budgetResponse())
    },
    entered: park.arrived,
    release: park.release,
  }
}

// A one-shot gate: the caller awaits `arrived`, changes what the parked code
// will see, then calls release to let it through.
function gate() {
  let release: (() => void) | null = null
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  let arrive: (() => void) | null = null
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve
  })
  return { arrived, release: () => release!(), wait: () => released, arrive: () => arrive!() }
}

function startRegistration(bot: Bot) {
  return registerSlashCommands(bot, createInteractionRegistry(), { globalDirectory: '/global', apiBase: 'https://discord.example/api', globalCommands: true })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

test('healthy guild: the globals stay essentials-only, no duplicate agent shortcuts', async () => {
  const { bot, requests } = makeFakeBot({
    guildIds: ['guild-1'],
    guildLive: new Map([['guild-1', asLive(wantedCommands())]]),
    guildCreate: () => response(200, {}),
  })
  const commands = startRegistration(bot)
  await commands.registerAll()
  await commands.stop()
  // One global PUT: the fixed essentials only; the guild already shows the shortcuts.
  const puts = globalPuts(requests)
  expect(puts).toHaveLength(1)
  expect(puts[0]!.map((command) => command.name).sort()).toEqual(['agent', 'model', 'queue'])
  // The guild is content-complete: no create attempts at all.
  expect(guildPostNames(requests)).toEqual([])
})

test('guild budget-blocked with its agent shortcut missing: a follow-up global PUT registers the fallback', async () => {
  const blocked = gatedBudgetCreate()
  const { bot, requests } = makeFakeBot({
    guildIds: ['guild-1'],
    guildLive: new Map([['guild-1', []]]),
    guildCreate: blocked.guildCreate,
  })
  const commands = startRegistration(bot)
  commands.registerAll()
  await blocked.entered
  // Before the guild creates: only the essentials are global.
  expect(globalPuts(requests)).toHaveLength(1)
  // Stopping while parked skips the budget-ladder wait; the pass still
  // finishes its current work first.
  const stopped = commands.stop()
  blocked.release()
  await stopped
  // The same pass registered the fallback globals: essentials plus the
  // missing shortcut; command shortcuts stay guild-only.
  const puts = globalPuts(requests)
  expect(puts).toHaveLength(2)
  expect(puts[1]!.map((command) => command.name).sort()).toEqual(['agent', 'model', 'orchestrator-agent', 'queue'])
  // One guild create was attempted and answered 429 (30034).
  expect(guildPostNames(requests)).toHaveLength(1)
})

test('guild budget-blocked on non-agent commands only: no fallback in the globals', async () => {
  const blocked = gatedBudgetCreate()
  // Everything present except the -cmd shortcut: the only blocked create is
  // not an agent shortcut, so the globals stay essentials-only.
  const live = asLive(wantedCommands().filter((command) => !command.name.endsWith('-cmd')))
  const { bot, requests } = makeFakeBot({
    guildIds: ['guild-1'],
    guildLive: new Map([['guild-1', live]]),
    guildCreate: blocked.guildCreate,
  })
  const commands = startRegistration(bot)
  commands.registerAll()
  await blocked.entered
  const stopped = commands.stop()
  blocked.release()
  await stopped
  // The single blocked create is the plain command shortcut.
  expect(guildPostNames(requests)).toEqual(['hello-cmd'])
  // One global PUT (the pass start): no fallback followed it.
  const puts = globalPuts(requests)
  expect(puts).toHaveLength(1)
  expect(puts[0]!.map((command) => command.name).sort()).toEqual(['agent', 'model', 'queue'])
})

test('guild recovers: a follow-up global PUT removes the fallback again', async () => {
  const blocked = gatedBudgetCreate()
  const state = makeFakeBot({
    guildIds: ['guild-1'],
    guildLive: new Map([['guild-1', []]]),
    guildCreate: blocked.guildCreate,
  })
  const commands = startRegistration(state.bot)
  const pass = commands.registerAll()
  await blocked.entered
  // Essentials only so far; the fallback lands after the blocked create.
  expect(globalPuts(state.requests)).toHaveLength(1)
  // The guild's list is complete again (its creates landed elsewhere); the
  // queued second pass sees an empty diff and drops the fallback.
  state.setGuildLive('guild-1', asLive(wantedCommands()))
  // Dirty: the parked pass skips its ladder wait and runs another pass.
  commands.registerAll()
  blocked.release()
  await pass
  await commands.stop()
  const puts = globalPuts(state.requests)
  expect(puts).toHaveLength(3)
  // Pass 1 added the fallback; pass 2 (the recovered guild) removed it.
  expect(puts[1]!.map((command) => command.name).sort()).toEqual(['agent', 'model', 'orchestrator-agent', 'queue'])
  expect(puts[2]!.map((command) => command.name).sort()).toEqual(['agent', 'model', 'queue'])
  // The recovery pass sent no guild creates: the diff was empty.
  expect(guildPostNames(state.requests)).toHaveLength(1)
})

test('a blocked guild that leaves the bot does not keep the fallback', async () => {
  const blocked = gatedBudgetCreate()
  // The queued second pass parks on its catalog read: the guild leaves while
  // it is parked, after pass 1's own prune saw it still present.
  const secondRead = gate()
  const state = makeFakeBot({
    guildIds: ['guild-1'],
    guildLive: new Map([['guild-1', []]]),
    guildCreate: blocked.guildCreate,
    catalogGate: secondRead,
  })
  const commands = startRegistration(state.bot)
  const pass = commands.registerAll()
  await blocked.entered
  // Dirty: the parked pass skips its ladder wait and runs another pass.
  commands.registerAll()
  blocked.release()
  await secondRead.arrived
  // The guild is gone before it could recover: the prune must drop the
  // fallback even without a clean 'ok' pass.
  state.removeGuild('guild-1')
  secondRead.release()
  await pass
  await commands.stop()
  const puts = globalPuts(state.requests)
  expect(puts).toHaveLength(3)
  // Pass 1 added the fallback; pass 2 (the pruned guild) removed it.
  expect(puts[1]!.map((command) => command.name).sort()).toEqual(['agent', 'model', 'orchestrator-agent', 'queue'])
  expect(puts[2]!.map((command) => command.name).sort()).toEqual(['agent', 'model', 'queue'])
})
