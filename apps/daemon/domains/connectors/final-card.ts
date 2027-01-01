import { visibleName } from "@agentic/contracts";
import type { NewApproval, SendPlace } from "./approvals.js";
import type { ConnectorTool } from "./manager.js";

export type CardFor = { card: "final"; looked?: true } | { card: "send"; does: "safe" | "sends"; place: SendPlace | undefined };

export function finalCard(tool: ConnectorTool, judged: CardFor, input: Record<string, unknown>): Pick<NewApproval, "kind" | "card" | "place" | "sends"> {
  if (judged.card === "final") return { kind: "final", sends: !judged.looked, card: { ask: `${tool.title ?? tool.name}?`, note: "" } };
  const { place } = judged;
  const sends = judged.does === "sends";
  if (!place) return { kind: "send", sends, card: { ask: typeof input["text"] === "string" ? "Send this text?" : `Press “${visibleName(String(input["name"])).slice(0, 60)}”?`, note: "" } };
  return { kind: "send", sends, place, card: { ask: `Send to “${visibleName(place.line).slice(0, 60)}”?`, note: "" } };
}
