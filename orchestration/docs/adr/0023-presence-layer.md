---
status: accepted
date: 2026-12-08
deciders: [owner]
tags: [adr, presence, character, ux]
---

# ADR-0023: Presence is a hideable skin: preset characters, orb, or voice only

## Status

`accepted` (the owner, 2026-12-08: 3-4 preset characters + orb, all hideable, voice-only is fine, no
avatar editor at the start).

## Context

A visible character makes a companion feel alive and memorable, but many people will want a
minimal look or nothing at all. An avatar editor is months of work before we know anyone stays.

## Decision

1. The user chooses a **presence**: one of 3-4 **preset characters**, a minimal **orb**, or
   **voice-only** (nothing on screen). Switchable and hideable at any moment, by one click or by
   voice.
2. Presence is **rendered by the host** from engine state (`idle` / `listening` / `thinking` /
   `speaking` / `has-something-for-you`). The core knows only the state and the chosen preset id;
   it has no visual logic.
3. A preset bundles: visual asset set, default voice, and a short persona style note for the brain
   (tone only). **No preset changes capabilities, memory, or permissions.**
4. Presence never pretends to be human: the Engine always discloses that it is an AI when asked or
   when acting toward third parties.
5. No avatar editor in the first versions. Custom/community skins may come later.

## Consequences
- The protocol needs the presence/voice state (shared with [[0020-realtime-voice-conversation]]).
- Craft goes into a few great presets instead of a configurator.

## Related
[[../vision]] §6 · [[0022-proactivity-permission-ladder]]

## Amendment 2026-12-10 (the owner, live test)

The look changes only in Settings (Appearance → Presence) or in onboarding. There is no
look-switch hotkey (the palette's ⌘. and its "Change look" command were removed): the owner found a
global look toggle too easy to hit by accident. "Switchable at any moment" now means "from
Settings, applied at once, no restart".

## Amendment 2026-12-11 (the owner)

Characters are paused: Ember and Bit are removed. The looks are the orb and voice only (no avatar,
no mic glyph). A stored "character" look shows as the orb (the Engine schema still accepts the
value, so old settings files parse). New characters come later, from a better generator.
The orb is drawn by a WebGL shader over the CSS orb, which stays as the fallback (the owner, 2026-12-11).
