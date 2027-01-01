---
title: Kimaki
one_liner: Discord-based collaborative agent orchestrator that drives OpenCode — channels are projects, threads are sessions.
status: active
updated: 2027-01-01
discord_channel: https://discord.com/channels/1486966847810043924/1502726554852003880
---

## Where it stands

- Active fork of remorses/kimaki (origin: Caffa/kimaki) — Discord-based orchestrator wrapping OpenCode; active work happens on the `local-voice-sync` branch (voice/ASR, thread-index caching, launchd auth).
- kimaki-spawned `opencode serve` boots against the current opencode CLI since commit 2b8f6f85 (2027-01-01): `startSingleServer()` now sends lowercase `--log-level warn` instead of `WARN`.
- Open skew: `kimaki session read` fails against the newer opencode server (@opencode-ai/sdk 1.17.8 vs the server — "Request is not supported by this version of OpenCode Server") and needs a dedicated version-compat pass.

## Log

### 2027-01-01 — Lowercase --log-level so kimaki-spawned `opencode serve` boots

Commit 2b8f6f85 on `local-voice-sync`: the CLI's `startSingleServer()` (cli/src/opencode.ts) hardcoded `--log-level 'WARN'`, which the current opencode CLI rejects (lowercase only), so every kimaki-spawned `opencode serve` exited 1 at startup after five server-start retries. Source and working dist are patched to `'warn'` and verified live — a fresh spawn boots (port 54316) where the same command failed pre-fix.

Next: `kimaki session read` still fails against the current opencode server ("Request is not supported by this version of OpenCode Server" — @opencode-ai/sdk 1.17.8 against the newer server); a dedicated version-compat pass is needed.

https://discord.com/channels/1486966847810043924/1501841938037608509
