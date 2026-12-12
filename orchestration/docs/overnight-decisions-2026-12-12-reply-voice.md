# Decisions 2026-12-12: reply voice language, voice failing mid-sentence

Lane light, chosen by the agent (daemon voice session + voice worker; no overlay or wire change).

- Reply language "auto": the voice follows the text of the reply, sentence by sentence
  (`langForText`), with the conversation's current language (last turn heard or reply spoken) as
  the tie-break. The first language heard no longer fixes the voice for the session. A fixed reply
  language is unchanged. The old test "both auto → the user's language" asserted the reported bug
  (English voice for a Ukrainian reply) and now asserts the reply's language.
- STT without language id (Parakeet) guesses with the same rule and tie-break (`lang_for_text`).
- Each STT/TTS model is loaded and driven on one thread of its own. Cause of the qwen3-tts-ru
  `RuntimeError`, by reasoning and a reproduction of the MLX mechanism on Linux, not on the Mac:
  MLX refuses to evaluate a lazy array on another thread ("There is no Stream(gpu, 0) in current
  thread"); a streaming voice keeps such state between chunks and `asyncio.to_thread` moved each
  chunk to any pool thread.
- A voice that still fails while speaking: macOS `say` reads that sentence from its start and
  speaks that language until the worker restarts or another voice is chosen (worker `warning`
  event, shown in the turn trace). Without `say` the error is reported as before.
- Unproven on macOS. Lior to check: in one voice conversation switch uk → en → ru → uk, each reply
  is spoken by that language's voice (`turns.log`: holos-uk / kokoro-en / qwen3-tts-ru); the
  Russian reply is heard to the end with no red error; if `daemon.log` still shows
  "tts qwen3-tts-ru failed", the reply is read by the system voice and the log line is wanted.
