---
'kimaki': patch
---

Orchestrator agent shortcuts no longer register globally while every guild already has them, so the command picker no longer shows each shortcut twice. They join the global commands only while a guild's own shortcuts are missing because the daily create budget blocked their creates, and leave the globals again as soon as the guild's list is complete or the guild leaves.
