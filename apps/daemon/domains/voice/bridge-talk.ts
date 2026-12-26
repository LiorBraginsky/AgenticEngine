import type { VoiceTargetName } from "@agentic/voice-wire";
import type { VoiceSessionDeps } from "./session-deps.js";
import { captionText } from "./text.js";

export class BridgeTalk {
  target: VoiceTargetName = "engine";
  awaits = false;

  constructor(
    private readonly deps: Pick<VoiceSessionDeps, "bridge" | "send">,
    private readonly unreached: string,
  ) {}

  turnTo(target: VoiceTargetName): void {
    this.target = target;
    if (target === "engine") this.awaits = false;
    this.sendStatus();
  }

  sendStatus(): void {
    this.deps.send({ type: "bridge_status", target: this.target, connected: this.deps.bridge?.connected ?? false });
  }

  forward(turnId: string, text: string, endReply: () => void): void {
    this.deps.send({ type: "bridge_turn", turn_id: turnId, text: captionText(text) });
    endReply();
    this.awaits = this.deps.bridge?.forward(text) ?? false;
    if (!this.awaits) {
      this.deps.send({
        type: "voice_error",
        code: "bridge_not_connected",
        message: this.deps.bridge?.unavailableReason ?? this.unreached,
      });
    }
  }
}
