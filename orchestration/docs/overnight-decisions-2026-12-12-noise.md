# Decisions 2026-12-12: less noise in replies and memory

## Memory line only when memory was used, never spoken; misheard speech not saved; thinking option

- Lane: light, chosen by the agent (daemon only; no frozen surface, no schema, no wire change).
- The line "this reply used remembered context" now goes on a reply only when it shares two
  words with one remembered fact and at least one of them was not said in this conversation.
  This is a text guess that stays quiet when unsure: a one-word answer ("Your dog is Rex"), a
  rephrased fact or an answer taken from `memory_search` gets no line. The exact answer needs
  the model to say which facts it used, or retrieval that injects only relevant facts; neither
  is built. A reply after a picker or app round never had the line (unchanged).
- The voice session drops the line from the overlay's final `speak`.
- Misheard speech: the STT gives no confidence score, so the guard is prompt rules for the
  distiller and for `memory_remember` (nothing saved from a garbled line or one the assistant
  said it did not understand). Nothing enforces it mechanically.
- Anthropic `thinking`: the adapter sends the option the model accepts (from the AI SDK's model
  table). The request body is the same as before; only the per-request warning is gone.
- Unproven, needs Lior's demo: (1) the line shows when a reply really uses a fact ("як мене
  звати?" in a new conversation) and not on small talk; (2) it is never spoken; (3) say something unclear by voice,
  wait 3+ minutes, check Memory: no fact from it; (4) daemon.log has no "AI SDK Warning" lines.
