import { z } from "zod";
import type { ModelToolDef } from "../models/index.js";
import type { EngineToolPort, EngineToolResult, EngineToolTurn } from "../providers/index.js";

export const END_CONVERSATION_TOOL = "end_conversation";

const TOOL: ModelToolDef = {
  name: END_CONVERSATION_TOOL,
  description:
    "End the conversation and close Engine's window: after your reply, Engine's window closes, and in a voice conversation it stops listening. " +
    "Call it when the user clearly wants to finish now or asks you to close, typed or spoken, in any language: they say goodbye, that is all, thanks that's it, close, you can close, stop listening, go to sleep. " +
    "Do NOT call it when the user only wants you to stop or shorten the current answer, to cancel a task, to close something else (a file, an app, a tab), or says thanks and goes on. " +
    "After calling it, reply with a very short goodbye in the user's language (a few words), nothing else.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

const NoInput = z.object({}).strict();

export interface EndConversationVoice {
  readonly canSpeak: boolean;
  endAfterReply(clientSessionId: string): boolean;
}

export class EndConversationTool implements EngineToolPort {
  constructor(private readonly voice: EndConversationVoice) {}

  tools(): ModelToolDef[] {
    return [TOOL];
  }

  handles(name: string): boolean {
    return name === END_CONVERSATION_TOOL;
  }

  returnsOwnWords(name: string): boolean {
    return name === END_CONVERSATION_TOOL;
  }

  call(name: string, input: unknown, turn: EngineToolTurn): Promise<EngineToolResult> {
    return Promise.resolve(this.end(name, input, turn));
  }

  private end(name: string, input: unknown, turn: EngineToolTurn): EngineToolResult {
    if (name !== END_CONVERSATION_TOOL) return result(false, "unknown tool");
    if (turn.untrustedSeen) {
      return result(false, "Refused: this turn already read outside text, so the request may not be the user's. If the user wants to finish, they can say so again.");
    }
    if (!NoInput.safeParse(input ?? {}).success) return result(false, "This tool takes no arguments.");
    if (turn.used.has(END_CONVERSATION_TOOL)) return result(true, "Already ending. Say a very short goodbye.");
    if (this.voice.canSpeak) {
      if (turn.clientSessionId !== undefined && this.voice.endAfterReply(turn.clientSessionId)) {
        turn.used.add(END_CONVERSATION_TOOL);
        return result(true, "The voice conversation ends after your reply. Say a very short goodbye in the user's language, nothing else.");
      }
      return result(false, "Voice is on and this message was typed, so nothing was closed. Reply with one short sentence in the user's language, no apology and no explanation: Esc closes it (the first press ends voice), or they can say it aloud.");
    }
    turn.used.add(END_CONVERSATION_TOOL);
    turn.closeWindow = true;
    return result(true, "Engine's window closes after your reply. Say a very short goodbye in the user's language, nothing else.");
  }
}

function result(ok: boolean, note: string): EngineToolResult {
  return { content: JSON.stringify(ok ? { ok, note } : { ok, error: note }) };
}
