import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "./harness.js";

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

test("Settings has the three task modes only while tasks are on, and a press on Auto saves it", async () => {
  const e = (engine = await Engine.start());
  const state = { on: false, mode: "manual", sent: [] as unknown[] };
  await e.context.route((u) => u.pathname === "/tasks" || u.pathname === "/tasks/mode", async (route) => {
    if (!state.on) return route.continue();
    if (route.request().method() === "GET") return route.fulfill({ json: { mode: state.mode, tasks: [] } });
    const body = route.request().postDataJSON() as { mode: string };
    state.sent.push(body);
    state.mode = body.mode;
    return route.fulfill({ json: { mode: state.mode, allowedFolders: 3 } });
  });
  const page = await e.open("settings", "settings.html");
  await page.getByText("Engine connected").waitFor();
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await page.getByText("Speak first", { exact: true }).waitFor();
  expect(await page.getByRole("heading", { name: "How much Engine does alone" }).isVisible()).toBe(false);

  state.on = true;
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await page.getByRole("heading", { name: "How much Engine does alone" }).waitFor();
  expect(await page.getByRole("radio", { name: "Manual" }).isChecked()).toBe(true);
  await page.getByRole("radio", { name: "Auto" }).click();
  await page.getByText("Tasks now work without asking in 3 folders you allowed.").waitFor();
  expect(state.sent).toStrictEqual([{ mode: "auto" }]);
  await e.shot(page, "tasks-mode");
  await page.getByRole("radio", { name: "Auto" }).press("ArrowLeft");
  await waitFor("Manual saved", () => state.sent.length === 2 || undefined);
  const awake = page.getByRole("switch", { name: "Keep this Mac awake" });
  expect(await awake.isChecked()).toBe(false);
  await awake.click();
  const saved = (): unknown => (JSON.parse(readFileSync(join(e.dataDir, "settings.json"), "utf8")) as { tasks?: unknown }).tasks;
  await waitFor("the switch saved", () => existsSync(join(e.dataDir, "settings.json")) && JSON.stringify(saved()) === '{"mode":"auto","keepAwake":true}' || undefined);
  await e.shot(page, "tasks-awake");
  await page.getByRole("button", { name: "Voice", exact: true }).click();
  expect(await page.getByRole("heading", { name: "How much Engine does alone" }).isVisible()).toBe(false);
}, T);
