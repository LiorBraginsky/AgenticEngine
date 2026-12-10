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
| Project names reduced to letters/digits/space/`._-` (≤48); list not marked untrusted | So list → hand over works in one turn; a folder name can't carry markup or punctuation-heavy instructions. Accepted risk: a plain-word folder name still reaches the model | — |
| Per-worker approval secret; question starts "Project X." when >1 worker is open; still one question at a time (second denied, "try again in a minute") | The user must know which project asks; a queue is a follow-up | Two projects asking at once |
| Engine-tool rounds per turn 2 → 4 | list → open → hand over (+ status) in one spoken request | — |
| Settings "Claude Code → Project folder" field removed; `claudeCode.folder` stays in the schema as a legacy seed (default project while set) | No path field (Lior); old settings.json keeps working | Settings → General has no Claude Code card |
| Pre-mortem ran after the code (not before) | Same-night slice; findings applied before merge (see PR) | — |

Unproven (needs Lior's Mac): discovery on his real disk (JetBrains config path and xml shape,
session store layout), `--fork-session` with stream-json on his CLI version, `open -a WebStorm`,
latency with several workers, the spoken "Project X." prefix.
