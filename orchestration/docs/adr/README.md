# Architecture Decision Records

Only **current** decisions live here. When a decision is replaced, the old file is deleted (git
history keeps it) and the new ADR lists the old number under `supersedes:`. Numbers are never
reused, so gaps in the sequence are expected.

| ADR | Decision | Status |
|---|---|---|
| [0002](0002-ui-as-tool-calls.md) | UI is a tool call; widgets are the agent's hands | accepted |
| [0012](0012-conversation-and-memory-model.md) | Memory model: threads, shared fact store, transparency | accepted, implemented |
| [0013](0013-daemon-memory-write-http-surface-caller-auth.md) | Memory HTTP surface and token auth | accepted, implemented |
| [0014](0014-connection-model-persistent-ws-dismiss-thread-adoption.md) | Persistent connection, close = dismiss, client-minted thread ids | accepted, implemented |
| [0015](0015-intent-based-memory-forget.md) | Forget by explicit intent (only a fact) | accepted, implemented |
| [0016](0016-agent-memory-action-tools.md) | Agent memory tools and their guardrails | accepted, implemented |
| [0017](0017-embedding-provider-plane-and-egress-posture.md) | Local-first embeddings; egress rule for personal data | accepted, implemented |
| [0018](0018-portable-engine-core.md) | Portable Engine core with thin platform hosts | accepted, not built |
| [0019](0019-model-roles-and-provider-layer.md) | Model roles and a provider-agnostic model layer | accepted, not built |
| [0020](0020-realtime-voice-conversation.md) | Natural realtime voice conversation is the primary interface | accepted, vendor open |
| [0021](0021-widgets-are-mcp-apps.md) | Widgets and integrations are MCP servers with MCP Apps | accepted, not built |
| [0022](0022-proactivity-permission-ladder.md) | Proactivity via permission ladder; approval before side effects | accepted, not built |
| [0023](0023-presence-layer.md) | Presence: preset characters, orb, or voice only | accepted, not built |
| [0024](0024-layered-structure.md) | Layered structure: kernel door, domain order, one route table, contracts, one client | accepted, implemented |
| [0025](0025-action-records.md) | Engine's actions are kept as short records: what is stored, what never is, kept as long as the message | accepted, implemented |
| [0026](0026-tasks-saved-steps-policy-permissions.md) | Tasks are saved steps, one policy function and permissions that do not expire | proposed |
| [0027](0027-commands-run-in-a-sandbox.md) | A task's commands run in the allowed folder, inside a sandbox | proposed |
| [0028](0028-period-records-switches-and-rules.md) | Period records, two background switches, and rules as a plain file | proposed |
| [0029](0029-seeing-the-screen-and-controlling-the-mac.md) | Seeing the screen and controlling the Mac: two separate parts, text instead of pictures, asked means allowed | proposed |
| [0030](0030-the-model-plans-plain-code-carries-out-the-steps.md) | The model plans up to eight steps, plain code carries them out while the page stays the same | proposed |

New ADRs copy the front matter and sections of the latest one. Product decisions are the owner's; an
agent may draft an ADR as `proposed`, never mark it `accepted` itself.
