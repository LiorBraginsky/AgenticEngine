# Agent decisions 2026-12-10: talk to Claude Code with no terminal (phase 1b)

Spec: `orchestration/docs/specs/claude-code-headless-voice.md` (accepted-by-agent).

| Decision | Why | What Lior should check |
|---|---|---|
| Lane heavy, chosen by the agent | The daemon now starts a local agent process with file access, and a new setting (`claudeCode.folder`) is stored | — |
| Headless `claude -p` (stream-json) instead of auto-starting an interactive session with the channel | Channels need a TTY and always show 3 safety dialogs (folder trust, server consent, dev-channels warning); answering them from code would bypass Claude Code's own safety prompts | Say a turn in "Talk to Claude Code" with no terminal open; it should answer in Engine's voice |
| Uses the user's own unmodified `claude` and its own sign-in; Engine never reads tokens; no Agent SDK with OAuth | Anthropic's Legal and compliance page (read 2026-12-10) allows an end user signing in to the unmodified binary with their own subscription, and forbids third-party login or credential routing | Residual risk: the same page says product developers should use API keys. Re-check before a public release; README must say it uses your own Claude Code |
| `--permission-mode auto --permission-prompts none` | No person can answer a terminal prompt; risky actions are denied instead of hanging. Voice approvals come later | Ask for something that needs approval (e.g. a push) and confirm it is refused, not done |
| Default folder `<dataDir>/claude-workspace` (0700), `claudeCode.folder` in settings.json overrides | Zero setup; never runs in the home folder by default | To work on a repo, set `"claudeCode": {"folder": "/Users/lior/…"}` in settings.json (Settings UI field is a follow-up) |
| Child env is minimal (HOME, USER, LOGNAME, SHELL, LANG, LC_*, TMPDIR, TERM, PATH with installer dirs) | No daemon token/ports or provider keys leak into the agent | — |
| Session id logged at info (not content), resumed after a crash with `--resume` | Lets Lior open the same session in a terminal | `claude --resume <id>` from the log |

Unproven (needs Lior's Mac): stream-json input on his CLI version, `--permission-prompts none` support, sign-in picked up by the GUI-started daemon, latency, the auto-mode classifier in the workspace.

## After review (code review + security review, both 0 blockers)

Fixed: session id must not read as a flag (`--resume`); EPIPE on flush can't crash the daemon;
relative PATH entries dropped; resolved binary path logged; stdout drained before exit handling
(an error result followed by an immediate exit is still spoken); `/` and the home folder refused as
the workspace; temp dirs cleaned in tests. `bridge_status.connected` now means "a turn can reach
Claude Code" (voice-wire doc updated). Reviewer spike: the real CLI (2.1.341) accepts the exact
argv and stdin line, stays alive across turns; `--permission-prompts` needs CLI ≥ 2.1.259.

Accepted risks (Lior to review):
- **Voice prompt injection**: anyone audible to the mic can instruct an auto-mode agent with file
  and shell access in the folder. Gates: the explicit "Talk to Claude Code" switch, auto mode's
  classifier, `--permission-prompts none`. Follow-up: push-to-talk / confirmation in this mode.
- **Spoken results are not redacted** (a secret Claude read may be said aloud).
- **No `--bare`** (it would drop subscription sign-in), so a configured folder's own hooks and
  `.mcp.json` servers run without Claude Code's trust prompt, as in any `claude -p` run. The
  default workspace has none. The folder is set by the user in settings.json (also writable via
  the token-gated PUT /settings, i.e. by the overlay).
- `AGENTIC_CLAUDE_BIN` and the installer dirs (incl. `/usr/local/bin`) are trusted; same user.
- A channel connecting while a headless run is busy: its pending answer is still spoken.

## Voice approvals (spec claude-code-voice-approvals, accepted-by-agent)

| Decision | Why | What Lior should check |
|---|---|---|
| `--permission-prompt-tool` via an Engine MCP server instead of `--permission-prompts none` | Lior asked for voice yes/no; documented CLI contract | Ask Claude Code to `git push` in the workspace; Engine should ask "Say yes or no" |
| Daemon IPC over a Unix socket in `<dataDir>/run` (0700/0600 + per-run secret), not a TCP endpoint | No new network listener; the token/Origin model is untouched | — |
| Next spoken turn = answer; strict yes (whole short utterance), lenient no; unclear twice = deny; 2 min timeout = deny | A misheard yes must not run a risky command | Say "yes, but first…" → it should ask again |
| Yes/no word list in en/uk/ru | The product's current languages; not model tuning. Other languages fall to "unclear" → deny | — |

Accepted risk: someone audible to the mic can answer "yes". Gates: the explicit Claude Code mode, the question is said aloud first, strict yes. Follow-up: Allow/Deny card on screen.

Review of the first cut (code + security, 2 blockers each, fixed): (B1) a command could be cut,
split or stripped by speech so the user approved what they never heard → now only verbatim,
one-sentence, plain commands are voice-approvable, everything else is denied with a "split it"
message; (B2) an answer could predate the question (narration "say yes", talking over it) → the
question is spoken alone and only a turn begun after it finished playing counts. Also: a dead
engine_approve connection withdraws its question; allow echoes `updatedInput`.

Second re-review (3 blockers, fixed): an unparseable/cut or over-long input was asked as the
bare tool name; newlines were flattened into spaces; unspoken input fields (MCP tools) → now an
allowlist of tools and keys, the raw value must be plain, a cut input is denied; and a re-asked
question started from the cut callback lost ownership of the speech → `cancelSpeech` clears the
current job before reporting (regression test in voice-session.test.ts). TTS failure is now "not
heard"; a 300 ms margin after the audio ends; an already-withdrawn request is denied at once.

Third re-review (2 blockers, fixed): `..` in a path read as "in the project" → `.`/`..` segments
denied; punctuation-only tokens were not heard ("rm -rf / tmp") → the command and path are now
spelled out ("rm dash rf slash tmp"), so what is heard is what runs. Also denied: writes to files
that change the agent's rights or the shell (.claude/, .git/, .mcp.json, .vscode/, .husky/, *rc,
shell profiles). Nothing is spoken over or into a question; an answer begun before the question was
heard makes Engine ask again (bounded). Open (logged): a retracted "yes" ("yes… wait, no") still
approves; `startedAt` is VAD time (slightly late; 300 ms margin); the English question is read by
the reply-language voice (unproven on Lior's voice).

Fourth re-review (2 blockers, fixed): argument boundaries were not heard ("rm -rf ./ x" sounded
like ./x) → punctuation alone or at an argument's edge is denied; the deny list is now
case-insensitive (APFS) and covers .ssh/.config/login files; commands are ASCII only; Claude's
words are not spoken at all while a question waits for its answer.

Fifth re-review (3 blockers, fixed by narrowing): words that sound like spelled punctuation, a dash
inside a word vs a flag, and upper/lower case were not distinguishable by ear → voice approval now
covers only a small command grammar: lowercase words, "/" and "." inside a token (said "slash",
"dot"), flags "-x"/"--word" said "flag x"/"double flag word", single spaces; reserved words
(dash, slash, dot, underscore, flag, double) are refused; everything else is denied with a message
telling Claude which commands can be voice-approved. Paths: absolute, components of letters/digits
joined by . _ - (said as words). Claude's words are not spoken while a question waits
(quietWhileAsking, unit-tested).

Sixth re-review (1 blocker, fixed): argument boundaries were not heard ("rm -rf src2" vs
"rm -rf src 2") → arguments are separated by the spoken word "space" (reserved); a property test
decodes the spoken text back to the command (one-to-one). Paths keep case (APFS is
case-insensitive by default; logged).

More accepted risks: file tools say the path, not the new content (a write outside the project
is named as such). Underscores and quotes make a request not voice-approvable (denied). the agent (same user) can read the MCP config secret and make Engine speak a
fake question or hold the single question slot; it cannot answer. Speaker echo of "Say yes or no"
parses as unclear. **Lior should confirm in the thread that a spoken yes may approve Claude Code
actions** (before: every prompt was denied); merge waits for that.

### PR 201, round 7 should-fixes (head after 6786705)
- A deadline timer now runs from `ask()` itself (answer window + 45 s for speaking), so a stalled TTS stream can't leave a question pending and block every later prompt.
- The property test's alphabet now includes the reserved words (space, flag, dot, double, slash, dash), so it checks that refusing them is what keeps speech one-to-one.

### Settings: Claude Code project folder (light lane, agent-chosen)
- Settings → General → "Claude Code · Project folder" edits `claudeCode.folder` (empty = Engine's own workspace). Text field, not a native folder picker: a picker needs the Tauri dialog plugin and a wider capability, left for later. The daemon already validates the path and refuses /, home and above home at session start; read per start, so no restart.
- Unproven on Mac: the field in the real Settings window, and that a new folder is used on the next "Talk to Claude Code".

### PR 201: Lior's OK
- 2026-12-10 18:21Z Lior chose "Так, мерджити" on the decision card: a spoken yes may approve Claude Code permission prompts. Live check still wanted on his Mac (see "Unproven" in the spec).

## Claude Code as a tool of Engine's brain (spec engine-claude-code-tool, heavy lane)

- Why: Lior's live test 2026-12-10 21:14 Kyiv (item 6). The palette's "Talk to Claude Code" read Claude Code's raw answer aloud (hard to follow in Ukrainian) and did not show the pill. He wants: voice hotkey, talk to Engine, "go to Claude, do X".
- Decision (accepted-by-agent; Lior described the behaviour himself): palette command removed; brain tools `claude_code` (returns at once) and `claude_code_status`; Claude Code's report is summarized by the turn's brain model in the user's spoken language and said politely (never over a reply, the user or a waiting permission question; gives up after 2 min, report stays in status). Spoken yes/no for permission questions now works in Engine mode too. A brain reply never cuts a permission question (the reply's text still shows).
- New capability, security: the brain can start an auto-mode agent with shell access. Guard: refused in a turn where a connector result, a memory search or Claude Code's own report already reached the model (injection path). Accepted risks: memory facts in the system prompt and earlier turns' history are not counted as untrusted; Claude Code's own permission prompts stay voice-approved (PR 201) and auto mode applies.
- Review round 1 (code + security, separate): 1 blocker each, the same one: a spoken answer to a connector card put that connector's result into the turn without tainting it; fixed (`untrustedSeen` starts true when a spoken outcome is present) with a test. Also fixed: Engine's replies stay quiet while a heard question waits for its answer (an echoed "yes" could otherwise approve); the report can't close its own tag in the summary input; a spoken Claude Code turn and a brain task never share the process; daemon stop aborts summary calls and stops the tool first.
- Data flow (new): the task and up to 2000 characters of Claude Code's report go to the brain model's provider (summary call; and through `claude_code_status`). The report may quote project files. Same provider the user already talks to; nothing is logged at info level (no task, report or prompt in logs).
- Accepted risks: connector tool descriptions (MCP tool poisoning) are in every round's tools and are not counted as untrusted; a deterministic "the user named Claude" check was rejected (per-language word lists, STT spellings). The summary runs on the model of the turn that started the task (a settings change mid-task is not picked up).
- Pre-mortem (fresh): 3 blockers, all addressed: per-task result waiters in HeadlessClaudeCode (no mixing with the dev voice target); speech priority (exclusive > reply > polite); a swallowed answer ends its TurnTaker turn.
- Unproven (needs Lior's Mac): the real brain choosing the tool from "піди в Claude, зроби …"; the summary's language and voice; answering a permission question while in normal mode; what Lior hears when voice is off.
