import type { Envelope } from "@agentic/protocol";

type SessionStartMsg = Extract<Envelope, { type: "session_start" }>;

export function handleSessionStart(msg: SessionStartMsg): Envelope[] {
  const session_id = crypto.randomUUID();
  return [
    { type: "session_ack", session_id, client_session_id: msg.client_session_id },
    { type: "session_end", session_id, reason: "completed" },
  ];
}
