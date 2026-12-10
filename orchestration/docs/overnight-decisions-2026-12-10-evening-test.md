# Agent decisions, 2026-12-10 evening: fixes from Lior's evening live test (items 2-5)

Same rules as the 2026-12-09 log: each entry is the decision, why, and what Lior should check.

- **Lane: light (agent-chosen).** No frozen surface (the mock reducer is untouched; only which agent
  answers by default changed), no token/Origin/loopback change, no new endpoint, no new stored data,
  no Tauri capability widened (dragging uses `set_position`, already allowed; pointer and monitor
  reads are in `core:window:default`). The heavy trigger "behaviour shared across the daemon and the
  overlay" was weighed (review asked): no reply or handler changes. Both agents already exist and the
  overlay already handles both replies; only which one a fresh settings file selects changes, and the
  overlay's quick-setup reads that choice. The real producer → consumer path (settings file → env
  layer → brain → WebSocket turn → overlay) has an L1 e2e test.
- **Agent "default" is the real model (items 4 and 5).** Root cause, from Lior's Mac: his
  `settings.json` had `agent: "default"` (with brain null = Claude), and "default" meant the offline
  mock. So every voice turn got the mock's "Which color do you want?" picker, and the turn then waited
  for a pick (in voice-only mode nobody picks), which is the near-endless "loading" with no answer.
  `settingsToEnv` now writes `LLM_PROVIDER=llm` for "default"; the mock answers only when chosen by
  name (settings `agent: "mock"` or `LLM_PROVIDER=mock` in the environment, which still wins: tests
  and dev keep the mock). The quick-setup screen reads "default" as the real model too. With no usable
  key the turn now ends in the normal error card instead of the mock.
- **No look-switch hotkey (item 3).** Lior: change the look only in Settings. Removed ⌘. in the
  palette, the "Change look" command and action, and the onboarding tip. ADR-0023 amended (it said
  "switchable at any moment"; now: from Settings, applied at once).
- **Windows open on the monitor in use (item 2).** Placement read `currentMonitor()`, the monitor the
  hidden window sits on, so everything opened on the main monitor. The palette (Rust, re-centred when
  shown), the voice pill, answer cards and onboarding now use the monitor under the pointer
  (matched in points across `available_monitors`, because tao 0.38 on macOS reports the cursor in
  points × the primary monitor's scale while `monitor_from_point` compares raw points), falling
  back to the old behaviour. While the voice pill is up the card always follows the pill.
- **Dev runs answer with the real model too.** A daemon started without `LLM_PROVIDER` now follows
  its settings file, whose default is the real model. Set `agent: "mock"` (or `LLM_PROVIDER=mock`)
  for offline work; every test and the e2e harness set it already. Cards also take the
  monitor's top offset (they used an absolute y of 24).
- **Cards and onboarding drag by their background (item 2).** Same technique as the pill
  (`setPosition` from pointer moves), so no `start_dragging` permission. Presses on buttons, fields,
  links, app iframes and answer text never drag. Main places the card only when it shows it from
  hidden, so during a turn it neither jumps to the monitor the pointer moved to nor undoes a drag.
- **The "ugly" outline (item 2)** is macOS's native shadow on a transparent window, computed once and
  never refreshed as the card resizes (the ghost frame in the screenshots). The widget window now has
  `shadow: false`; cards draw their own CSS shadow.
- **Proof:** L1 e2e (real daemon + overlay in Chromium) for each item: a turn with agent "default"
  and no LLM_PROVIDER is answered by a local fake model and never shows the picker (fails on the old
  env layer, checked); ⌘. does nothing and "Change look" is gone; onboarding names Settings; with two
  monitors and the pointer on the second, onboarding and the answer card are placed there, and a drag
  moves the card window.
- **Unproven, needs Lior's demo on the Mac:** (1) the ghost outline is gone; (2) with two monitors,
  palette (⌘⇧Space), voice pill and cards open on the one with the pointer, including mixed Retina /
  non-Retina setups (tao's pointer and monitor coordinates); (3) dragging the onboarding card and an
  answer card feels right; (4) a voice turn with Claude now answers (needs the saved Anthropic key).
  The Rust change (`center_on_pointer_monitor`) is checked by CI's cargo check only.
