# Security

## Reporting a vulnerability

Please report it privately through GitHub's private vulnerability reporting on this repository
(Security tab → "Report a vulnerability"). Do not open a public issue for a vulnerability.

## Security model (what the code does today)

- The daemon binds to `127.0.0.1` only.
- A per-install token is created at first start (`auth-token` in the data dir, `~/.agentic-engine` by default). The main and voice WebSockets need it and an Origin on the allowlist (a request with no Origin is refused). With voice off in Settings, `/voice` refuses every socket and an open one is closed.
- Every route is in the route table (`packages/contracts/src/http-routes.ts`) with an auth level, applied by the kernel router. The settings, connectors, memory, rituals, proactive and tasks routes check the Host header and the token; they accept a request that sends no Origin header and refuse one whose Origin is not on the allowlist. Their CORS headers answer only allowlisted origins. The connector OAuth callback is checked by its sign-in state instead of the token.
- API keys and sign-in records live in the macOS Keychain (service `agentic-engine`); the
  packaged app reads them from nowhere else. A dev daemon (`AGENTIC_ENV=dev`) also accepts a key
  from the environment or `.env`. Daemon log lines pass through a redactor before they are written.
  Limits of the redactor: it does not catch a secret that its sender splits, encodes or re-cases,
  and it does not cover `console.dir` and `console.table`. Voice in Cloud sends what the microphone hears as speech, or everything Engine says aloud, to the service chosen in Settings, over https only (http on this Mac), without following redirects. A spoken yes approves a request or card also when such a service heard it, so its transcript is trusted for that. The key of a custom service is bound to its address; one at 127.0.0.1 or [::1] gets none.
- External agents (Claude Code bridge and workers) are off unless the daemon starts with `AGENTIC_EXTERNAL_AGENTS=1`. Off, they register nothing. On, their `/bridge` socket needs the token and refuses any Origin.
- Background tasks: code decides about every step right before it runs (`domains/tasks/decide.ts`), by the mode in Settings. In Auto (default) a task changes any file in an allowed folder and uses remote connectors without asking, even when a text it read led it there. Manual asks for each change, unless the person allowed changes for this task, and for each connector action. Connector tools marked read-only and not destructive do not ask; in both modes actions marked destructive and connectors that are local programs ask, and the person's own choice for a tool wins.
  A file or folder not yet allowed waits for a card; the answer needs the token and covers that call, that file until the task gives its result, or, if the person says so, its folder. Engine's data, system, home and hidden folders are closed.
  A task asked for in or right after a turn that read outside text runs nothing before its card is answered; a message to a task that exists does not wait for one.
  Tasks open only https addresses from the person's words, search results and pages they read (5 such links after private data); private addresses are refused, also on redirects. Open: the model's provider sees what a task reads, and changes have no copy.
- Seeing the screen: Engine reads the front window through macOS Accessibility, as text and positions, never as a picture: when the user asks about the screen, and while the user speaks for five minutes after that. The edge of the screen glows meanwhile. The text goes to the chosen model as outside text. Password fields and the password apps listed in `packages/mac-helpers/windows/src/closed.rs` are never read; terminals, code editors and System Settings only when the user asks. Known limit: a secret shown in any other window is read like the rest.
- Controlling the Mac is off until the person turns it on with a button. One yes covers one piece of work in this conversation; it ends, and the helper is stopped, when the conversation closes, on Stop, or after five minutes without actions. Password apps, System Settings, terminals, code editors, automation apps and Engine's own windows are closed to it; background tasks cannot use it. What sends, pays or deletes needs a button press each time. Known limits: the model decides which press is such a one, so a mistaken or misled model can press Send as an ordinary button during allowed work; Finder and browsers are not closed; both helpers use Engine's own Accessibility permission, so a program that takes over Engine has it too.
- In Manual and Auto a task's commands start only through the kernel's macOS sandbox door, which opens the allowed folder, a temporary home and system tools, and the internet
  (port 443, any address) only after a yes for that folder. A task that starts a server gets one free port of this Mac for it. If its check at start fails, commands are refused. Known limits: ADR-0027.
- In Bypass (Settings, after a warning) commands run as the person without a sandbox: they can read keys, change any file and send data anywhere. A program that such a command left outside its process group goes on after Bypass is turned off. The other steps also lose the limits above, except these: file steps cannot touch Engine's data, only public https addresses open, a connector tool the person set to ask or off stays so, and a task or message after outside text waits for a card.
- Tests cannot start `security`, so they never reach the real Keychain. The guard does not
  recognise a program name known only at run time (a shell variable, a renamed copy).
