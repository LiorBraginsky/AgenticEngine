# Access

Only the overlay may talk to the daemon: every route needs the token, and a page from another site
is refused by its Origin. The one route without a token (the OAuth callback) refuses an unknown
sign-in. Sockets follow the same gates.

## Sub-features

- `F9.no-token`: every token route in the route table answers 401 without the token.
- `F9.foreign-origin`: every token route answers 403 to a foreign site's Origin, even with the right token.
- `F9.tokenless`: the tokenless OAuth callback refuses an unknown sign-in state (400).
- `F9.sockets`: `/`, `/voice` and `/bridge` refuse the upgrade without the token (401) and from a foreign Origin (403). With the token and the right Origin they open (101), which is the control.

## How to get to it (user POV)

- Nothing to click: this is what stops a web page in the user's browser from reaching Engine on `127.0.0.1`.

## Driving it with verify.ts

Preconditions:

- `doctor` is all PASS. The flow's daemon runs with voice and external agents on, so that every socket route exists.

Steps:

- **Routes (`F9.no-token`, `F9.foreign-origin`, `F9.tokenless`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F9`.
  - Every HTTP route of `HTTP_ROUTES` (`@agentic/contracts`) is asked, with its parameters filled in: once without the token, and once with the token and `Origin: https://evil.example`. GET routes are also asked with the token, as the control.
  - Observe: the lists of routes that answered otherwise are empty.
  - Evidence: `F9/http-routes.json`.
- **Sockets (`F9.sockets`).** Observe `{"/":{"noToken":"401","foreignOrigin":"403","overlay":"101"}, …}` for `/`, `/voice` and `/bridge`. Evidence: `F9/ws-upgrades.json`.
- **On the launched instance.** `doctor` already checks the 401.

## Gotchas

- Do not send writes with the right token in a sweep. A `POST /settings/reset` or similar would change the instance. The flow sends the positive control only for GETs.
- Socket routes are in the route table too. Ask them as upgrades, not as plain GETs (a plain GET answers 401 for every header set).
- The `/bridge` socket takes no Origin from a coding agent. The overlay Origin is used here only as the control.
