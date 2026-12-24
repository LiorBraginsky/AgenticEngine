# Security

## Reporting a vulnerability

Please report it privately through GitHub's private vulnerability reporting on this repository
(Security tab → "Report a vulnerability"). Do not open a public issue for a vulnerability.

## Security model (what the code does today)

- The daemon binds to `127.0.0.1` only.
- A per-install token is created at first start (`auth-token` in the data dir, `~/.agentic-engine` by default). The main and
  voice WebSockets need it and an Origin on the allowlist (a request with no Origin is refused).
  With voice off in Settings, `/voice` refuses every socket and an open one is closed.
- Every route is in the route table (`packages/contracts/src/http-routes.ts`) with an auth level,
  applied by the kernel router. The settings, connectors, memory, rituals, proactive and tasks
  routes check the Host header and the token; they accept a request that sends no Origin header and refuse one whose Origin is not
  on the allowlist. Their CORS headers answer only allowlisted origins. The connector OAuth
  callback is checked by its sign-in state instead of the token.
- API keys and sign-in records live in the macOS Keychain (service `agentic-engine`); the
  packaged app reads them from nowhere else. A dev daemon (`AGENTIC_ENV=dev`) also accepts a key
  from the environment or `.env`. Daemon log lines pass through a redactor before they are written.
  Limits of the redactor: it does not catch a secret that its sender splits, encodes or re-cases,
  and it does not cover `console.dir` and `console.table`.
- External agents (Claude Code bridge and workers) are off unless the daemon starts with
  `AGENTIC_EXTERNAL_AGENTS=1`. Off, they register nothing. On, their `/bridge` socket needs the
  token and refuses any Origin.
- Background tasks: code decides about every step right before it runs (`domains/tasks/decide.ts`). A file or folder not yet allowed waits for a card; the answer needs the token and covers
  that call or, if the person says so, its folder. Engine's data, system, home and hidden folders are closed. A task asked for in or right after a turn that read outside text runs nothing
  before its card is answered. Tasks open only https addresses from the person's words, search results and pages they read (5 such links after private data); private addresses are refused,
  also on redirects. Open: the model's provider sees what a task reads, and changes have no copy.
- In Manual and Auto a task's commands start only through the kernel's macOS sandbox door, which opens the allowed folder, a temporary home and system tools, and the internet (port 443, any
  address) only after a yes for that folder. If its check at start fails, commands are refused. Known limits: ADR-0027. In Bypass (Settings, after a warning) they run as the person without a
  sandbox: they can read keys, change any file and send data anywhere. A program that such a command left outside its process group goes on after Bypass is turned off.
- Tests cannot start `security`, so they never reach the real Keychain. The guard does not
  recognise a program name known only at run time (a shell variable, a renamed copy).
