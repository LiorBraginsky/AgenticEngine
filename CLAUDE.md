# Engine: rules for agents

Run `bun run check` before every push. It runs lint, typecheck, tests and the
architecture test. Its error messages tell you how to fix what they report.

## What a PR may be
- move: renames and generated import rewrites only. No logic change.
- seam: adds a boundary (door, port, contract). Existing tests stay unchanged.
- fix: changes behaviour. Ships with a test that fails without it. Moves nothing.
Say which one it is in the PR title. Never mix two kinds in one PR.
A bug you find during a move or seam PR is not fixed there: list it under
"Found, not fixed" in the PR body.

## Architecture (enforced by the architecture test)
- Import a domain only through its index.ts.
- Dependencies point down: apps -> domains -> kernel -> contracts.
- Files, processes, Keychain, env and the database are reached only through kernel.
- A feature that is off registers nothing.
- A new feature, model connection or harness is a folder plus a manifest. No core edit.
- No vendor names and no per-language special cases outside adapters.
- One schema per process boundary, in packages/contracts. No hand-written mirrors.
- The overlay's look lives in apps/overlay/src/ui; features only place it. A missing
  control is added there first, never in a feature.

## Done means proven
- Reading code is not proof. Behaviour needs a passing behavioural test or a live run.
- Behaviour with no such proof is reported as "unproven" in the PR body.
- Never weaken, skip or delete a test to get green. Never edit a safety-net scenario.
- Tests do not sleep for a fixed time and close everything they open.
- No `any`, `@ts-ignore` or `eslint-disable` without a one-line reason.

## Security
- Never delete or rename Keychain items of service `agentic-engine`. The product itself deletes only an item the person asked it to: a connector's secrets on Remove or Reset, a service's key on Disconnect after the question. Agents, scripts and tests never do.
- Tests use the fake secrets store and a temporary home folder. No real secrets anywhere.
- Never log secrets, tokens, prompts or memory contents.
- Everything crossing a trust boundary is parsed with a schema. Model output is untrusted.
- Every route is in the route table with an auth level. The daemon binds 127.0.0.1 only.
- No eval, no shell strings, no innerHTML with non-constant content.

## When to stop (escalation gates)
Decide yourself: anything inside your brief that breaks no rule in this file.
Just decide and go on. Do not write it up: a PR holds code, not notes.
Your brief was planned against the ADRs before you got it, so a conflict should be rare.
If you still hit one, the plan missed something: stop and hand it back, do not
work around it. Name what the work contradicts:
- Gate 1, architecture: the task cannot be done without breaking an ADR, a rule
  above or the approved architecture map, or it needs a new boundary, port or
  contract. Report: the rule (file and line), why it blocks, two ways out.
  An architecture review by fresh agents decides, if the way out is reversible
  and stays inside the approved decisions. The decision is recorded outside the repo.
- Gate 2, owner: see the next section. Nobody else decides these, and an
  architecture review may not decide them either.
A red check is never a judgment call. If unsure which gate applies, use the higher one.

## Only the owner decides
- A change to the product vision, the roadmap or an already approved decision or ADR.
- Anything hard to reverse, anything that costs money, anything sent outside.
- Any change to this file, .github/, ESLint, tsconfig or secret-scanning config.
- Turning off, weakening or narrowing any check, or raising a suppression baseline.
- The security model: tokens, origins, approvals, what an external agent may reach.
- A new network-facing capability or a new kind of stored user data.
- Deleting Keychain items or changing on-disk data formats.
Stop and ask; do not work around it.

## Git
Never commit to main, force-push, or use --no-verify.

## Docs
The repo holds code, README, this file, short ADRs, GOTCHAS.md, SECURITY.md and
the generated architecture map. Plans, specs, research and decision logs live
outside the repo. Do not name people in repo text.
