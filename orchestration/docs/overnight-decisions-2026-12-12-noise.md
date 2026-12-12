# Decisions 2026-12-12: less noise in replies and memory

## Memory line only when memory was used, never spoken; misheard speech not saved; thinking option

- Lane: light, chosen by the agent (daemon only; no frozen surface, no schema, no wire change).
- The line "this reply used remembered context" now goes on a reply only when the model says
  it used a remembered fact: the memory section of the prompt asks it to end such a reply with
  the fact numbers in ⟦ ⟧ (for example ⟦2⟧). The provider removes the mark (it is never shown,
  stored or spoken) and the daemon stamps the line only for a number that was shown this turn.
  Two text-matching rules were tried first and dropped after review: with sentence-like facts
  they either missed plain recall or fired on chance words.
- A model that ignores the instruction gives no line (quiet failure). An answer taken from
  `memory_search` results, or given after a picker or app round, gets no line either. Retrieval still injects
  the top 20 facts with no relevance filter; that is the deeper cause and is not changed here.
- The voice session drops the line from the overlay's final `speak`.
- Misheard speech: the STT gives no confidence score, so the guard is prompt rules for the
  distiller and for `memory_remember` (nothing saved from a garbled line or one the assistant
  said it did not understand). Nothing enforces it mechanically.
- Anthropic `thinking`: the adapter sends the option the model accepts (from the AI SDK's model
  table). The request body is the same as before; only the per-request warning is gone.
- Unproven, needs Lior's demo: (1) with real models the line shows when a reply uses a
  fact ("як мене звати?" in a new conversation), not on small talk, and no ⟦ ⟧ is ever seen or heard; (2) it is never spoken; (3) say something unclear by voice,
  wait 3+ minutes, check Memory: no fact from it; (4) daemon.log has no "AI SDK Warning" lines.
