/**
 * Where rituals started, as label rows of the conversation feed: "Morning check-in · started"
 * plus the time (the feed view adds it). Read from the rituals view's `started` runs; nothing is
 * stored for it. A failed read keeps the last list.
 */
import type { FeedMarker, FeedMarkers } from "../conversation/feed-markers.js";
import type { RitualsView } from "./api.js";

export const startedLabel = (ritualName: string): string => `${ritualName} · started`;

export function ritualMarkers(view: () => Promise<RitualsView>): FeedMarkers {
  let list: readonly FeedMarker[] = [];
  let seen = "";
  return {
    list: () => list,
    async refresh() {
      try {
        const next = ((await view()).started ?? []).map((r) => ({ key: `ritual-${r.id}`, at: r.startedAt, text: startedLabel(r.ritualName) }));
        const sig = JSON.stringify(next);
        if (sig === seen) return false;
        seen = sig;
        list = next;
        return true;
      } catch {
        return false;
      }
    },
  };
}
