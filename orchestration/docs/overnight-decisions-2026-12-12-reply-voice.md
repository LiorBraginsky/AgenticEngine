# Decisions 2026-12-12: reply voice language, voice failing mid-sentence

Lane light, chosen by the agent (daemon voice session + voice worker; no overlay or wire change).

- Reply language "auto": the voice follows the text of the reply, sentence by sentence
  (`sentenceLang`). A sentence with any letters outside Latin is judged by those alone, so
  English words in a Ukrainian or Russian sentence never switch the voice; a sentence in Latin
  only gets the English voice. Script-level rule, no language is special-cased. Its cost: an
  English sentence quoting a Cyrillic word is read by the Cyrillic voice. The first language
  heard no longer fixes the voice for the session. A fixed reply language is unchanged. The old
  test "both auto → the user's language" asserted the reported bug (English voice for a
  Ukrainian reply) and now asserts the reply's language.
- The user's language (STT nudge, `spokenLang`) is the last turn heard; the reply to a turn, in
  the same script, corrects it; another script or an announcement does not.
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

## Follow-up: worker exit reason, log noise, "spoke" at first audio

- The log says why the voice worker went away: stopped by the daemon (idle, daemon stopping) or
  exited on its own (exit code, signal). The restart seen at 13:22Z on 2026-12-12 is not
  explained yet; the next one will be.
- The worker hides its libraries' chatter (progress bars, HTTP request lines, warnings, among
  them phonemizer's "words count mismatch"); its own lines and library errors stay;
  `AGENTIC_VOICE_DEBUG=1` shows everything.
- `turns.log`: "spoke" is written at a voice's first audio; a reply whose speech fails gets a
  warning line instead. Entry shapes unchanged.
- Not changed: interim captions re-transcribe the utterance so far once per second (about 2 s of
  STT work for 10 s of speech, never two at once, capped at 15 s). Spacing them out makes
  captions lag; a real fix is streaming STT. Left for Lior to decide.
- Unproven on macOS. Lior to check: `daemon.log` after a voice conversation has no progress bars,
  "HTTP Request", max_length or SyntaxWarning lines, and still shows "loaded <model> in N s".
