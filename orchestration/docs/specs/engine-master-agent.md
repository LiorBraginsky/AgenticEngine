---
status: accepted-by-agent
date: 2026-12-11
lane: heavy (agent-chosen: daemon starts several auto-mode agents; approval routing; new stored user data)
extends: engine-claude-code-tool.md (PR 206), claude-code-headless-voice.md (PR 198), claude-code-voice-approvals.md (PR 201)
---

# Engine as master agent over the user's projects

## Problem (Lior, 2026-12-11 00:54 Kyiv)

The Claude Code bridge works in ONE folder typed into Settings. Lior's real use: "look at which
projects I work on now" → Engine lists them → "go into X, open it in WebStorm, start working,
deploy it" or "find my last session with X and continue". Today one project, tomorrow another,
sometimes 3 to 5 in parallel. The Engine he talks to is not a session but a **master session /
super-assistant**, built much like a Claude Code Project: an agent like the coordinator that runs
other sessions and threads under the hood. The user never sees them; old ones are closed and
cleaned up. No path field: this lives in Engine's internal data.

## Non-goals (this slice)

- No UI for projects or sessions (voice and palette text only). No several tasks in one project
  at once (that needs git worktrees). No harness other than Claude Code. No visible sessions
  (claude.ai / phone). No deploy logic of our own: "deploy" is a task for the project's agent.

## The model

| Claude Code Project (what Lior uses now) | Engine |
|---|---|
| Coordinator: the one the person talks to | **Master agent** = Engine's brain (any model, provider layer) |
| Threads, one per piece of work | **Workers**: one headless Claude Code per project (later: per task) |
| Project memory | **Project registry** (`<dataDir>/projects.json`) + Engine's memory |
| Coordinator summarises threads in chat | **Reporter**: a worker's result is summarised by the brain model and said when Engine is quiet |
| Threads resolved and cleaned up | **Pool**: idle workers closed, at most N alive, sessions kept for resume |
| Permission prompts in a thread | **Approval router**: each worker's prompt reaches the user by voice, named by project |

The master agent never does project work itself: it finds the project, hands over a
self-contained task, and reports. Workers never talk to the user directly; only their summarised
result does, through the master.

```
voice / palette ─► Engine brain (master) ─ tools ─► projects_list · open_project
                         │                          claude_code(task, project?, new_session?)
                         │                          claude_code_status
                         ▼
                 ProjectSessions (pool, ≤5)  ──►  HeadlessClaudeCode per project  (claude -p, cwd = project)
                         │                              │ permission prompt (engine_approve, per-worker secret)
                 ProjectRegistry ◄── discovery          ▼
              (<dataDir>/projects.json)          ApprovalHost → VoiceApprovals ("Project X. Claude Code wants to …")
```

## Project registry

- Sources (read-only, bounded): Claude Code's session store `~/.claude/projects/*/*.jsonl`
  (`CLAUDE_CONFIG_DIR` honoured): the newest session per folder, its id, and its `cwd` from the
  first 64 KB only; JetBrains `recentProjects.xml` (folder + which IDE + activation time); git
  repos under usual code folders (`~/WebstormProjects`, `~/Projects`, `~/Developer`, … depth 3, at
  most 4000 folders visited). Plus Engine's own workspace and the legacy `claudeCode.folder`.
- Stored per project: id (sha256 of the path, 12 hex), path, cleaned display name, sources, last
  activity, IDE app, the last Claude Code session (id, time, started by Engine or not) and the last
  20 session ids Engine started. Never file contents or message text. File 0600, atomic writes,
  at most 300 projects, zod-parsed on load (an id that does not match its path is dropped).
- Discovery runs lazily (a list or a lookup by name) at most once a minute.
- The disk root, the home folder, folders above home and missing folders are never listed.

## Workers and sessions

- One `HeadlessClaudeCode` per project (PR 198 runner unchanged in kind): cwd = project folder,
  auto mode, voice approvals, minimal env.
- Continue by default: the project's last session (the newest of the folder's 5 newest session
  files that has a user or assistant line with a `cwd`). A session **Engine started** is resumed as is
  (`--resume id`). A session the **user** started (maybe still open in their terminal) is resumed
  as a copy (`--resume id --fork-session`), so two processes never write one transcript. The copy's
  new id is recorded as Engine's own. `new_session: true` starts fresh. A session that can't be
  resumed (the real CLI prints an error result with a never-saved id and exits, no init line) is
  forgotten in the registry, and the same turn is sent once more to a new session, so the task is
  not lost. Only ids from `init` or a successful result are kept. Known gap: if the user resumes
  Engine's copy in their terminal, Engine resumes it without forking (two writers).
- Pool: at most 5 workers alive; a 6th closes the least recently active idle one; if all 5 are
  working the task is refused ("wait for one to finish"). A worker idle 15 minutes is closed
  (checked every minute); its session stays in the registry, so the next task continues it.
- "Current project": the last one Engine worked on or opened. `claude_code` without `project`
  goes there; with none yet, to the legacy folder if set, else Engine's workspace.

## Tools of the master (brain)

- `projects_list(query?)` → up to 20 projects: name (twins told apart by parent folder), id,
  "today / yesterday / N days ago", IDE, whether a session can be continued, whether a worker is
  open or working. Names only, never paths. The result is marked **untrusted** (folder names come
  from disk), so no agent starts in the same turn: "what am I working on?" lists, and the user's
  next turn ("run the tests in shop") hands over by name, which needs no list.
- `open_project(project, app?)` → `open -a <app> <path>` (argv, no shell) for a registry
  project only; app from a fixed list (JetBrains IDEs, VS Code, Cursor, Zed, Xcode, Finder,
  Terminal); default = the IDE that last opened it, else Finder. Makes it the current project.
- `claude_code(task, project?, new_session?)` → starts at once; still **one start per turn** (as
  before projects), so parallel projects are started over consecutive turns. A lookup that fails
  with candidate names is marked untrusted too.
- `claude_code_status()` → the current project's state, last task, last report (UNTRUSTED), and
  `others` for every other open worker.
- A turn may use up to 4 engine-tool rounds (was 2): e.g. open → hand over → status. The guards
  that matter (untrusted-text refusal, one start per turn) are unchanged.
- The project tools are declared only when Claude Code is installed (same gate as before).

## Approvals with several workers

Each worker's `--mcp-config` carries its own secret (per project id, per daemon run); the
approval socket maps the secret to the project, so the question uses that project's folder for
relative paths and, when more than one worker is open, starts with "Project <name>." (letters,
digits and spaces only, ≤ 40 chars). Still one question at a time: a second worker's prompt while
one waits is denied with "try again in a minute" (follow-up: a queue).

## Runtime coupling (gate 2)

Shared state, all in the daemon process: `VoiceApprovals` (one pending question for all workers);
`VoiceHub.announce` (reports and questions compete; reports wait politely); the bridge fallback
(Claude Code voice mode) forwards to the **current project's** worker; `projects.json` is written
only by the daemon. Producer → consumer test: `projects/master-agent.daemon.test.ts` (real daemon,
scripted brain, temp home with a git project and a session store, fake `claude`).

## Security notes

- The brain names projects; it never passes a path. A project is opened or worked in only if
  discovery or the user's settings put it in the registry.
- Folder names come from disk (a cloned repo can be named anything): names are reduced to
  letters, digits, space and `._-`, ≤ 48 chars, and every result that carries them is untrusted.
  The approval prefix says at most 3 words of the name. Folders ending in `.app` are not opened.
- Wider trust boundary (security review): `claude -p` can now run in any discovered repo, whose
  own `.claude` hooks and `.mcp.json` run without Claude Code's trust dialog, as in any `-p` run.
  Before, only Engine's workspace or a folder the user typed. Logged; follow-up: confirm the first
  time Engine works in a project it found by discovery.
- Session ids pass a strict pattern before any command line. Session transcripts are read only
  for `cwd`. Approval secrets are per worker; an unknown secret is refused.
- New stored user data: `projects.json` (paths and session ids). Decision log entry.

## Later slices

1. Task-level workers: several tasks in one project via `git worktree`, cleaned up when merged.
2. Presence: the pill shows "3 projects working"; palette lists projects and workers; a spoken
   "what are my projects doing" digest.
3. Visible sessions: start workers as `claude --bg` (attachable) or with `--rc` so Lior can watch
   or take over on claude.ai / phone. Needs a spike: whether `--bg` asks TTY dialogs.
4. Other harnesses behind the same worker interface (Codex CLI, a local Ollama agent).
5. Cleanup policy for old Engine sessions and worktrees; per-project memory notes.
6. Portable core: the same master on mobile talks to the Mac daemon's workers.

## Open questions for Lior (non-blocking)

- Default app for `open_project` when no IDE is known: Finder today. WebStorm instead?
- Should Engine continue a session the user still has open (copy) or always start fresh?
- Max 5 workers and 15 min idle: right numbers?
