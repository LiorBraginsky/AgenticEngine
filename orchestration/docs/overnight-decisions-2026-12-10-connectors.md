# Overnight decisions, 2026-12-10: connector health, OAuth check, notes and weather widgets

Lior was asleep and had said "decide yourselves, log it" (2026-12-09 23:23 Kyiv). Branch
`claude/connectors-health-widgets-1796861149`. Lane: light (agent-chosen); the security surface
moves (one new route, OAuth error handling, a new outbound call, a new stored file), so the PR gets
`/security-review` and a separate code review before merge.

| Decision | Why | How to undo |
|---|---|---|
| OAuth was checked against **real metadata** of the catalog's remote servers (fetched 2026-12-10 through a web fetcher, because this cloud box cannot reach them) and then **end to end against a strict loopback mock** of three shapes: DCR public client (Linear, Notion, Sentry, Atlassian), DCR confidential-only (Hugging Face), no DCR (GitHub). | No public MCP server lets an automated client sign in without a human on the consent page. The mock checks what real servers check (PKCE S256, registered redirect_uri, RFC 8707 resource, single-use codes, refresh rotation). | Delete `oauth.e2e.daemon.test.ts`. |
| **GitHub in the catalog uses a personal access token**, not OAuth. | GitHub's authorization server has no `registration_endpoint`: an app GitHub did not pre-register cannot sign in by itself, so "Sign in" would always fail. | Change the entry back to `auth: { type: "oauth" }` once Engine has a GitHub-registered client id. |
| `oauth/start` returns **409 `oauth_unsupported`** with "use an access token" when the server cannot register the app; other failures carry a plain message. The callback's `?error` (Deny) ends the flow with a constant page. | The panel can tell the user what to do instead of "the engine refused". | Revert the commit. |
| New route **`POST /connectors/:id/check`** (token, Origin, Host, CORS like every `/connectors` route): drops the connection and its 30 s failure backoff, reconnects, replies within 20 s. | "Check again" after the user fixes a problem (installs npx, re-adds a key), without waiting out the backoff or restarting. | Remove the route and the panel button. |
| Daemon **`Bun.serve` `idleTimeout` = 60 s** (was Bun's default 10 s). | Measured: Bun drops a request idle for 10 s, so `apps/call` (up to 45 s), `check` (20 s) and `oauth/start` (15 s) could end as "Engine unreachable". | Remove the option. |
| "Check" on a **ready** connector only pings it; on a failing one it reconnects but **keeps a sign-in in progress**. A server that refuses a **user-given token** (Authorization header, e.g. GitHub PAT) is `error` / `key_rejected` ("add it again with a new token"), not `needs_auth`. | Review findings: Check must not kill calls in flight or break the consent page the user has open; Sign in cannot fix a bad PAT. | Revert the commit. |
| `ConnectorView` gains optional **`error_kind`** and **`checked_at`** (daemon ↔ overlay contract, not the frozen protocol). The overlay parses `error_kind` as text, so a newer daemon's kind shows the generic hint. | What to do depends on why it failed (not installed vs. offline vs. sign-in). | Drop the two fields. |
| **Notes widget stores user data**: `~/.agentic-engine/examples/notes.json` (dir 0700, file 0600, atomic write, zod-parsed, a bad file is moved aside, ≤ 500 notes × 2000 chars). The stdio child does not get `AGENTIC_DATA_DIR`, so a daemon on a custom data dir still writes notes under `$HOME/.agentic-engine`. `add_note` is not read-only, so it is **ask** (approval card); `delete_note` is app-only and ask (until the user sets it to Auto, Delete in the card is refused, as for `save_checklist`). | Notes that vanish on restart are useless; a plain local file matches how memory is stored. Honest annotations keep the approval gate meaningful. | Delete the notes tools and the file. |
| **Weather widget makes an outbound call**: the example SERVER (not the app) calls the keyless Open-Meteo geocoding and forecast APIs with the place name or coordinates the model gives. `weather` is read-only, so **auto**. Replies are size-capped and zod-parsed; 8 s timeout; the app's CSP stays `default-src 'none'`. | Free, no key, no account (Lior has no budget). The app never touches the network. | Remove the tool; or set it to Ask in Settings. |

Unproven, needs Lior's demo (gate 1):
- Settings → Connectors: a broken connector (e.g. a local server whose command is not installed) shows the reason, the hint and "checked … ago"; Check again turns it Ready after the fix.
- Sign in to Notion or Linear from the catalog: consent page in the browser, back to Settings, the row settles on Ready.
- GitHub from the catalog with a token.
- "Запиши нотатку …" → approval card → Allow → notes card; restart; "покажи нотатки" still shows it.
- "Яка погода в Києві?" → weather card with real Open-Meteo data (never called live from CI).
