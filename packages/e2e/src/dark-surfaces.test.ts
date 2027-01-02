import { afterAll, afterEach, expect, test } from "bun:test";
import type { Locator } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine } from "./harness.js";

const T = 60_000;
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

const paint = (at: Locator): Promise<{ background: string; text: string }> =>
  at.evaluate((el) => {
    const { backgroundColor, color } = (globalThis as unknown as { getComputedStyle(e: unknown): { backgroundColor: string; color: string } }).getComputedStyle(el);
    return { background: backgroundColor, text: color };
  });

for (const colorScheme of ["light", "dark"] as const) {
  test(`${colorScheme}: the rows behind the palette's two menus do not show through them`, async () => {
    const e = (engine = await Engine.start({
      llmProvider: null,
      settings: {
        version: 1,
        agent: "llm",
        models: { brain: "openai-compat:one@first", fast: null, memory: null },
        endpoints: { first: { baseUrl: "http://127.0.0.1:9/v1", profile: "generic" } },
        myModels: [{ ref: "openai-compat:one@first", name: "Model One" }],
      },
    }));
    const main = await e.open("main", "index.html");
    await main.emulateMedia({ colorScheme });
    await main.evaluate("window.dispatchEvent(new Event('focus'))");
    await main.getByRole("combobox", { name: /^Model:/ }).click();
    const menu = main.locator(".pl-model .dd-panel");
    await menu.waitFor();
    await e.shot(main, `model-menu-${colorScheme}`);
    expect((await paint(menu)).background).toBe((await paint(main.locator(".palette"))).background);
    await main.keyboard.press("Escape");
    await main.locator(".pl-actions-btn").click();
    await main.getByRole("listbox", { name: "Actions" }).waitFor();
    expect((await paint(main.locator(".dd-actions"))).background).toBe((await paint(main.locator(".palette"))).background);
  }, T);

  test(`${colorScheme}: the arguments of a local connector are written in a field like the others`, async () => {
    const e = (engine = await Engine.start());
    const s = await e.open("settings", "settings.html");
    await s.emulateMedia({ colorScheme });
    await s.getByText("Engine connected").waitFor();
    await s.locator("#settings-sidebar").getByRole("button", { name: "Connectors", exact: true }).click();
    await s.getByRole("button", { name: "Add a connector" }).click();
    await s.locator('[name="own command"]').click();
    const form = s.locator("#settings-main form:visible");
    await form.getByLabel("Arguments").fill("--root /tmp/notes");
    await e.shot(s, `connector-arguments-${colorScheme}`);
    expect(await paint(form.getByLabel("Arguments"))).toStrictEqual(await paint(form.getByLabel("Command")));
  }, T);
}
