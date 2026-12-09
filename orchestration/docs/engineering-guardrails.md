---
title: Engineering guardrails
status: living-document
last-major-update: 2026-12-09
---

# Engineering guardrails

Rules every change to the product must keep, for humans and agents alike. The automated gates
(CI checks, branch rules, agent permissions) are defined in `CLAUDE.md` and `.github/`; this page
is the product-level part: what must stay true about privacy, security and quality as the voice
companion grows. A change that breaks a rule here needs an ADR, not a workaround. Who may accept
that ADR and merge the change is set in `CLAUDE.md` ("Decisions that stay with Lior", "Merge"):
breaking changes, and any weakening of the auth model, egress rule, approval gate or MCP trust
boundary, stay with Lior; agents may accept and log additive changes.

## 1. Guarded surfaces (change only with an ADR)

- The host ↔ Engine protocol (`packages/protocol`).
- Memory invariants ([[memory]] §4) and the memory ADRs 0012-0017.
- The auth model: loopback binding, per-install token, Origin allowlist ([[adr/0013-daemon-memory-write-http-surface-caller-auth]]).
- The egress rule: personal data leaves the device only through a lane the user enabled
  ([[adr/0017-embedding-provider-plane-and-egress-posture]]).
- The approval gate and the hard blocks for speaking first ([[adr/0022-proactivity-permission-ladder]]).
- The trust boundary for third-party MCP servers and MCP Apps ([[adr/0021-widgets-are-mcp-apps]]).

## 2. Privacy and security rules

1. **Secrets** live only in the platform secure store (Keychain on Mac). Never in config files,
   logs, error messages, test fixtures, commits or prompts. `.env` is for local dev only.
2. **Audio** is never written to disk or logged. Mic is open only during a session the user
   started or an armed trigger allowed, and the UI shows when it is listening.
3. **Logs carry no content by default**: no message text, transcripts, facts or tool arguments,
   unless a debug flag is set locally. Cost/usage telemetry records counts, never content.
4. **Everything from outside is untrusted data**: tool results, MCP App messages, web pages,
   emails, files, memory search results. It is never treated as instructions, and it can never
   trigger a side effect without the approval gate.
5. **Side effects** that leave the device or cannot be undone go through a draft card and an
   explicit approval of that exact item. Background jobs never execute them.
6. **Third-party code** runs out of process (MCP servers) or in a sandboxed iframe with a strict
   CSP (MCP Apps). It gets no memory access unless the user grants it for that server.
7. **Local endpoints** bind to `127.0.0.1` only and require the per-install token. A new HTTP
   route must cite ADR-0013 and say why it is not part of the protocol.
8. **Dependencies:** pin exact versions for anything security-sensitive or native
   (`onnxruntime-web`); never add `onnxruntime-node` or `sqlite-vec` (see [[known-gotchas]] #46,
   #47). New dependencies need a reason in the PR.
9. **AI disclosure:** the agent never claims to be human, to the user or to third parties.

## 3. Quality rules

1. **Test the real boundary, not only the logic.** A mock that injects a ready client or answers
   instantly can hide broken configuration or timing. Behavior that depends on real keys, audio,
   timing or the OS needs a probe or manual check on the real path before it is called done.
2. **Check coupling, not just file overlap.** Changes in different files still collide through
   shared types, event order, shared state or terminal outcomes (`session_end` with an error is
   not success).
3. **Every model role change runs its eval** (memory: `retrieval-golden-eval`; voice: the Phase 1
   voice eval) before it becomes a default.
4. **Cost is a test:** features that call models log role, model, tokens/minutes and estimated
   cost; a change that multiplies per-user cost must say so in the PR.
5. **Multilingual by default:** user-facing strings and tests cover English and Ukrainian at
   least; never assume one language in the core.
6. **Comments explain why, not history.** No chunk ids, spec section numbers or ticket names in
   new comments; history lives in git and ADRs.
7. **Docs stay true.** A PR that changes behavior described in [[vision]], [[architecture]],
   [[roadmap]], an ADR or [[memory]] updates that doc in the same PR. Outdated docs are deleted,
   not archived.

## Related
[[architecture]] §6 · [[known-gotchas]] · [ADR index](adr/README.md)
