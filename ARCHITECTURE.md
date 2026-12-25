# Architecture map (generated from code by `bun run map`; do not edit by hand)

Arrows are import edges of non-test files, aggregated per app, domain and package; dotted arrows mean "starts as a process". Rule: dependencies
point down (apps -> domains -> kernel -> contracts); a domain is imported only through `apps/daemon/domains/<domain>/index.ts`, the kernel only through `packages/kernel/src/index.ts`.
Exceptions to the checked rules (doors, domain order, kernel door, domain to app) are listed in `packages/e2e/src/arch/baseline.json`.
```mermaid
flowchart TD
  overlay["overlay"]; daemon["daemon"]; kernel["kernel"]; contracts["contracts"]; protocol["protocol"]; voice_wire["voice-wire"]; daemon_client["daemon-client"]; e2e["e2e"]; screen_helper[/"screen-helper (process)"/]; voice_worker[/"voice-worker (process)"/]
  subgraph domains["domains, lowest first: secrets < models < memory < connectors < settings < providers < screen < voice < bridge < proactivity < projects < tasks < rituals < evals"]
    secrets["secrets"]; models["models"]; memory["memory"]; connectors["connectors"]; settings["settings"]; providers["providers"]; screen["screen"]; voice["voice"]; bridge["bridge"]; proactivity["proactivity"]; projects["projects"]; tasks["tasks"]; rituals["rituals"]; evals["evals"]
  end
  overlay --> contracts & protocol & voice_wire & daemon_client
  daemon --> secrets & models & memory & connectors & settings & providers & screen & voice & bridge & proactivity & projects & tasks & rituals & evals & kernel & contracts & protocol
  secrets --> kernel
  models --> secrets & kernel & contracts
  memory --> secrets & models & kernel & contracts & protocol
  connectors --> secrets & models & kernel & contracts & protocol
  settings --> secrets & models & kernel & contracts
  providers --> secrets & models & memory & connectors & settings & kernel & contracts & protocol
  screen --> models & providers & kernel & contracts
  voice --> models & providers & kernel & contracts & voice_wire
  voice -.->|runs| voice_worker
  bridge --> models & connectors & providers & voice & kernel & contracts & voice_wire
  proactivity --> settings & voice & kernel & contracts
  projects --> models & providers & bridge & kernel
  tasks --> models & connectors & providers & proactivity & kernel & contracts
  rituals --> models & providers & proactivity & kernel & contracts
  evals --> models & memory & providers
  kernel --> contracts
  daemon_client --> contracts
  e2e --> daemon & secrets & kernel & contracts & protocol & voice_wire
  e2e -.->|runs| voice_worker
```
## Domains (a domain may import only lower domains, the kernel and the contracts packages)
| # | Domain | May import | Imports today |
| --- | --- | --- | --- |
| 1 | secrets | no domain | none |
| 2 | models | secrets | secrets |
| 3 | memory | secrets … models | secrets, models |
| 4 | connectors | secrets … memory | secrets, models |
| 5 | settings | secrets … connectors | secrets, models |
| 6 | providers | secrets … settings | secrets, models, memory, connectors, settings |
| 7 | screen | secrets … providers | models, providers |
| 8 | voice | secrets … screen | models, providers |
| 9 | bridge | secrets … voice | models, connectors, providers, voice |
| 10 | proactivity | secrets … bridge | settings, voice |
| 11 | projects | secrets … proactivity | models, providers, bridge |
| 12 | tasks | secrets … projects | models, connectors, providers, proactivity |
| 13 | rituals | secrets … tasks | models, providers, proactivity |
| 14 | evals | secrets … rituals | models, memory, providers |
## Routes (`packages/contracts/src/http-routes.ts`, 61 routes; auth level per route)
| Surface | Routes | Auth |
| --- | --- | --- |
| connectors | 12 | oauth-state 1, token 11 |
| memory | 6 | token 6 |
| rituals | 8 | token 8 |
| settings | 18 | token 18 |
| proactive | 6 | token 6 |
| tasks | 8 | token 8 |
| socket | 3 | socket 2, socket-local 1 |
