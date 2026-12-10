# Agent decisions, 2026-12-10: GPU orb and voice-only without the mic

Same rules as the 2026-12-09 log: each entry is the decision, why, and what Lior should check.
Context: Lior asked (22:17 Kyiv) for really good animated avatars (orb + a few cute characters),
state colours, and said the voice-only mic icon looks dumb. Research and live prototypes:
https://claude.ai/artifact/NXwiKQ91ib3ALaNT1ahX9b (Lior picks the character style in the morning).

- **Lane: light (agent-chosen).** Overlay-only presence rendering: no daemon reply, protocol,
  settings schema, auth or capability change. The presence state machine is untouched; the GPU
  orb only reads the state and level the CSS orb already got.
- **The orb is drawn by a WebGL shader** (`presence/gl-orb.ts`, colours per state in
  `presence/orb-look.ts`) over the CSS orb, which stays as the fallback (no WebGL, or the user
  asks for reduced motion). Why: Lior wants rich animation and colour changes per state
  (idle, listening, thinking, working, speaking, attention); the CSS gradient can't do that.
  No dependency, no asset. One GL context per orb; a canvas dropped by its view frees its
  context after 2 s (onboarding re-renders steps), and drawing pauses while the page is hidden.
- **Voice only: the mic glyph is gone.** The pill shows no avatar and no stand-in; the sound wave
  leads (flat when quiet) while a voice session is live; three dots while thinking; muted, error
  and idle show only the status line. Onboarding's "Voice only" preview shows a
  sound-wave icon instead of a mic. The option itself stays (removing it changes the daemon
  settings catalog, and Lior said "remove the icon or the option": the cheaper reversible one).
- **Unproven on macOS (gate 1).** From a cold start of the built app:
  1. Look = Orb. ⌘⇧Space palette and the voice pill show a glassy swirling orb, not a flat dot.
  2. Talk: it turns teal and swells with your voice; thinking: warm orange/magenta swirl;
     long work: violet with a small spark circling; speaking: coral, pulsing with the voice.
  3. Colours flow between states (about a third of a second), no jumps.
  4. Leave it idle a minute: Activity Monitor shows only light CPU/GPU load from Engine
     (not measured; a visible orb draws ~30 fps when calm, every frame only with a voice level,
     nothing while hidden).
  7. Close and reopen the lid (sleep): after you summon Engine again the swirling orb comes back
     (after a lost GPU context it retries on the next update while on screen).
  5. Look = Voice only: the pill has no mic icon; the wave leads.
  6. System Settings → Accessibility → Reduce motion: the orb falls back to the calm CSS orb.
