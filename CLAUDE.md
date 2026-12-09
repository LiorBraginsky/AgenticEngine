# AgenticEngine — Project Instructions

These project rules **override** my global `~/.claude/CLAUDE.md` defaults where
they conflict (per the "more specific wins" rule stated there). Both files load
together; this one is more specific, so it wins for this repo.

## How work flows (process v2, adopted 2026-12-08)

This section is the whole process. It replaced the old conveyor (`PIPELINE.md`, eight agent
definitions, chunk files, Jimmy/tmux/ledger), which lives under the git tag `process/conveyor-v1`.
The old machinery made up for weaker models and a repo without CI. What it protected against is
kept below as gates. Keep this section short: if it grows past ~120 lines, cut before adding.

### Lanes — Lior picks one in the task brief (the agent, logged, when he is away)

Every task starts with a short brief (~10 lines): the problem, non-goals, the demo that would
convince Lior, and the lane.

- **Spike** (default while the product direction is exploratory). Branch `spike/<slug>`. A spike
  **never merges to `main`**. No TDD, spec or ADR required. Use synthetic or isolated memory only,
  never Lior's real memory store. Gates: gitleaks, build, Lior's demo. Output: a ~10-line learning
  note in the PR. If Lior wants it, rebuild it cleanly on the light or heavy lane.
- **Light** (default for production work). Branch `feat/<slug>` or `fix/<slug>`. One thread, one
  branch, serial. Open a draft PR early; the PR body holds the plan and checklist.
- **Heavy** if ANY of these hold: it touches a frozen surface; the token/Origin/loopback checks,
  Keychain, Tauri capabilities, microphone or other OS permissions; the on-disk memory schema or a
  migration; behaviour shared across the daemon and the overlay (what the daemon replies vs. what
  the overlay handles); work split across parallel threads; a hard-to-reverse ADR; or Lior marks
  it heavy.

### The gates (structural; a smarter model does not remove them)

1. **Done means proven, not claimed.** Mechanical criteria need command output (CI). Behavioural
   criteria (visible UI, an end-to-end path, "works on macOS") need runtime proof: Lior's live
   demo or an automated behavioural test that passes. Reading the code is not evidence. A previous
   "verified ✅" is not evidence. Demo from a clean build and a cold start. Never write "verified"
   into docs before the demo passed.
2. **Coupling is runtime, not files.** Before two threads work in parallel, or when the daemon and
   overlay both change, write down the runtime state they share (daemon replies, handlers, guards,
   connection lifecycle). A frozen wire envelope does not freeze behaviour: a reply can change
   legally inside it and turn a handler into dead code. When that boundary moves, add a test that
   runs the real producer → consumer path.
3. **The implementer does not grade itself.** Never edit your own acceptance criteria. Fixing a
   test is fine; weakening an assertion, deleting a case, or mocking out the thing under test to
   get green is not, unless Lior says so. Review is always a separate pass, never the author.
4. **Flag always, stop narrowly (citation test).** Stop and escalate only if you can cite a
   specific frozen artifact the work contradicts (an acceptance line, an ADR, a frozen contract)
   or a wrong guess would be expensive to unwind. Otherwise proceed and note the assumption.
5. **Frozen means frozen.** Frozen surfaces: `packages/protocol/` (`@agentic/protocol`) and the
   mock reducer (`advanceMockAgent` in `packages/daemon/src/mock-agent.ts`), plus anything an
   accepted ADR freezes. An **additive**, backward-compatible change (e.g. a new optional field)
   may be made and merged by an agent under the merge rule below, with an ADR or spec note, a
   test that the *previous* schema still parses the new frames, and a test of the real producer →
   consumer path. `Envelope` is a discriminated union, so a new message `type` is NOT additive
   unless that old-parser test proves it. A **breaking** change (removing or renaming, changing a
   type or meaning, changing what the mock reducer returns for an existing input) is Lior's call.
6. **git + PR are the source of truth.** Commit in small recoverable steps and keep the next action
   in the PR body, so a fresh thread can resume from the branch and PR alone. Do not create
   tactical status files in the repo (chunk files, ledgers, per-feature plans): task state lives in
   the PR and the project thread. The one exception is the agent decision log (see "Merge").

### Light lane flow

brief → draft PR → failing test first → code → local checks (below) → `/simplify` → separate
`/code-review` → fix → CI green → merge. Behaviour with no passing automated behavioural test is
logged as "unproven, needs Lior's demo" (gate 1); never call it verified.

### Heavy lane adds

- A short spec in `orchestration/docs/specs/` that Lior accepts before code. When Lior is away
  (no answer in the thread, or a standing "decide yourself" such as 2026-12-09), the agent may
  proceed on its own spec after the pre-mortem below, mark it `status: accepted-by-agent`, and
  log the decision; Lior reviews it later.
- A pre-mortem from a **fresh** thread (not the author) answering exactly three questions:
  which load-bearing assumptions are unverified (→ the cheapest spike that settles each), which
  key terms have two plausible meanings, and what runtime state the parts share. Max 3 blockers;
  each cites a file or line. A clean pre-mortem is not evidence of anything.
- `/security-review` when the security surface moves; a deeper second review for concurrency.
- An ADR for a hard-to-reverse decision. Same rule as specs: Lior accepts it, or, when he is away
  or has said to decide alone, the agent marks it `accepted-by-agent` and logs it.
- Lior's demo is still wanted but no longer blocks the merge (gate 1 still holds: unproven
  behaviour is logged as such, with what Lior should try live).

### Decisions that stay with Lior

Lior authorised agents (2026-12-09) to merge without him and to decide alone while he is away, so
he is not a blocker. What stays with him, always: a breaking change to a frozen surface, a
conflict with the vision or roadmap; turning off, weakening or narrowing any check, CI or runtime
(secret scanning above all; also the loopback/token/Origin auth model, the egress rule, the
approval gate, the MCP trust boundary); bypassing the `main` ruleset; and merging a PR that edits
these process rules, `.github/`, or the gitleaks/ESLint/tsconfig config, unless Lior approved that
exact change in the thread. Lane choice, spec and ADR acceptance and demo
sign-off are his when he is around; when he is away the agent decides, logs it, and he reviews
later. Everything else agents do on their own. Product decisions go in ADRs and specs; process
decisions go here, never in an ADR.

### Git

- Never commit on `main`. Branch first (`spike/`, `feat/`, `fix/`, `docs/`, `chore/`).
- Focused commits with a clear message and the `Co-Authored-By` trailer your session gives you.
- Push the branch and open a PR to `main` with `gh pr create`. The body says what changed and how
  it was verified, and ends with the Claude Code attribution line.
- **Merge.** An agent merges any light- or heavy-lane PR itself when ALL are true: every
  required GitHub check is green; a separate review (not the author) reports 0 blockers on the
  current head commit, plus `/security-review` when the security surface moves and the heavy-lane
  pre-mortem and second review where they apply; nothing in "Decisions that stay with Lior" is
  touched; behaviour is proven or logged as unproven (gate 1). GitHub auto-merge may be enabled
  only after that review; a later push needs a new review first. Merge through the normal ruleset
  only, never admin bypass. Spikes never merge (the lane guard enforces it).
- **Decision log.** Every heavy-lane merge, additive frozen-surface change, agent-chosen lane,
  `accepted-by-agent` spec/ADR, new network-facing capability or new kind of stored user data,
  and unproven behaviour gets an entry, committed in the same PR, in
  `orchestration/docs/overnight-decisions-YYYY-MM-DD.md` (PR, decision, why, what Lior should
  check or demo). If something goes wrong, we
  start the reflection from this log.

"CI green" means every required GitHub check on the PR is green: `CI / Lint · typecheck · test ·
build`, `CI / Dependency audit`, `CI / Secret scan (gitleaks)`, `CI / Tauri shell (cargo check)`,
`Security / CodeQL (*)`, `Security / Dependency review`, `Lane guard / Spike never merges`
(workflows in `.github/workflows/`). A green local run is NOT a substitute. If the PR has no checks at all, that is a red gate.

**Agents NEVER:** push to `main` directly; force-push, rewrite published history, or amend pushed
commits; use `--no-verify`; merge with any gate red (a red gate is a hard stop, not a judgment call).

## Quality & security guardrails (all agents, every change)

These hold for every chat and subagent in this repo. They are checked by CI where possible; the
rest is on the author and the reviewer.

**Before you open or update a PR, run locally and fix until clean:**
`bun install --frozen-lockfile && bun run lint:strict && bun run typecheck && bun run --cwd apps/overlay typecheck && bun test && bun run --cwd apps/overlay build`

**Quality**
- New behavior ships with a test that fails without the change. A bug fix ships with a regression test.
- No skipped, `.only`, or deleted tests to get green. A flaky test is a bug: fix the cause
  (leaked timers, fixed sleeps, shared state), do not retry it away.
- Tests never sleep for a fixed time to wait for async work; poll with a deadline or inject the clock.
- Every timer, socket, server, or DB a test opens is closed in the same test or in `afterEach/afterAll`.
- No `any`, `@ts-ignore`, or `eslint-disable` without a one-line reason next to it.
- Do not loosen `tsconfig`, ESLint, or CI to make a change pass. That is Lior's decision (see
  "Decisions that stay with Lior").

**Security**
- Never commit secrets, tokens, API keys, `.env` files, or real user data. Test fixtures use
  obvious fakes (`sk-ant-test-…`). Keys live in the macOS Keychain, never in files or logs.
- Never log secrets, auth tokens, full prompts, or memory contents at info level.
- Everything that crosses a trust boundary (WebSocket frames, HTTP bodies, LLM tool-call
  arguments, files on disk, MCP/SaaS responses) is parsed with a schema before use. LLM output is
  untrusted input.
- The daemon binds to `127.0.0.1` only and every WS/HTTP endpoint checks the per-install token and
  Origin allowlist. A new endpoint without both is a blocker.
- No `eval`, `new Function`, shell commands built from strings, or `innerHTML` with non-constant
  content. Use argument arrays and `textContent`.
- Tauri: do not widen `src-tauri/capabilities/` without saying why in the PR. (No CSP is set in
  `tauri.conf.json` yet; adding one is an open follow-up.)
- New dependency: justify it in the PR (why not existing code), check its maintenance and licence,
  and commit the lockfile. Dependency review blocks known high/critical advisories.
- GitHub Actions: pin third-party actions to a full commit SHA, keep `permissions` minimal, never
  use `pull_request_target`, never echo secrets.
- Changes touching auth, tokens, Keychain, network listeners, file access, or Tauri capabilities
  get a security review (`/security-review`, plus a deeper second review for anything non-trivial) before merge.

**Escalate to Lior instead of deciding alone:** turning off, weakening or narrowing any check
(gitleaks and its allowlist above all), adding an `--ignore` to the audit job, bypassing the
`main` ruleset, or a breaking change to a frozen surface. Adding a network-facing capability or
storing a new kind of user data an agent may decide only with `/security-review`, 0 blockers and
a decision-log entry.
