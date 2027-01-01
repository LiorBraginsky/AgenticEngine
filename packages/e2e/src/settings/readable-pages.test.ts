import { afterAll, afterEach, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { PAGE_IDS, tabOf, type PageId } from "../../../../apps/overlay/src/settings/page-list.js";
import { CLEANUP_LIMIT_MS, closeBrowser, settled, type Engine } from "../harness.js";
import { openInner, startFull } from "./full-settings.js";

const T = 90_000;
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    const errors = [...e.pageErrors.values()].flat();
    await e.stop();
    expect(errors).toStrictEqual([]);
  }
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

const UNDER_A_NAME = ".hint, .ds-press-sub, .ds-row-sub, .mem-section-sub";

const LOOK = `(() => {
  const main = document.getElementById("settings-main");
  const seen = (n) => n.checkVisibility() && n.getClientRects().length > 0;
  const pieces = (n) => {
    const walk = document.createTreeWalker(n, NodeFilter.SHOW_TEXT), out = [];
    for (let t = walk.nextNode(); t !== null; t = walk.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(t);
      const boxes = [...range.getClientRects()].filter((b) => b.width > 0);
      if (boxes.length > 0) out.push({ text: t.data, boxes });
    }
    return out;
  };
  const words = (n) => pieces(n).map((p) => p.text).join(" ").trim().replace(/\\s+/g, " ");
  const wraps = (n) => {
    const boxes = pieces(n).flatMap((p) => p.boxes).sort((a, b) => a.top - b.top);
    return boxes.some((b) => b.top >= boxes[0].bottom - 2);
  };
  const under = [...main.querySelectorAll(${JSON.stringify(UNDER_A_NAME)})].filter((n) => seen(n) && words(n) !== "");
  const filled = [...main.querySelectorAll(".ds-btn-primary")].filter(seen).map(words);
  return { seen: under.length, wrapped: under.filter(wraps).map((n) => words(n).slice(0, 40).trim()), filled: filled.length > 1 ? filled : [] };
})()`;
interface Found { seen: number; wrapped: string[]; filled: string[] }
async function openSettings(settings: Record<string, unknown> = {}): Promise<Page> {
  const e = (engine = await startFull(settings));
  const s = await e.open("settings", "settings.html");
  await s.setViewportSize({ width: 960, height: 720 });
  await s.getByText("Engine connected").waitFor();
  return s;
}

async function look(s: Page, id: PageId): Promise<Found> {
  await s.locator(`#settings-sidebar .ds-side-item[data-id="${tabOf(id)}"]`).click();
  if (id !== tabOf(id)) await openInner(s, id);
  await settled(s);
  return (await s.evaluate(LOOK)) as Found;
}

type Places = Record<string, string[]>;
const EXPLAINS: readonly PageId[] = ["service-data"];
const OLD_LONG: Places = {
  general: ["For developers: a model for each job, yo", "Erases settings, memory, conversations a"],
  voice: ["This only sets the language of replies,", "Parakeet TDT 0.6B v3 (Ukrainian fine-tun"],
  permissions: ["Runs without protection and doesn’t ask,"],
  advanced: ["Remembers in the background, if you turn", "A server on this Mac (http://127.0.0.1)", "Works offline and calls no model. Engine"],
};
const OLD_FILLED: Places = {
  voice: ["Download", "Download"],
  "get-voice": ["Download", "Download", "Download"],
};
const OLD_VOICE: Readonly<Record<"manual" | "cloud", { long: string[]; filled: string[] }>> = {
  manual: { long: ["If an answer is in another language, the", "This only sets the language of replies,", "Parakeet TDT 0.6B v3 (Ukrainian fine-tun"], filled: [] },
  cloud: { long: ["Hears and speaks. Does not know every la", "Hears only. Needs an API key; a ChatGPT", "Hears and speaks. Lists 16 languages for", "Hears and speaks. It does not list Ukrai", "Hears and speaks. Any server with the co", "This only sets the language of replies,", "Parakeet TDT 0.6B v3 (Ukrainian fine-tun"], filled: [] },
};

const placed = (all: Record<string, string[]>): Places => Object.fromEntries(Object.entries(all).filter(([, texts]) => texts.length > 0));

test("a line under a name stays one line at 960 px and a page has one filled button: the old exceptions only go away, no new one is added", async () => {
  const s = await openSettings();
  const wrapped: Record<string, string[]> = {}, filled: Record<string, string[]> = {};
  let seen = 0;
  for (const id of PAGE_IDS) {
    const found = await look(s, id);
    seen += found.seen;
    if (!EXPLAINS.includes(id)) wrapped[id] = found.wrapped;
    filled[id] = found.filled;
  }
  expect(seen).toBeGreaterThan(60);
  expect(placed(wrapped)).toEqual(OLD_LONG);
  expect(placed(filled)).toEqual(OLD_FILLED);
}, T);

for (const [mode, { long, filled }] of Object.entries(OLD_VOICE)) {
  test(`the same on Voice and language in ${mode}`, async () => {
    const found = await look(await openSettings({ voice: { mode } }), "voice");
    expect(found.seen).toBeGreaterThan(5);
    expect({ long: found.wrapped, filled: found.filled }).toEqual({ long, filled });
  }, T);
}

test("a new long line and a second filled button are seen", async () => {
  const s = await openSettings();
  expect(await look(s, "general")).toMatchObject({ wrapped: OLD_LONG["general"] ?? [], filled: [] });
  await s.evaluate(`(() => {
    const page = [...document.querySelectorAll("#settings-main [data-tab=general]")].find((n) => n.checkVisibility());
    const add = (tag, className, text) => page.append(Object.assign(document.createElement(tag), { className, textContent: text }));
    add("p", "hint", "A short line");
    add("p", "hint", "A long line of words ".repeat(12).trim());
    for (const text of ["Save", "Send"]) add("button", "ds-btn ds-btn-primary", text);
  })()`);
  const { wrapped, filled } = (await s.evaluate(LOOK)) as Found;
  expect(wrapped.filter((t) => !(OLD_LONG["general"] ?? []).includes(t))).toEqual(["A long line of words A long line of word"]);
  expect(filled).toEqual(["Save", "Send"]);
}, T);
