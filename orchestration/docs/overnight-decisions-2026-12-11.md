# Decisions 2026-12-11

## Characters removed, GPU orb, voice only without avatar (PR 211)

- Lior's decision. Overlay only; the Engine settings schema is unchanged. The orb is the
  WebGL one (CSS orb stays as fallback: no WebGL, Reduce motion).
- Unproven on macOS. Lior to check: onboarding look step and Settings → Presence offer only
  Orb and Voice only; the voice pill in Voice only shows no mic; a Mac that had Ember shows the orb;
  the orb swirls and changes colour per state, comes back after sleep, low idle CPU/GPU.
