# Agent decisions, 2026-12-11: tools for a local (Ollama) brain (Lior away)

Same rules as the earlier logs: the decision, why, and what Lior should check.

- **The claim was true on `main`.** `OPENAI_COMPAT_TOOL_MODELS` was empty and the only other
  switch was `AGENTIC_MODEL_TOOLS=1`, which an app started from Finder cannot set. So with a
  local brain the model request carried no tools at all: no memory tools, no connectors, no
  Engine tools (Claude Code, rituals and commitments, end of conversation).
- **Decision: ask Ollama, do not keep a model list.** For a brain on a loopback endpoint with
  the `ollama` profile the daemon asks `POST <origin>/api/show` once per model and turns tools
  on when the reply lists the `tools` capability (`packages/daemon/src/models/tool-support.ts`).
  Asked at start, after a settings save, and again at the start of a turn while the answer is
  still unknown (Ollama not running yet), at most every 15 s. `AGENTIC_MODEL_TOOLS=0` keeps
  tools off; `=1` still forces them on. Other servers (LM Studio, remote) are unchanged.
- **Why not add gemma4:e4b and qwen3:8b to the table** (what spec S2 foresaw): it fixes two
  models and breaks again on the next one the user picks; Lior, 2026-12-10: no per-model
  arrays, the user picks a model in Settings. **This amends an accepted spec line** (S2:
  "unknown models default to `tools: false`"), marked `accepted-by-agent` in the spec.
- **Lane: light + `/security-review`, chosen by the agent.** No frozen surface, no schema,
  no protocol change. New outbound request, to loopback only: never sent to a remote host, no
  key sent, no redirect followed, 2 s timeout, reply capped at 2 MB and parsed with a schema;
  only the one flag is kept, in memory.
- **Risk taken.** The eval covered the memory tools only. A small model now also sees connector
  and Engine tools (about 8 with no connector added, more with Notion etc.); it may pick tools
  badly or answer slower. Nothing is forced: the user can pick another model, and
  `AGENTIC_MODEL_TOOLS=0` is the way back.
- **Unproven on a Mac** (gate 1): automated tests use a fake Ollama (a real HTTP server). Not
  run against the real Ollama. **Lior should try**, with gemma4:e4b as the brain and Ollama
  running: start the app; `~/.agentic-engine/logs/daemon.log` has
  `[models] ollama says gemma4:e4b can call tools: tools on`; say "remember that my test word
  is kiwi", start a new conversation, ask "what is my test word"; ask for something from Notion;
  say "go to Claude and …". Also: quit Ollama, start the app, start Ollama, ask twice: the
  second turn has tools.
