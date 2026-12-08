# Research findings

When a design question turns on **external knowledge** the team does not have (best practice,
comparisons, ToS/policy/licensing, library or SDK capability), research it instead of guessing and
land a **cited report here**. Anyone can do it on demand (a web-search subagent, `/deep-research`,
or `/llm-council` for a cross-model check); it is not a pipeline stage. Lior and the implementing
thread decide from the evidence. For OS or SDK behaviour on Lior's machine, a quick local spike
beats research.

## Report convention
- File: `<YYYY-MM-DD>-<short-topic>.md`.
- Frontmatter: `title`, `date`, `triggered-by` (the feature/seam), `status: research` (not a spec/ADR).
- Body order: **(1) decision-oriented synthesis** (options · tradeoffs vs OUR constraints ·
  recommendation-if-evidence-supports, clearly separated from fact) → **(2) evidence** (every
  load-bearing claim CITED) → **(3) open / UNVERIFIED items** (single-source / stale / inferred).
- **Every load-bearing claim is `decision-grade` (corroborated) or `UNVERIFIED` — required distinction.**
- Cross-link: the spec/ADR that consumes a report links back to it; durable gotchas get promoted to
  `../known-gotchas.md` (product) or the root `CLAUDE.md` (process).
