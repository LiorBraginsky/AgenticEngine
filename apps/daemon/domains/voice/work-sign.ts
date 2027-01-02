import type { ServerMessage } from "@agentic/voice-wire";
import type { ReplyTextEvent } from "./reply-tap.js";
import { activityLabel } from "./text.js";

export class WorkSign {
  private turnId: string | undefined;

  constructor(private readonly send: (msg: ServerMessage) => void) {}

  hear(turnId: string, ev: ReplyTextEvent, mayName: boolean): void {
    if (ev.type === "tools") {
      if (ev.running) this.start(turnId);
      else this.over();
    } else if (mayName && ev.type === "round_end" && ev.toolUse && ev.tools && ev.tools.length > 0) {
      this.send({ type: "activity", turn_id: turnId, label: activityLabel(ev.tools) });
    }
  }

  over(): void {
    if (this.turnId === undefined) return;
    this.send({ type: "working", turn_id: this.turnId, on: false });
    this.turnId = undefined;
  }

  private start(turnId: string): void {
    this.over();
    this.turnId = turnId;
    this.send({ type: "working", turn_id: turnId, on: true });
  }
}
