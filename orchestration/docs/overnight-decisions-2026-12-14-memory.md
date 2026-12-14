# Decisions 2026-12-14: memory in replies and the Memory window

- Lane: light, chosen by the agent (no frozen surface, no schema, no wire or auth change).
- One confirmation after remembering. In voice the text of a model round that only calls
  `memory_remember` / `memory_forget` is not spoken (the tool answers at once and the next
  round says what was done); the prompt asks for no text before the call and one short
  confirmation after it, without repeating the fact. Text that the model streams as a finished
  sentence before the last one of such a round is still spoken (rare for a short "I'll remember").
- The line "this reply used remembered context" is no longer added to replies (Lior, live test
  14.12). The ⟦n⟧ mark is still asked for, stripped and reported as `usedMemory`: it is the seam
  for the planned inline highlight of remembered words.
- Memory window: its webview is built hidden at app start and reused, so its list was the one
  from app start while the banner counted new threads. It now re-fetches when shown or focused
  and when the banner's thread count changes. Checked in Chromium against a real daemon, not in
  the Tauri app.
- Unproven, needs Lior's demo: (1) by voice "запам'ятай, що …" gives one short confirmation, not
  two; (2) no memory line under a reply in the palette chat; (3) Memory opened from the palette
  lists the conversations made in this run and a click opens one (facts are inside a thread view).
