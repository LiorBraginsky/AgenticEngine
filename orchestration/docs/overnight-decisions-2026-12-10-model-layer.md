# Agent decisions, 2026-12-10 (model layer)

Lior was asleep. He had said to decide alone, log critical decisions, and run local checks on
his Mac. Review these entries later.

- **Suggested local model is now `gemma4:e4b`; it was `qwen3:8b`.** The settings catalogue and
  the quick-setup pull hint now name it first, with `qwen3:8b` and `llama3.2:3b` kept as
  alternatives. Nothing changes for anyone who already chose a model.
  - Evidence: on 2026-12-10, the small-model eval (#170) ran on Lior's 32 GB Mac against main
    21eb390 (Ollama 0.31.1, 3 runs per case).
    - Both models scored 15/15 with no memory-block leaks, wrong languages or missed tool calls.
    - Medians for gemma4:e4b vs qwen3:8b: recall 0.5 s vs 0.4 s, forget 1.6 s vs 4.0 s,
      remember 1.8 s vs 2.5 s.
  - Why gemma: it is smaller (it fits Macs with less memory, which Lior asked us to keep in
    mind) and faster on memory actions.
  - Not tested: `qwen3:30b-a3b`. The Mac had only 8.9 GB of disk free.
  - Caveat: that eval did not separate the two models, so this PR adds harder cases:
    - 20-fact memory (the most production shows at once);
    - forgetting the right one of 20;
    - replacing a changed fact;
    - recall after unrelated turns;
    - a mixed Ukrainian/English question;
    - a Ukrainian "remember".
  - **Lior should check**: re-run `small-model-eval` with both models on the new cases, and try
    one live chat on gemma4:e4b in Ukrainian.
