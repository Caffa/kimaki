---
title: Local fork features to always keep
description: >
  The single reference for Pamela's local fork of kimaki (branch
  kimaki-1.0-port): every local feature, where it lives, its env knobs, and the
  defaults that deliberately differ from upstream. Read before and during every
  upstream merge. A conflict in any listed area resolves toward keeping the fork
  behavior; anything not listed here may be taken from upstream without asking.
---

# Local fork features to always keep

This checkout is a local fork of `remorses/kimaki` (`upstream`), branch `kimaki-1.0-port`. As of 2026-12-21 it carries 49 non-merge local commits on top of merge-base `d2cecd81` (= `kimaki@1.10.0`, 2026-12-03). This document is read **before and during every upstream merge**: when a merge conflict touches a listed area, resolve it toward **keeping the fork feature**. Anything not listed here may be taken from upstream without asking.

`AGENTS.md` ("local fork (Caffa)") summarizes the same features for day-to-day work; this doc is the merge-time checklist with the full list. For V1-fork history (parakeet, vLLM whisper, figlet banner, project dir), see `~/Local-Projects-2026/Local-Code-References/kimaki/` (features 01–09) — historical background only, not the V2 implementation.

## Features

### ASR / voice

| Feature | Where it lives | Integration points (upstream hot files) | Env knobs | Why kept |
| --- | --- | --- | --- | --- |
| Parakeet MLX ASR service + manager | `asr-service/` (`asr_server.py`, `fallback.py`, `requirements.txt`, `test_fallback.py`), `kimaki/src/asr-service-manager.ts` | `kimaki/src/voice.ts`, `kimaki/src/cli/bot.ts`, `kimaki/src/main.ts` | `ASR_SERVICE_URL` (default `http://127.0.0.1:8770`, point at the Mac Studio), `ASR_PROVIDER` (`parakeet` default on Apple Silicon; any other value disables it), `ASR_SERVICE_PATH`, `PARAKEET_MODEL`, `ASR_HOST`, `ASR_PORT` | Free, private, 10x faster local transcription; transcriber slots first in the voice chain |
| Auto-start on Apple Silicon, remote fallthrough | `kimaki/src/asr-service-manager.ts`, `kimaki/src/cli/bot.ts` (`transcriptionBaseUrls: { parakeet }`, `asrAutoStart`) | `kimaki/src/main.ts`, `kimaki/src/voice.ts` | (same as above) | Local URL down → spawn service; remote `ASR_SERVICE_URL` down → fall through to cloud instead of spawning locally; tests keep auto-start off; probe ignores 404 squatters |
| Whisper fallback: English then Chinese, confident result wins | `asr-service/fallback.py`, `asr-service/asr_server.py` | `asr-service/test_fallback.py` | `ASR_FALLBACK_LANGUAGES` (default `en,zh`; `none` = auto-detect), `ASR_FALLBACK_MODEL`, `ASR_PARAKEET_CONFIDENCE_THRESHOLD` (default `0.8`), `ASR_MLX_CACHE_LIMIT` (default 512 MB) | Parakeet v3 returns empty text for Mandarin; one pass per language, score by mean `avg_logprob`, keep best; zh passes get simplified-Mandarin prompt; MLX buffer cache capped + cleared per transcription |
| Parakeet tried before `KIMAKI_WHISPER_URL`; cloud kill switch | `kimaki/src/voice.ts` | `kimaki/src/voice.ts` provider chain | `KIMAKI_DISABLE_CLOUD_TRANSCRIPTION` (`1`/`true`/`yes` drops OpenAI, ChatGPT, Gemini), `KIMAKI_WHISPER_URL`, `KIMAKI_WHISPER_MODEL`, `KIMAKI_WHISPER_API_KEY`, `KIMAKI_WHISPER_TIMEOUT` | Voice never leaves the machine when a local provider answers; empty transcription falls through |
| Failed-voice background retry | `kimaki/src/failed-voice.ts`, `kimaki/src/ingress.ts`, `kimaki/src/main.ts` | `kimaki/src/harness` (`kimaki/src/test/harness.ts`), voice retry flow | (none) | Persists audio + metadata under `<dataDir>/failed-voice`, exponential backoff, startup recovery; retry never re-downloads Discord URLs |

### Slash command registration and shortcuts

| Feature | Where it lives | Integration points (upstream hot files) | Env knobs | Why kept |
| --- | --- | --- | --- | --- |
| Diff-based guild registration (port of upstream `1088155f`, shipped as kimaki 1.8.0) | `kimaki/src/slash-commands.ts` (`diffCommands`, `registerGuild`) | `kimaki/src/main.ts`, `kimaki/src/slash-commands.ts` | (none) | GET live commands (free) → DELETE removes → PATCH edits (unbudgeted) → POST creates capped at first 30034; unchanged catalogs send zero writes; Discord is the source of truth |
| Bounded raw fetch instead of discord.js limiter | `kimaki/src/discord-rest.ts`, `kimaki/src/slash-commands.ts` | `kimaki/src/slash-commands.ts`, `kimaki/src/main.ts` | (none) | discord.js retries 429s for hours; custom fetch parses `retry_after`/30034 with bounded timeouts |
| Trickle past the daily create budget; fast retry while progressing | `kimaki/src/slash-commands.ts` | `kimaki/src/slash-commands.ts` | (none) | Landed creates count as progress and keep the fast cadence; zero-progress passes back off |
| Budget-ladder retries | `kimaki/src/slash-commands.ts` (`budgetRetryMs`) | `kimaki/src/slash-commands.ts` | (none) | 1h doubling to 6h, never reset while blocked; sub-hour `retry_after` ignored; a catalog change wakes it for one probe |
| 404-tolerant deletes, edit-storm guard, description trim | `kimaki/src/slash-commands.ts`, `kimaki/src/catalog-refresh.e2e.test.ts` | `kimaki/src/slash-commands.ts` | (none) | DELETE 404/10063 counts as success; 100-char descriptions `.slice(0, 100).trimEnd()` so Discord's trim cannot cause a phantom edit loop |
| Agent shortcut commands work before the dynamic map knows them | `kimaki/src/slash-commands.ts` (interaction handler derives target from name) | `kimaki/src/slash-commands.ts` | (none) | `/<agent>-agent` resolves from the name prefix, so shortcuts work on the first interaction |
| Global essentials + budget-aware registration | `kimaki/src/slash-commands.ts` (`buildGlobalEssentials`, `registerGlobals`) | `kimaki/src/main.ts`, `kimaki/src/cli/bot.ts`, `kimaki/src/bot.ts` | `--global-commands` / `--no-global-commands` (default on direct Discord, off through gateway-proxy) | Fixed `/agent`, `/model`, `/queue` stay reachable while a guild's budget is blocked; global budget paced by the same ladder |
| Orchestrator-only agent shortcuts | `kimaki/src/slash-commands.ts` (`buildCommands`, `AGENT_SHORTCUT_FILTER`) | `kimaki/src/slash-commands.ts` | `KIMAKI_AGENT_SHORTCUT_FILTER` (default `orchestrator`, empty = all agents; read once at bot start) | Only agents whose id/name match get `/<agent>-agent`; others stay under `/agent`; shrinks catalog churn and create cost; agents sorted first, `DYNAMIC_COMMAND_CAP` = 50 |
| Agent shortcuts guild-only, global fallback only on budget block | `kimaki/src/slash-commands.ts` | `kimaki/src/slash-commands.ts` | (none) | Prevents duplicate shortcuts in the picker; globals carry agent shortcuts only while a guild's creates are 30034-blocked, removed once the guild recovers |
| Routine scheduler starts before command registration | `kimaki/src/main.ts` | `kimaki/src/main.ts` | (none) | Keeps routines firing while Discord registration waits on the budget |

### Local fork basics and other fork fixes

| Feature | Where it lives | Integration points | Env knobs | Why kept |
| --- | --- | --- | --- | --- |
| LOCAL VOICE startup banner | `kimaki/src/banner.ts` | `kimaki/src/main.ts` (stderr) | (none) | Local install visibility |
| `kimaki --default-agent <name>` (and `--no-default-agent`) | `kimaki/src/user-config.ts`, `kimaki/src/cli/bot.ts`, `kimaki/src/bot.ts` | `kimaki/src/main.ts`, `kimaki/src/sessions.ts` (`agentAndModel`) | (none; persisted in `<dataDir>/config.json`) | Bot-level default for new sessions with no route or channel preference; warns and skips when unavailable |
| Default project directory `~/Local-Projects-2026/kimaki` | `kimaki/src/project.ts` (`defaultProjectDirectory`) | `kimaki/src/onboarding.ts` | `KIMAKI_PROJECTS_DIR` overrides; `KIMAKI_VITEST=1` keeps the stock data-dir path | Onboarding default channel lives with the user's other projects; stock fallback when the root is missing |
| `build_reinstall.sh` | repo root `build_reinstall.sh` | — | `KIMAKI_LOCK_PORT` | Stops a running bot, builds and re-links the local fork |
| `kimaki send --echo-plain` | `kimaki/src/sessions.ts`, `kimaki/src/queue.ts`, `kimaki/src/effects.ts`, `kimaki/src/thread-reducer.ts`, `kimaki/src/cli/schedule.ts` | same files + `kimaki/src/lock-routes.ts` | (none) | Plain markdown prompt echo instead of grey subtext (weekly work order) |
| `--notify-only` appends plain messages to any thread | `kimaki/src/prompt.ts`, `kimaki/src/cli/schedule.ts` | `kimaki/src/sessions.ts`, `kimaki/src/lock-routes.ts` | (none) | Routines deliver multi-message reports without a model turn |
| Model switches and fallbacks as subtext in threads | `kimaki/src/thread-reducer.ts` (`session.model.selected`), `kimaki/src/format-parts.ts` | `kimaki/src/thread-reducer.ts` | (none) | Users see model/fallback changes without cluttering text |
| Agent-selection cold-catalog retry | `kimaki/src/sessions.ts` (`agentSelection`, up to 5 attempts 200ms apart), `kimaki/src/agent-selection.test.ts` | `kimaki/src/sessions.ts` | (none) | Fixes "Agent X is not available in this project" when `agent.list` answers before markdown/plugin agents register; was silently dropped in a past merge and restored in `3be003b5` |
| Session-start catalog wait reuse | `kimaki/src/sessions.ts` (`primaryAgents` after `waitForPlugin`) | `kimaki/src/sessions.ts` | (none) | Removes ~700ms first-response stall on cold locations; one list read used for agent selection + instructions |
| Tool loop guard (repeated identical calls, duplicate subagent spawns) | `kimaki/src/plugin/tool-loop-guard.ts`, `kimaki/src/plugin/index.ts` | plugin `tool.execute.before` hook, kimaki sessions only | (none) | 3rd identical call denied, repeated agent+prompt spawn refused, run interrupted after 8 consecutive denies; fails open |

## Defaults deliberately changed from upstream

Merges must not silently "restore" upstream behavior in these spots:

- **Coordinator mode is off by default** (`kimaki/src/bot.ts`, `kimaki/src/cli/bot.ts` `--coordinator` default `false`, `kimaki/src/main.ts`; commit `4dcefa4d`). Channel messages create a thread per message unless `--coordinator` is passed or `/toggle-coordinator` saved a channel choice. Existing channel preferences are preserved.
- **Agent shortcut filter defaults to `orchestrator`** (`AGENT_SHORTCUT_FILTER` in `kimaki/src/slash-commands.ts`, commit `cc9d84ea`), not "all agents". Upstream registers every agent.
- **Default project directory prefers `~/Local-Projects-2026/kimaki`** when `~/Local-Projects-2026` exists (`kimaki/src/project.ts`, commit `cc9d84ea`), not `<dataDir>/projects/kimaki`.
- **Bot-level `--default-agent`** (`kimaki/src/sessions.ts` `agentAndModel`) applies only when no route agent and no channel agent exist. Note: channel agent over OpenCode's default (`channelDefaults` in `sessions.ts`) is **upstream** behavior, not a local change — do not "correct" it.
- **`KIMAKI_DISABLE_CLOUD_TRANSCRIPTION`** can remove every cloud transcription provider; when set and no local provider answers, transcription fails naming the flag rather than asking for API keys (`kimaki/src/voice.ts`, commit `d88254c7`).
- **Slash-command registration is diff-based**, never bulk PUT (commit `40ea805f`, `1a3d3fc1` removed the old retry scaffolding). Upstream bulk-overwrite PUT burned the daily create budget.

## Merge-time rules

1. **Merge release tags, not moving branch tips.** Merge the `kimaki@x.y.z` release tag (for example `git merge kimaki@1.13.0`), not whatever `upstream/main` happens to point at, so the fork records a fixed upstream point. Verify `git merge-base HEAD upstream/<tag>` against this doc's baseline.
2. **Enable rerere.** `git config --get rerere.enabled` must be `true` (already set in this checkout); it replays recorded conflict resolutions across repeated merges.
3. **Never hand-resolve `pnpm-lock.yaml`.** Take one side (`--ours` or `--theirs`), then run `pnpm install --lockfile-only` at the repo root to regenerate a consistent lockfile.
4. **After every merge**, inside `kimaki/`: run `pnpm build` (tsc; also keeps `dist/` current for the OpenCode plugin autostart), then the full suite `pnpm run test --run -u` and inspect snapshot updates in `git diff` (revert snapshot changes that are not upstream wording). Run single files `pnpm run test --run src/<file>.test.ts` while iterating.
5. **Record behavior changes from upstream in the merge commit message** (what was adopted, what was kept from the fork, test deviations), and update `BLUEPRINT.md` + changesets per `AGENTS.md`.
6. **Submodule gitlinks**: if a merge moves `errore`, `gateway-proxy`, `traforo` or `opencode-injection-guard`, commit the pointer update right away, and never bump a gitlink to a SHA missing on the remote.
7. Anything **not** listed in this document may follow upstream without asking; if you find a fork behavior missing from this doc after a merge, add it here.

## References

- `AGENTS.md` — "local fork (Caffa)" section and repo conventions
- `BLUEPRINT.md` — fork history and per-merge log
- `.changeset/local-*.md`, `.changeset/port-diff-command-registration.md`, `.changeset/coordinator-default-off.md`, `.changeset/agent-shortcut-globals-budget-fallback.md`, `.changeset/fix-budget-retry-after-ladder.md`, `.changeset/global-commands-budget-backoff.md`, `.changeset/transcription-disable-cloud-providers.md`, `.changeset/retry-agent-selection-cold-catalog.md`, `.changeset/trim-skill-command-descriptions.md` — user-facing descriptions of fork features
- `~/Local-Projects-2026/Local-Code-References/kimaki/` — V1 fork feature docs and re-application strategy (historical)
