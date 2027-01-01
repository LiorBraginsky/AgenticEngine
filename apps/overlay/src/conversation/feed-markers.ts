import type { TaskStatus } from "@agentic/contracts";
import type { FeedMessage } from "./feed.js";

export interface FeedMarker {
  readonly key: string;
  readonly at: number;
  readonly text: string;
  readonly startedAt?: number;
  readonly task?: FeedTask;
}

export interface FeedTask {
  readonly status: TaskStatus;
  readonly look?: TaskStatus | "denied";
  readonly line: string;
  open(): void;
  readonly file?: { readonly name: string; readonly opens: boolean; open(): Promise<boolean> };
}

export const isNews = (status: TaskStatus): boolean => status === "done" || status === "failed" || status === "waiting";

export const placesOf = (markers: readonly FeedMarker[]): string => JSON.stringify(markers.map((m) => [m.key, m.at, m.text, m.task?.look ?? m.task?.status, m.task?.file?.name]));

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

const isReply = (item: FeedItem | undefined): boolean => item !== undefined && "message" in item && item.message.role === "engine";

function placeAfterTurn(items: readonly FeedItem[], marker: FeedMarker, startedAt: number): number {
  const at = (item: FeedItem): number => ("message" in item ? item.message.at : item.marker.at);
  const startedBy = items.findIndex((item) => isReply(item) && at(item) >= startedAt);
  const later = items.findIndex((item) => at(item) > marker.at);
  let place = Math.max(startedBy + 1, later < 0 ? items.length : later);
  if (isReply(items[place])) place++;
  for (let next = items[place]; next !== undefined && "marker" in next && next.marker.at <= marker.at; next = items[place]) place++;
  return place;
}

export function interleave(messages: readonly FeedMessage[], markers: readonly FeedMarker[], complete: boolean): FeedItem[] {
  const first = messages[0];
  if (first === undefined) return [];
  const shown = markers.filter((m) => complete || m.at >= first.at).sort((a, b) => a.at - b.at);
  const marks = shown.filter((m) => m.startedAt === undefined);
  const out: FeedItem[] = [];
  let i = 0;
  for (const message of messages) {
    while (i < marks.length && marks[i]!.at <= message.at) out.push({ marker: marks[i++]! });
    out.push({ message });
  }
  while (i < marks.length) out.push({ marker: marks[i++]! });
  for (const marker of shown) if (marker.startedAt !== undefined) out.splice(placeAfterTurn(out, marker, marker.startedAt), 0, { marker });
  return out;
}
