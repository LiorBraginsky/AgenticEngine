import { visibleName } from "@agentic/contracts";
import type { NewApproval, SendPlace } from "./approvals.js";
import type { ConnectorTool } from "./manager.js";

export type WhyAsked = "not_asked" | "sent_before" | "window_moved";
export type CardFor = { card: "final"; looked?: true } | { card: "send"; does: "safe" | "sends"; place: SendPlace | undefined; why: WhyAsked };

export const WHY_ASKED: Record<WhyAsked, string> = {
  not_asked: "Engine could not confirm from the user's own words that they asked for exactly this, in exactly this place.",
  sent_before: "Engine has already sent this same text to this same place for this request.",
  window_moved: "Just before an earlier press the window changed or the user spoke, and it does not show which chat it is, so Engine could not confirm that it is still the right place.",
};

export function finalCard(tool: ConnectorTool, judged: CardFor, input: Record<string, unknown>): Pick<NewApproval, "kind" | "card" | "place" | "sends"> {
  if (judged.card === "final") return { kind: "final", sends: !judged.looked, card: { ask: `${tool.title ?? tool.name}?`, note: "" } };
  const { place } = judged;
  const sends = judged.does === "sends";
  if (!place) return { kind: "send", sends, card: { ask: typeof input["text"] === "string" ? "Send this text?" : `Press “${visibleName(String(input["name"])).slice(0, 60)}”?`, note: "" } };
  return { kind: "send", sends, place, card: { ask: `Send to “${visibleName(place.line).slice(0, 60)}”?`, note: "" } };
}
