# AgenticEngine — Project Instructions

These project rules **override** my global `~/.claude/CLAUDE.md` defaults where
they conflict (per the "more specific wins" rule stated there). Both files load
together; this one is more specific, so it wins for this repo.

## Git workflow (scoped override of global "Git is sacred")

During feature / chunk implementation in **this repo**, agents are AUTHORIZED to
manage git autonomously, within these rails:

- **Branch first.** Never commit on `main`. Create/checkout a feature branch
  before any commit: `chunk/<chunk-id>-<short-slug>` (e.g. `chunk/03-e2e-wiring`).
- **Commit per task.** After each completed task, make a focused commit with a
  clear message and the trailer:
  `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`
- **Push the feature branch** to `origin`.
- **Open a PR** with `gh pr create` targeting `main`. The PR body summarizes
  what the chunk did and how it was verified (tests / manual checklist), and
  ends with the standard Claude Code attribution line.
- **Auto-merge on all-green** (changed 2026-06-06; see PIPELINE §5.2). Merge is the
  *effect* of the automated gates passing, not a human gate — Lior is no longer pinged per PR.

### Auto-merge — allowed ONLY on an all-green gate set (2026-06-06)

Agents MAY auto-merge a PR to `main`, but ONLY when ALL automated gates are green:
- **CI green:** tests + `lint:strict` + typecheck all passing.
- **Reviewer-clean:** `engine-reviewer` / `/code-review` reports 0 blockers.
- **Frozen surfaces byte-unchanged** (e.g. `@agentic/protocol`, the mock reducer) — any change
  → freeze gate (human, PIPELINE §5.2), NOT an auto-merge.
- **Behavioral DoD?** → Lior's live demo already signed off (PIPELINE §6.1).

Any gate red → **do NOT merge; escalate.** "CI green" means every required GitHub check on the PR
is green: `CI / Lint · typecheck · test · build`, `CI / Dependency audit`, `CI / Secret scan
(gitleaks)`, `CI / Tauri shell (cargo check)`, `Security / CodeQL (*)`, `Security / Dependency
review` (workflows in `.github/workflows/`). A green local run is NOT a substitute. If the PR has no
checks at all, that is a red gate. The replacement net is these checks, not trust.

### Still sacred — agents NEVER:
- push to `main` directly,
- `--force` / force-push, rewrite published history, or `amend` pushed commits,
- use `--no-verify`,
- merge with ANY gate above red (a red gate is a hard stop, not a judgment call).

> Rationale: per-chunk commit+PR is the *authoritative* behavior for every chat in the repo
> (not reliant on Claude memory, which subagents don't see). As of 2026-06-06 the merge step is
> **automated behind the green-gate set above** instead of Lior's per-PR eyes — Lior's review
> attention moves to the irreplaceable gates (behavioral demo, north-star/design, freeze; PIPELINE
> §5.2). Piloted on MF-04/MF-05 with a revert switch
> (`orchestration/docs/experiments/2026-06-06-conveyor-pilot.md`).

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
- Do not loosen `tsconfig`, ESLint, or CI to make a change pass. That is a human decision.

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
  get a security review (`/security-review`, plus `hard-reviewer` for anything non-trivial) before merge.

**Escalate to Lior instead of deciding alone:** turning off or weakening any check, adding an
`--ignore` to the audit job, changing a frozen surface, adding a network-facing capability, or
storing a new kind of user data.
