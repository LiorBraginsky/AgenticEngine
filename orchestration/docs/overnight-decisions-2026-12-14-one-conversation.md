# Decisions 2026-12-14: one conversation row in the palette

- Lane: light, chosen by the agent. Overlay only, plus the text of one tool note in the daemon
  (read by the model, not by the overlay). No frozen surface, no wire change.
- Lior's decision (live test 14.12): Engine is one ongoing conversation. "Ask Engine",
  "Continue conversation" and "New conversation" are one row, "To conversation". "New
  conversation", its ⌘N and its action are gone.
- Agent's calls: × on an answer card now only closes the card (it used to start a new thread and
  clear the palette's chat). Turns that ran outside the palette (voice pill, answer card) are
  recorded in the palette's chat. A ritual's Start still opens a fresh thread (its spec).
- Known cost: a thread now lives until the app quits and every turn sends all of it to the
  model. Nothing trims it yet; a long day of talk grows the prompt. Needs its own change.
  Memory is now distilled only when the thread goes idle (3 min), on a ritual's Start and on
  quit; × no longer triggers it.
- Unproven, needs Lior's demo: the palette lists one row "To conversation"; Enter on it with
  nothing typed shows what was said, including turns spoken in the pill; ⌘N does nothing; × on a
  card keeps the palette's chat; typed "закрийся" while voice is on gets one short sentence that
  names Esc.
