import { afterAll, afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, REPO_ROOT, settled, waitFor } from "./harness.js";

const T = 60_000;
const ONBOARDED = `for (const key of ["engine.ui.onboarded", "engine.ui.memory-asked"]) localStorage.setItem(key, "1")`;
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    const errors = [...e.pageErrors.values()].flat();
    await e.stop();
    expect(errors).toEqual([]);
  }
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

const SAMPLES = {
  normal: {}, primary: { kind: "primary" }, danger: { kind: "danger" }, connect: { kind: "connect" },
  armed: { kind: "danger", attrs: { "data-armed": "" } }, off: { kind: "danger", disabled: true }, unready: { kind: "connect", attrs: { "aria-disabled": "true" } },
  short: { kind: "plain", className: "sample-short" }, marked: { kind: "link", className: "sample-marked" },
  plain: { kind: "plain" }, link: { kind: "link" }, small: { kind: "danger", size: "small" },
} as const;
type Sample = keyof typeof SAMPLES;

async function openSamples(): Promise<Page> {
  const e = (engine = await Engine.start({ initScripts: [ONBOARDED] }));
  const page = await e.open("settings", "settings.html");
  await page.locator("#settings-root .card").first().waitFor({ state: "attached" });
  await settled(page);
  const { outputs } = await Bun.build({ entrypoints: [join(REPO_ROOT, "apps/overlay/src/ui/index.ts")], target: "browser", format: "esm" });
  const code = await outputs[0]!.text();
  await page.evaluate(`(async (code, samples) => {
    const { button } = await import(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
    const box = Object.assign(document.createElement("div"), { id: "samples" });
    Object.assign(box.style, { position: "fixed", zIndex: "3", inset: "40px 40px auto 240px", padding: "20px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "16px", background: "var(--ds-win)" });
    for (const [id, look] of Object.entries(samples)) { const b = button("Model " + id, look); b.id = id; box.append(b); }
    document.styleSheets[0].insertRule(".sample-short.ds-btn { height: auto; padding: 2px 0; }");
    document.styleSheets[0].insertRule(".sample-marked.ds-btn { text-decoration: underline; }");
    document.querySelector("main").append(box);
  })(${JSON.stringify(code)}, ${JSON.stringify(SAMPLES)})`);
  return page;
}

interface Seen { fill: string; words: string; size: string; scale: string; shadow: string; moves: string[] }
const seen = (page: Page, id: Sample): Promise<Seen> => page.evaluate(`(() => {
  const at = document.getElementById(${JSON.stringify(id)});
  const css = getComputedStyle(at);
  return { fill: css.backgroundColor, words: css.color, size: css.backgroundSize, scale: css.scale, shadow: css.boxShadow,
    moves: at.getAnimations().map((a) => a.animationName ?? a.transitionProperty).sort() };
})()`);
async function rested(page: Page, id: Sample): Promise<Seen> {
  return waitFor(`${id} comes to rest`, async () => {
    const now = await seen(page, id);
    return now.moves.length === 0 ? now : undefined;
  });
}
async function touch(page: Page, id: Sample): Promise<{ rest: Seen; first: Seen; end: Seen }> {
  await page.mouse.move(1, 1);
  const rest = await rested(page, id);
  const box = (await page.locator(`#${id}`).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const first = await seen(page, id);
  return { rest, first, end: await rested(page, id) };
}

test("red shudders under a falling curtain, green and the main one fade, words get a line, and what is off stays still", async () => {
  const page = await openSamples();
  const red = await touch(page, "danger");
  expect(red.first.moves).toEqual(expect.arrayContaining(["background-size", "ds-btn-shudder", "scale"]));
  expect([red.rest.size, red.end.size, red.end.scale]).toEqual(["100% 0%", "100% 100%", "1.02"]);
  for (const id of ["normal", "primary", "connect"] as const) {
    const { rest, first, end } = await touch(page, id);
    expect({ id, moves: first.moves.includes("background-color"), shudders: first.moves.includes("ds-btn-shudder"), scale: end.scale }).toEqual({ id, moves: true, shudders: false, scale: "1.02" });
    expect(end.fill).not.toBe(rest.fill);
    expect(end.shadow).not.toBe(rest.shadow);
  }
  for (const id of ["plain", "link"] as const) {
    const { rest, first, end } = await touch(page, id);
    expect([id, rest.size, end.size, end.scale]).toEqual([id, "0% 1.5px", "100% 1.5px", "1.015"]);
    expect(first.moves).toContain("background-size");
  }
  const armed = await touch(page, "armed");
  expect([armed.rest.fill, armed.first.moves.includes("ds-btn-shudder")]).toEqual([armed.end.fill, false]);
  expect(armed.rest.fill).not.toBe(red.rest.fill);
  for (const id of ["off", "unready"] as const) {
    const { rest, first, end } = await touch(page, id);
    expect({ id, first, end }).toEqual({ id, first: rest, end: rest });
  }
}, T);

async function linesUnder(page: Page, id: Sample): Promise<number> {
  const picture = await page.locator(`#${id}`).screenshot();
  return page.evaluate(`(async (bytes) => {
    const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
    const pen = new OffscreenCanvas(image.width, image.height).getContext("2d");
    pen.drawImage(image, 0, 0);
    const { data } = pen.getImageData(0, 0, image.width, image.height);
    const light = (x, y) => data[(y * image.width + x) * 4];
    const inked = Array.from({ length: image.height }, (_, y) => {
      let run = 0, longest = 0;
      for (let x = 0; x < image.width; x += 1) {
        run = Math.abs(light(x, y) - light(0, 0)) > 40 ? run + 1 : 0;
        longest = Math.max(longest, run);
      }
      return longest > image.width * 0.6;
    });
    return inked.filter((on, y) => on && !inked[y - 1]).length;
  })(${JSON.stringify([...picture])})`);
}

test("the line under words is seen once, also in a low button and where the words have a line of their own", async () => {
  const page = await openSamples();
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  for (const id of ["plain", "short", "marked"] as const) {
    await touch(page, id);
    expect({ id, lines: await linesUnder(page, id) }).toEqual({ id, lines: 1 });
  }
}, T);

test("the keyboard gets the same answer as the pointer", async () => {
  const page = await openSamples();
  await page.locator("#normal").focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  expect((await rested(page, "danger")).size).toBe("100% 100%");
}, T);

test("with Reduce motion the colour changes at once and nothing moves", async () => {
  const page = await openSamples();
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const id of ["normal", "primary", "danger", "connect", "link"] as const) {
    const { rest, first } = await touch(page, id);
    expect({ id, moves: first.moves, scale: first.scale }).toEqual({ id, moves: [], scale: "none" });
    expect([first.fill, first.size]).not.toEqual([rest.fill, rest.size]);
  }
  await page.mouse.down();
  expect((await seen(page, "link")).scale).toBe("none");
  await page.mouse.up();
}, T);

test("red and green are told apart from a neutral button, in light and in dark", async () => {
  const page = await openSamples();
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    const words = await Promise.all((["normal", "danger", "connect"] as const).map(async (id) => (await rested(page, id)).words));
    expect({ colorScheme, different: new Set(words).size }).toEqual({ colorScheme, different: 3 });
  }
}, T);
