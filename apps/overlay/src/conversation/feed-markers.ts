import type { FeedMessage } from "./feed.js";

export interface FeedMarker {
  readonly key: string;
  readonly at: number;
  readonly text: string;
  readonly open?: { readonly label: string; run(): void };
}

export interface FeedMarkers {
  list(): readonly FeedMarker[];
  refresh(): Promise<boolean>;
}

export function joinMarkers(...sources: readonly FeedMarkers[]): FeedMarkers {
  return {
    list: () => sources.flatMap((s) => s.list()),
    refresh: async () => (await Promise.all(sources.map((s) => s.refresh()))).includes(true),
  };
}

export type FeedItem = { message: FeedMessage } | { marker: FeedMarker };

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
