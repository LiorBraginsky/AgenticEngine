/**
 * Quiet label rows in the conversation feed at a point in time (e.g. where a ritual started).
 * Generic: the feed view knows only a time and a text. DOM-free.
 */
import type { FeedMessage } from "./feed.js";

export interface FeedMarker {
  readonly key: string;
  /** Epoch ms: the row sits before the first message at or after it. */
  readonly at: number;
  /** Shown before the time, e.g. "Morning check-in · started". */
  readonly text: string;
}

export interface FeedMarkers {
  /** Any order. */
  list(): readonly FeedMarker[];
  /** Load again; true when the list changed. Never rejects. */
  refresh(): Promise<boolean>;
}

export type FeedItem = { message: FeedMessage } | { marker: FeedMarker };

/**
 * Messages (oldest first) with the markers that fall in their span. A marker older than the
 * oldest loaded message shows only once the start of the conversation is loaded (`complete`);
 * a marker newer than the latest one goes after it. No messages: no markers.
 */
export function interleave(messages: readonly FeedMessage[], markers: readonly FeedMarker[], complete: boolean): FeedItem[] {
  const first = messages[0];
  if (first === undefined) return [];
  const marks = markers.filter((m) => complete || m.at >= first.at).sort((a, b) => a.at - b.at);
  const out: FeedItem[] = [];
  let i = 0;
  for (const message of messages) {
    while (i < marks.length && marks[i]!.at <= message.at) out.push({ marker: marks[i++]! });
    out.push({ message });
  }
  while (i < marks.length) out.push({ marker: marks[i++]! });
  return out;
}
