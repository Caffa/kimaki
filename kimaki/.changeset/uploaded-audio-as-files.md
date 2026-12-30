---
'kimaki': minor
---

Uploaded audio attachments (mp3, m4a, wav, ogg and other audio files that are not Discord voice messages) are no longer intercepted by the transcription pipeline. They flow through the normal attachment path: the file is saved locally and the agent gets its path in the `<attachments>` block, so it can process the audio itself (for example with a local transcription) when the user asks. Real Discord voice messages (the ones recorded in Discord, carrying the voice-message flag and waveform) keep transcription and routing unchanged. Audio files over 20 MB reach the agent as a path only, like every other oversized attachment.
