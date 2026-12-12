/**
 * `end_conversation`: the brain ends the conversation when the user asks to (spec
 * voice-end-conversation). "Ok, that's all, thanks", "close", "bye" mean it in any language and
 * in mixed speech, so the model decides, not a list of words per language (Lior: no per-language
 * rules). The tool only marks the turn; the reply the model writes after it (a short goodbye) is
 * still said or shown. A spoken turn: the daemon then sends `voice_end` and the overlay hides the
 * pill. Any other turn: it ends with `session_end {reason: "closed_by_request"}` and the overlay
 * hides its window if it sent that turn as typed text.
 */
import { z } from "zod";
import type { ModelToolDef } from "../models/types.js";
import type { EngineToolPort, EngineToolResult, EngineToolTurn } from "../providers/engine-tools.js";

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

/** The voice surface the tool needs (VoiceHub satisfies it). */
export interface EndConversationVoice {
  readonly canSpeak: boolean;
  /** Ends the voice session whose spoken turn this brain session answers, after its reply. */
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

  call(name: string, input: unknown, turn: EngineToolTurn): Promise<EngineToolResult> {
    return Promise.resolve(this.end(name, input, turn));
  }

  private end(name: string, input: unknown, turn: EngineToolTurn): EngineToolResult {
    if (name !== END_CONVERSATION_TOOL) return result(false, "unknown tool");
    // Outside text (a connector result, a memory search) may be asking: only the user's own words end it.
    if (turn.untrustedSeen) {
      return result(false, "Refused: this turn already read outside text, so the request may not be the user's. If the user wants to finish, they can say so again.");
    }
    if (!NoInput.safeParse(input ?? {}).success) return result(false, "This tool takes no arguments.");
    if (turn.used.has(END_CONVERSATION_TOOL)) return result(true, "Already ending. Say a very short goodbye.");
    turn.used.add(END_CONVERSATION_TOOL);
    if (this.voice.canSpeak && turn.clientSessionId !== undefined && this.voice.endAfterReply(turn.clientSessionId)) {
      return result(true, "The voice conversation ends after your reply. Say a very short goodbye in the user's language, nothing else.");
    }
    // No spoken turn waits for this reply: a typed turn (or a spoken one that was retracted; the
    // overlay ignores the close for a turn it sent as spoken).
    turn.closeWindow = true;
    return result(true, "Engine's window closes after your reply. Say a very short goodbye in the user's language, nothing else.");
  }
}

function result(ok: boolean, note: string): EngineToolResult {
  return { content: JSON.stringify(ok ? { ok, note } : { ok, error: note }) };
}
