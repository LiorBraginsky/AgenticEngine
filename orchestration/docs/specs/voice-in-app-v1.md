---
status: accepted-by-agent (2026-12-09, Lior away; see overnight-decisions-2026-12-09.md)
date: 2026-12-09
lane: heavy (microphone, new loopback endpoint, daemon + overlay shared behaviour)
adr: 0020 (Phase 1 spike result)
---

# Spec: local voice conversation in the app (v1)

## Problem

ADR-0020 chose a local voice tier: Silero VAD + Smart Turn v3 → Parakeet TDT v3 (uk fine-tune) →
brain → a fast voice per reply language (HolosTTS uk, Kokoro en, Qwen3-TTS ru). The spike proved
it in a browser bench (PR #136, never merges). The app itself still has no voice.

## Demo that convinces Lior

Cold start the daemon and overlay on the Mac. Click the mic button (or press the voice hotkey).
The bar shows "listening". Say a sentence in Ukrainian, or mixed Ukrainian and English. The bar
shows "thinking", the answer card appears, and the Engine speaks it in the reply-language voice.
Talk over it: it stops within ~0.3 s and listens. Click mute: the mic stops at once.

## Non-goals (v1)

- Cloud realtime tier, wake word, always-on listening, proactive speech.
- Streaming brain text (the brain reply arrives whole; speech starts after it). Needs a protocol
  change, owned by the core thread.
- Bundling Python into the .app (the daemon is not bundled either yet).
- Russian quality tuning; the Whisper download path works but is not the default.
- Cancelling a brain turn that was retracted: the overlay starts the brain at once, so a retracted
  fragment still gets an answer card and a thread entry (it is never spoken). Fixing it needs a
  brain-turn cancel in the frozen protocol, or a delay before asking the brain.

## Architecture

```
overlay (WKWebView)                 daemon (Bun)                         voice worker (Python, uv)
 mic → AudioWorklet → PCM16@16k ──► /voice WS ──► TurnTaker (TS) ──stdio JSONL──► Silero / Smart Turn
                                       │  ▲         │      ▲                       Parakeet / TTS
 speaker ◄── PCM16@24k ◄───────────────┘  │         └──────┘
 user_turn{text} ──► existing session_start on the main WS (brain, memory, widgets unchanged)
 show_text reply ──► speak{text} on /voice
```

- **The worker is ears and mouth only.** It never calls a brain, never writes audio to disk,
  never logs audio or transcripts. It is spawned by the daemon on the first `voice_start`, talks
  JSON lines over stdin/stdout (no port), and then stays loaded while the daemon runs and
  voice is on (models take long to load; since 2026-12-14 there is no idle kill unless
  `AGENTIC_VOICE_IDLE_MS` sets one). It is killed when voice is turned off and on daemon stop. It
  keeps one VAD stream, so one voice session owns it: a newer session ends the older one
  (`voice_error{code:"replaced"}`), which covers a webview reload.
- **Turn-taking lives in TypeScript** (`packages/daemon/src/voice/turn-taker.ts`), with an
  injected clock, so CI tests it without models: VAD hysteresis (start 0.5, stay 0.35), a pause
  after 0.2 s silence triggers speculative STT + Smart Turn; prob ≥ 0.9 ends the turn now, 0.5-0.9
  waits 0.8 s of silence, under 0.5 waits 1.2 s (a ≥ 0.9 answer on a transcript that mixes Latin and
  Cyrillic words is treated as 0.5-0.9: Smart Turn cuts code-switched phrases); barge-in after 0.2 s
  of sustained speech (0.45 s while the Engine is audibly speaking, an echo guard) while
  speaking; speech within 2.5 s of a turn end, while the reply is pending, retracts that turn and
  merges the audio.
- **The brain path does not change.** The overlay sends the final transcript as an ordinary
  `session_start` on its existing socket (same thread id), so memory, providers and widgets work
  as for typed text. The frozen `@agentic/protocol` is untouched; voice messages live in a new
  package `@agentic/voice-wire`.
- **Input language is never locked.** The reply language (`auto` | `uk` | `en` | `ru`) picks the
  voice. `auto` follows the language of the first turn for the session.

## Runtime state the parts share (gate 2)

| State | Owner | Readers |
| --- | --- | --- |
| voice state `idle/loading/listening/hearing/thinking/speaking/error` | daemon TurnTaker | overlay indicator |
| turn ids, retracted turns | daemon | overlay (drops the reply of a retracted turn) |
| speaking-until (playback clock) | daemon, from samples sent | TurnTaker barge-in |
| mute | overlay (stops mic tracks) + daemon (`mute` drops frames) | both |
| worker process lifetime | daemon `WorkerHost` | — |
| brain turn in flight | overlay ConnectionManager (unchanged) | voice controller |

## Wire: overlay ↔ daemon `/voice` (token + Origin, same gates as the main socket)

Binary frames: overlay → daemon mic PCM16 LE mono 16 kHz; daemon → overlay TTS PCM16 LE mono
24 kHz. JSON text frames (zod schemas in `packages/voice-wire`):

- overlay → daemon: `voice_start{reply_lang}`, `voice_stop`, `mute{muted}`, `speak{turn_id,text}`,
  `playback_stopped{}`
- daemon → overlay: `voice_state{state,detail?}`, `user_turn{turn_id,text,lang}`,
  `turn_retracted{turn_id}`, `barge_in{}`, `speak_started{turn_id,lang}`, `speak_done{turn_id}`,
  `voice_error{code,message}`

## Wire: daemon ↔ worker (stdio, one JSON object per line)

Requests carry `id`; audio is base64 PCM16 LE.

- `{"op":"load","stt":"parakeet-tdt-0.6b-v3-uk","tts":{"uk":"holos-uk","en":"kokoro-en","ru":"qwen3-tts-ru"}}` → events `loading{model}` / `loaded{model}` then `{"id","ok":true}`
- `{"op":"vad","id","pcm"}` → `{"id","probs":[…]}` one probability per 512-sample frame; the
  worker keeps Silero state and the leftover samples; `{"op":"vad_reset","id"}` clears them
- `{"op":"turn","id","pcm"}` → `{"id","prob"}` (Smart Turn v3 on the last ≤ 8 s)
- `{"op":"stt","id","pcm","prior"}` → `{"id","text","lang"}`
- `{"op":"tts","id","text","lang"}` → `{"id","pcm"}`… then `{"id","done":true}`
- `{"op":"cancel","id"}` stops a running tts
- errors: `{"id","error":"…"}`; startup `{"ev":"ready"}`; fatal `{"ev":"fatal","message"}`

## Model ids (shared with the settings thread's catalogue)

STT `parakeet-tdt-0.6b-v3-uk` (default), `parakeet-tdt-0.6b-v3` (multilingual base),
`whisper-large-v3-turbo`. TTS `holos-uk`, `kokoro-en`, `qwen3-tts-ru`, `zonos3-mini` (experimental,
one voice for all three languages), `macos-say` (fallback, zero download). Fixed helpers `silero-vad`, `smart-turn-v3`.

## Acceptance

1. CI: TurnTaker unit tests (pause, smart-turn thresholds, barge-in, retract/merge, mute) with a
   fake clock; `/voice` rejects a missing token and a foreign Origin; a fake-worker end-to-end
   test runs mic frames → `user_turn` → `speak` → audio frames → `speak_done` over a real socket.
2. Lior's demo above, from a clean build and cold start.
3. Privacy: no audio or transcript at info level in daemon or worker logs; nothing written to disk
   except the model cache.

## Risks to check in the demo

- WKWebView mic: needs `NSMicrophoneUsageDescription`; capture may pause when the window hides
  (the panel stays visible while voice is on).
- Echo: WKWebView `echoCancellation` was not tested in the spike; barge-in needs it. Mitigation in
  v1: the 0.45 s barge threshold while speaking, and `AGENTIC_VOICE_BARGE_IN=0` as the fallback.
- Default off: the daemon refuses voice (`voice_disabled`) unless started with `AGENTIC_VOICE=1`,
  until Lior's live Mac test signs it off.
- Spoken reply length: the brain does not know it is speaking; long answers are cut to the first
  sentences for speech and shown in full in the card.
