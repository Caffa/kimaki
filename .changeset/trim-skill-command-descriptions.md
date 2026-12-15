---
'kimaki': patch
---

Skill, agent and command shortcut descriptions no longer end in a trailing space when the 100-character Discord limit cuts right after a word. Discord trims that space, so every registration pass saw a phantom change and re-edited the same commands forever, spamming "editing <skill>-skill in <guild>: 429" warnings and burning the guild command rate-limit bucket. The diff now converges and the churn stops.
