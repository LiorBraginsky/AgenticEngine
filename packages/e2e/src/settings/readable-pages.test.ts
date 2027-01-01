import { afterAll, afterEach, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { PAGE_IDS, tabOf, type PageId } from "../../../../apps/overlay/src/settings/page-list.js";
import { CLEANUP_LIMIT_MS, closeBrowser, settled, waitFor, type Engine } from "../harness.js";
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

const UNDER_A_NAME = ".hint, .ds-press-sub, .ds-row-sub, .mem-section-sub, .lm-name small, .us-name small, .cx-about > .cx-note, .cx-about > .cx-hint, .cx-catalog-desc";

const FILLED = ".ds-btn-primary, .cx-signin";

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
  const filled = [...main.querySelectorAll(${JSON.stringify(FILLED)})].filter(seen).map(words);
  return { seen: under.length, wrapped: under.filter(wraps).map((n) => words(n).slice(0, 40).trim()), filled: filled.length > 1 ? [...new Set(filled)] : [] };
})()`;
const SAMPLE = "Engine reads what you say and keeps it on this Mac, 24 hours a day.";
const INTER = { sample: 32.3, zero: 0.630859375 };
const SAME_WIDTH_IN_ANY_FONT = `(() => {
  const widthOf = (text) => {
    const probe = document.createElement("span");
    Object.assign(probe.style, { position: "absolute", whiteSpace: "nowrap", font: "400 100px var(--ds-font)", letterSpacing: "0" });
    probe.textContent = text;
    document.body.append(probe);
    const width = probe.getBoundingClientRect().width / 100;
    probe.remove();
    return width;
  };
  const zero = ${INTER.zero} / widthOf("0");
  const space = (${INTER.sample} - widthOf(${JSON.stringify(SAMPLE)})) / ${SAMPLE.length};
  const fit = (rules) => {
    for (const rule of rules) {
      if (/^[\\d.]+ch$/.test(rule.style?.maxWidth ?? "")) rule.style.maxWidth = parseFloat(rule.style.maxWidth) * zero + "ch";
      if (rule.cssRules) fit(rule.cssRules);
      if (rule.styleSheet) fit(rule.styleSheet.cssRules);
    }
  };
  for (const sheet of document.styleSheets) fit(sheet.cssRules);
  const even = new CSSStyleSheet();
  even.replaceSync("#settings-main * { letter-spacing: " + space + "em !important; }");
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, even];
})()`;
interface Found { seen: number; wrapped: string[]; filled: string[] }
const LOADED: Partial<Record<PageId, number>> = { "get-models": 8, "add-for-tasks": 8 };

async function openSettings(settings: Record<string, unknown> = {}): Promise<Page> {
  const e = (engine = await startFull(settings));
  const s = await e.open("settings", "settings.html");
  await s.setViewportSize({ width: 960, height: 720 });
  await s.getByText("Engine connected").waitFor();
  await s.evaluate(SAME_WIDTH_IN_ANY_FONT);
  return s;
}

async function look(s: Page, id: PageId): Promise<Found> {
  await s.locator(`#settings-sidebar .ds-side-item[data-id="${tabOf(id)}"]`).click();
  if (id !== tabOf(id)) await openInner(s, id);
  await settled(s);
  return waitFor(`the lines of the page ${id}`, async () => {
    const found = (await s.evaluate(LOOK)) as Found;
    return found.seen >= (LOADED[id] ?? 0) ? found : undefined;
  });
}

type Places = Record<string, string[]>;
const EXPLAINS: readonly PageId[] = ["service-data"];
const OLD_LONG: Places = {
  general: ["Erases settings, memory, conversations a"],
  permissions: ["Runs without protection and doesn’t ask,"],
};
const OLD_FILLED: Places = {
  "get-voice": ["Download"],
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
  expect(seen).toBeGreaterThan(100);
  expect(placed(wrapped)).toEqual(OLD_LONG);
  expect(placed(filled)).toEqual(OLD_FILLED);
}, T);

for (const mode of ["manual", "cloud"]) {
  test(`the same on Voice and language in ${mode}`, async () => {
    const found = await look(await openSettings({ voice: { mode } }), "voice");
    expect(found.seen).toBeGreaterThan(5);
    expect(found).toMatchObject({ wrapped: [], filled: [] });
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
