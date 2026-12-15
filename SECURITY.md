# Security

## Reporting a vulnerability

Please report it privately through GitHub's private vulnerability reporting on this repository
(Security tab → "Report a vulnerability"). Do not open a public issue for a vulnerability.

## Security model (what the code does today)

- The daemon binds to `127.0.0.1` only.
- A per-install token is created at first start (`auth-token` in the data dir, `~/.agentic-engine` by default). The main and
  voice WebSockets need it and an Origin on the allowlist (a request with no Origin is refused).
  The settings, connectors, rituals and speak-first HTTP routes check the Host header and the
  token; they accept a request that sends no Origin header and refuse one whose Origin is not on
  the allowlist.
- The memory routes (`/memory/*`) check the Host header and the token on reads and writes; their
  CORS headers answer only allowlisted origins. `/history.html` is a static page served behind the
  Host check alone and shows data only after the token is entered in the page. The connector OAuth
  callback is checked by its sign-in state instead of the token.
- API keys and sign-in records live in the macOS Keychain (service `agentic-engine`); the
  packaged app reads them from nowhere else. A dev daemon (`AGENTIC_ENV=dev`) also accepts a key
  from the environment or `.env`. Daemon log lines pass through a redactor before they are written.
- External agents (Claude Code bridge and workers) are off unless the daemon starts with
  `AGENTIC_EXTERNAL_AGENTS=1`. Off, they register nothing. On, their `/bridge` socket needs the
  token and refuses any Origin.
