# External agents

Engine can hand coding work to a coding agent on the user's machine through the bridge. The feature
is off by default, and while it is off it registers nothing: no `/bridge` socket and no tools.

## Sub-features

- `F10.off`: with the feature off, `/bridge` answers 404 and the brain is offered none of its tools.
- `F10.on`: with `AGENTIC_EXTERNAL_AGENTS=1`, `/bridge` upgrades (101) and the brain is offered the project and coding-agent tools.
- `F10.turn`: a turn through the stand-in coding-agent CLI, plus the bridge and headless behaviour (the feature's own daemon tests).
- `F10.real-agent` (manual): the real coding-agent CLI on the user's machine.

## How to get to it (user POV)

- Settings → General → Advanced → external agents (an environment switch for now). Then ask Engine to work on a project.

## Driving it with verify.ts

Preconditions:

- `doctor` is all PASS.

Steps:

- **Off and on (`F10.off`, `F10.on`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F10`.
  - It starts two instances, one off and one on, and on each upgrades `/bridge` and runs one turn.
  - Observe: off gives 404 and on gives 101. The tools offered only when on are `projects_list`, `open_project` and the coding-agent tools.
  - Evidence: `F10/tools-offered.json`, `F10/model-requests.json`.
- **Turns (`F10.turn`).** The flow runs the feature's daemon tests (external agents, headless, bridge). Observe: `N pass 0 fail`. Evidence: `F10/bun-test-output.txt`.
- **Real agent (`F10.real-agent`).** Manual, and only if the owner wants it. It calls a real, possibly paid, agent.

## Gotchas

- The flow never starts a real coding agent. Every instance of the skill gets `AGENTIC_CLAUDE_BIN=/usr/bin/false` (`CLAUDE_STAND_IN` in `instances.ts`): the feature sees a coding-agent CLI installed, and running it does nothing. Without it, `F10.on` would depend on (and could start) the owner's own CLI, and `uv`'s folder, which often holds that CLI, is off the daemon's PATH. The daemon tests use their own stand-in CLI.
- Tool names here are what the daemon offers. They are observed at run time and never written into this repo's code (vendor names stay in adapters).
