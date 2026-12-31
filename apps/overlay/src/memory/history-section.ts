import type { ConversationFeed } from "../conversation/feed.js";
import { attachFeedView, type FeedView } from "../conversation/feed-view.js";
import type { FeedMarkers } from "../conversation/feed-markers.js";
import { createDaemonFeed } from "../conversation/daemon-feed.js";
import { openLink } from "../connectors/connectors-api.js";
import { background } from "../lifecycle/background.js";
import { forgetFact } from "./memory-write.js";
import { renderState } from "./render.js";
import { downText, type Section, type SectionDeps } from "./section.js";

const NOTHING_SAID = "Nothing said yet. What you and Engine say shows here.";

export interface HistoryOptions {
  feed?: ConversationFeed;
  markers?: FeedMarkers;
  now?: () => number;
  locale?: string | readonly string[];
}

export function createHistorySection(deps: SectionDeps & HistoryOptions & { openFact: (factId: string) => void }): Section {
  const { api, root } = deps;
  const feed = deps.feed ?? createDaemonFeed(api);
  let gen = 0;
  let covered = true;
  root.classList.add("mem-feed");
  root.tabIndex = 0;
  root.setAttribute("aria-label", "Conversation history");

  const view: FeedView = attachFeedView({
    scroller: root,
    feed,
    canDraw: () => !covered,
    memoryActions: {
      undo: async (factId) => {
        const r = await forgetFact(api, factId);
        if (r.kind === "unauthorized" || r.kind === "unreachable") deps.down(r.kind);
        return r.kind === "ok" || r.kind === "stale";
      },
      openFact: deps.openFact,
      openLink: (url) => background(openLink(api, url), "memory/history-section"),
    },
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.markers === undefined ? {} : { markers: deps.markers }),
    ...(deps.locale === undefined ? {} : { locale: deps.locale }),
    empty: () => {
      const p = document.createElement("p");
      p.className = "empty";
      p.textContent = NOTHING_SAID;
      return p;
    },
  });

  function coverWith(text: string): void {
    renderState(root, text);
    covered = true;
    deps.refocus(root);
  }

  async function load(): Promise<void> {
    const mine = ++gen;
    if (!feed.loaded()) coverWith("Loading…");
    const r = await view.refresh();
    if (mine !== gen) return;
    if (r.kind !== "ok") { coverWith(downText(r.kind)); return; }
    if (covered) { covered = false; view.render("bottom"); }
  }

  return {
    open(): void {
      if (feed.loaded() && !covered) view.render("bottom");
      background(load(), "memory/history-section");
    },
    refresh: () => background(load(), "memory/history-section"),
    cover(text): void {
      gen++;
      coverWith(text);
    },
    leave: () => { gen++; },
    asking: () => false,
    dropQuestions: () => {},
  };
}
