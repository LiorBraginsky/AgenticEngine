# Agent decisions 2026-12-11: Engine as master agent over projects (slice 1)

Spec: `orchestration/docs/specs/engine-master-agent.md` (accepted-by-agent; Lior asleep, standing
"decide yourselves" of 2026-12-09).

| Decision | Why | What Lior should check |
|---|---|---|
| Lane heavy, chosen by the agent | Several auto-mode agents at once, approval routing changes, new stored user data | — |
| Project registry in `<dataDir>/projects.json` (0600): paths, cleaned names, sources, last activity, IDE, Claude Code session ids | Lior: projects live in Engine's internal data, no path field. New kind of stored user data (paths + session ids, no content) | Look at the file after a "what am I working on?" |
| Discovery from `~/.claude/projects` (cwd from the first 64 KB of the newest session only), JetBrains `recentProjects.xml`, git repos under usual code folders (depth 3) | These are where his projects are; all local, read-only, bounded | Does the list match what he works on? Anything missing (VS Code recent isn't read yet) |
| Continue the project's last session; a session Engine did not start is continued as a copy (`--fork-session`) | Never two writers on one transcript the user may have open in a terminal | "continue my last session in X": the answer should know that session's context |
| At most 5 workers, idle 15 min → closed (session kept, next task continues it); 6th closes the oldest idle one, all busy → refused | Lior: 3 to 5 projects in parallel, old ones cleaned up under the hood | Run tasks in 2 projects at once |
| `open_project` = `open -a <app> <registry path>`, fixed app list, default the project's last JetBrains IDE else Finder | The brain never passes a path; argv only | "open AgenticEngine in WebStorm" |
| Project names reduced to letters/digits/space/`._-` (≤48); the list and a lookup's candidates are marked untrusted, and "one Claude Code start per turn" stays | Security review: not marking them, or allowing one start per project per turn, would narrow the injection guard, which is Lior's call. So nothing was narrowed: "what am I working on?" lists; the next turn ("run tests in shop") hands over by name | Two-step flow by voice feels OK? If he wants list + hand-over in one sentence, that is a guard change for him to approve |
| Claude Code may now run in any discovered repo (not only the workspace or a typed folder) | That is the feature; in `-p` mode a repo's own hooks / `.mcp.json` run without the trust dialog, as before for the typed folder | Follow-up: confirm the first time Engine works in a discovered project? |
| Per-worker approval secret; question starts "Project X." (≤3 words) when >1 worker is open; still one question at a time (second denied, "try again in a minute") | The user must know which project asks; a queue is a follow-up | Two projects asking at once |
| Failed resume: the same turn is resent once to a new session; the dead id is forgotten | Pre-mortem ran the real CLI 2.1.345: a missing session gives an error result with a fresh never-saved id and exit 1, no init | "continue my last session in X" for a session he deleted |
| Engine-tool rounds per turn 2 → 4 | list → open → hand over (+ status) in one spoken request | — |
| Settings "Claude Code → Project folder" field removed; `claudeCode.folder` stays in the schema as a legacy seed (default project while set) | No path field (Lior); old settings.json keeps working | Settings → General has no Claude Code card |
| Any exit before the first init while continuing a session counts as a failed resume (also a crash): the session link is forgotten and not offered again; an error held this way kills the process so the retry always runs | Keeps a worker from hanging or retrying a dead id forever; cost: a crash at start loses the link to that session | — |
| Engine-tool rounds per turn 2 → 4 (a limit, not a guard: the untrusted-text refusal and one start per turn still hold) | Open → hand over → status in one request | — |
| Pre-mortem ran after the code (not before) | Same-night slice; its 2 blockers (failed resume saved as a session; stub session files) and the code review's (no worker after stop) were fixed before merge | — |

Unproven (needs Lior's Mac): discovery on his real disk (JetBrains config path and xml shape,
session store layout), `--fork-session` with stream-json on his CLI version, `open -a WebStorm`,
latency with several workers, the spoken "Project X." prefix.
