---
status: accepted
date: 2026-12-08
deciders: [owner]
supersedes: [0006, 0007, 0009]
tags: [adr, voice, ux, latency, privacy]
---

# ADR-0020: Natural realtime voice conversation is the primary interface

## Status

`accepted` for the interaction model and the architecture pattern (the owner, 2026-12-07/08: natural
voice conversation is the core; push-to-talk and turn-by-turn text are no longer interesting).
The **vendor** of the realtime voice model is **not chosen**: it is decided by the voice spike
(roadmap Phase 1). The spike's result and proposed choices are under "Phase 1 spike result" below. Replaces ADR-0006 (dual hotkey, hotkey per turn), ADR-0007 (push-to-talk,
Whisper, no TTS) and ADR-0009 (text as the main answer surface).

## Context

The product is a companion you talk to. That needs sub-second responses, interruption
(barge-in), and natural speech. Research in December 2026 found that realtime speech-to-speech
models do this well, but cost roughly $20-45 per active user per month at heavy use, and that the
Claude API has no audio modality. Full cascaded pipelines (STT → LLM → TTS) are cheaper and can
run locally, but are slower and less natural.

## Decision

1. **Open voice session.** One action (hotkey, click on the presence, an armed proactive
   trigger, or "Tell me" on a finished task's card, only while voice is on in Settings) opens a conversation that stays open: the user talks, the Engine answers aloud, either
   side can continue, and the user can interrupt at any time. It ends on "bye", a click, or
   silence timeout. No hold-to-talk per turn.
2. **Hybrid architecture.** A realtime voice front (role `voice`) handles listening, turn-taking,
   barge-in and speaking. It answers simple things itself and delegates anything needing memory,
   tools or reasoning through **one tool, `ask_engine`**, to the brain loop. The brain's result
   comes back as text for the voice front to speak, plus any widgets.
3. **Two voice tiers behind the `voice` role.**
   - **Local pipeline:** local VAD + speech-to-text + text-to-speech on the device, brain via the
     configured `brain`/`fast` roles. Zero cloud audio cost, but a model download and possibly
     weaker Ukrainian.
   - **Cloud realtime:** a speech-to-speech model for the most natural conversation, metered in
     minutes (paid tier, a daily allowance, or bring-your-own-key).
   The rest of the Engine cannot tell which tier is active. **Which tier the free plan uses is
   decided after the Phase 1 spike** from measured quality and cost (the owner, 2026-12-08).
4. **Text is a fallback, not a mode.** The user can type into the same session (quiet places);
   it is the same turn underneath. Spoken replies are short; detail goes to a card/widget.
   Captions of the conversation are available and are the source for the conversation history.
5. **Languages:** English first, Ukrainian second, Russian third, auto-detected per session and
   configurable. A voice vendor that cannot do Ukrainian well cannot be the default.
6. **Privacy rules:**
   - Audio is never written to disk and never logged.
   - Mic audio leaves the device only in the cloud tier, and the settings screen says so.
   - No always-on listening and no wake word in the first version: the mic is open only during a
     session, and the presence shows clearly when it is listening.
   - Global mute in the tray stops the mic immediately.
7. **Protocol additions** (guarded surface, implemented with the voice work): session voice
   state (`listening` / `thinking` / `speaking` / `idle`), partial captions, barge-in/cancel of
   the current reply, and session resume.
8. **Whose voice it is** (added 2026-12-25, the owner). Engine stays silent only when both are true: the voice is not the one of this conversation, and the words are not said to Engine. When it is not sure, it answers.
   - The voice sample is made from phrases said to Engine in this conversation. It lives in memory only and is dropped when the voice conversation ends. It is never written to disk, logged or sent anywhere. If it proves wrong, Engine drops it and starts again.
   - Voices are compared on this computer by a small model, by the same rule in every language. Until there is a sample, or if the model is missing, Engine answers everyone, as before.
   - Whether another voice speaks to Engine is asked of the model that answers the user, so the words go nowhere new. The first phrases of a conversation are asked about too, to choose the ones for the sample.
   - A skipped phrase is shown dimmed with an "Answer" button. It does not enter the conversation, memory, actions or permissions.
   - Another voice never answers a permission request or a question Engine asks, and neither does a phrase answered through the button. A phrase under one second is too short to tell and counts as before.
   - Another voice does not interrupt Engine: Engine lowers its volume for about a second while it decides. It does not keep the conversation open either.

## Phase 1 spike result (proposed, awaiting the owner's acceptance)

Measured in the voice spike (branch `spike/voice-stack`, PR #136, never merged) on the owner's Mac
(M1 Pro), 2026-12-09. Latency is end of speech to first audio. Live numbers come from the owner's own
voice in the bench's script mode; the full report holds every run.

| Language | Live latency | Live recognition errors (plain phrases) |
| --- | --- | --- |
| Ukrainian | 1.05-1.35 s | 0-9 % |
| English | 1.0-1.8 s | 6-11 % |
| Russian | 1.7-2.6 s (Whisper) | 33-37 % |

Barge-in stops the answer 0.20-0.25 s after the user starts talking. No echo was logged in Chrome
with echo cancellation on; the Tauri/WKWebView echo test is still open.

Proposed decisions:

1. **The free plan uses the local tier.** The owner chose local first and no paid realtime
   subscriptions (2026-12-09), so the cloud tier was not measured and stays an optional paid tier
   for later.
2. **One default model per stage, others downloadable in settings** (the owner, 2026-12-09: "one
   good model", with a model picker like SuperWhisper):
   - voice detection: Silero VAD; end of turn: Smart Turn v3 at 0.9, waiting 0.8-1.2 s of silence
     when it is unsure, and joining a turn the user continues within 2 s;
   - speech-to-text: Parakeet TDT 0.6B v3 fine-tuned for Ukrainian (CC-BY-4.0), which also handles
     English and English words inside Ukrainian. Whisper large-v3-turbo is the optional download
     for Russian speakers (better Russian, about 0.6 s slower);
   - brain: Claude through `ask_engine` (Sonnet 5.5, low effort); Haiku 5.5 was faster but worse in
     Ukrainian.
3. **Text-to-speech keeps a fast voice per language** (HolosTTS uk, Kokoro en, Qwen3-TTS ru), behind
   one voice setting. One multilingual voice (OmniVoice) was tested: the owner did not like it and it
   added about 1 s. The shipped Ukrainian voice must be one we have the rights to.
   Amended 2026-12-19 (the owner): English is the only default language. A new install listens
   with the multilingual Parakeet TDT 0.6B v3 and has a voice for English only. Every other
   language, its voice and a listening model tuned for it are added by the user; until then the
   macOS voice speaks that language. This replaces the Ukrainian fine-tune as the default in
   decision 2 and the three default voices above.
   Amended 2026-12-25 (the owner): the default listening model is Whisper large-v3-turbo, for every
   language, and it is the recommended one whatever languages are added. A saved choice stays. Both
   Parakeet models stay in the list to pick. This replaces the listening model of the amendment above.
   Amended 2026-12-25 (the owner): Easy is a ready local set; Manual picks the listening model and voice per language (one with its own listening model is heard twice, first by the chosen model that knows most of the added languages); a language not in the table is spoken by the voice of the conversation if it knows it, else by the macOS voice; Cloud listens and speaks through services with the user's own key. In Cloud, turn detection stays local. Audio leaves only when a service is chosen to listen, when a phrase ends, without live captions; a phrase over 30 s leaves in parts while the user still speaks, and one continued after a pause is sent again. Everything Engine says aloud leaves only when one is chosen to speak. A spoken answer to a permission request or card counts the same whether a service or this Mac heard it. Easy speaks with one multilingual voice, Pokka, in every language it knows, added or not, and with the macOS voice in the rest. It is also the recommended voice in Manual. A saved Easy setup moves to it, a saved Manual choice stays. This replaces the voice per language of decision 3 and the English default voice above.
   Nothing falls back to the cloud; a cloud voice that fails before its first sound is replaced by the local one, with the reason. The realtime tier of decision 3 stays unbuilt.
4. **One assistant character in every language**: same register, same address form, same
   behaviour; the reply language is fixed per session while the input language is never locked (mixed Ukrainian, Russian and English must be understood).
   Amended 2026-12-30 (the owner): the user may speak any language, but a local listening model that can be told the language hears only the languages the user added. After three whole phrases in a row in a language that is not added, Engine asks aloud, once per voice conversation for each language, whether to add it, and a window with the button opens with the question. Asking for it ("add Polish") opens the same window. Only the button adds the language; no settings change asked for by voice applies by itself. Standing rules and rituals are the exception: they are saved at once. The open conversation hears the language from the next phrase. Mixed speech and single words never trigger the question. This replaces "never locked" above.
5. **Every stage sits behind a small interface** (audio in, events or text or audio out), with the
   model choice in configuration, so any model can be replaced and measured with the same phrase
   set and latency probe.

Open: Russian quality, Smart Turn cutting mixed-language phrases, the WKWebView echo test.

## Consequences

### Positive
- The product finally matches its promise: you talk, it talks back, and it shows things.
- Claude (or any brain) stays in charge of memory and tools regardless of voice vendor.
- A free plan stays possible: either local voice or a capped cloud allowance.

### Negative
- Two voice paths to build and test (local and cloud).
- Echo cancellation, interruption and latency on the Mac must be proven in a spike before the
  design is final.
- Cloud tier streams microphone audio to a third party: a deliberate, disclosed change to the
  "nothing leaves the device" posture of [[0017-embedding-provider-plane-and-egress-posture]].

## Alternatives considered
- **Push-to-talk with text answers** (old ADR-0007): cheap, but not a companion. Rejected by the owner.
- **Cloud speech-to-speech only:** best quality, but ~$20+/user/month kills a free tier.
- **Local cascaded only:** free, but less natural; kept as one of the two tiers.

## Related
[[0019-model-roles-and-provider-layer]] · [[0022-proactivity-permission-ladder]] · [[0023-presence-layer]]
