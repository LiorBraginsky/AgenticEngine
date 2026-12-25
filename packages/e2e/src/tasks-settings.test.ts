import { afterAll, afterEach, expect, test } from "bun:test";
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
  const folders = ["Notes", "Projects/demo"].map((name, i) => ({ id: `${i}1111111-1111-4111-8111-111111111111`, path: `/Users/me/${name}`, internet: i === 1 }));
  await e.context.route((u) => u.pathname.startsWith("/tasks/folders"), async (route) => {
    if (!state.on) return route.continue();
    if (route.request().method() === "POST") folders.splice(folders.findIndex((f) => f.id === (route.request().postDataJSON() as { id: string }).id), 1);
    return route.fulfill({ json: { folders } });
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
  await page.getByRole("button", { name: "Remove: /Users/me/Projects/demo" }).click();
  await page.getByText("Removed. Tasks will ask before they work in /Users/me/Projects/demo again.").waitFor();
  expect(await page.getByRole("button", { name: /^Remove: / }).count()).toBe(1);
  await page.getByRole("radio", { name: "Auto" }).press("ArrowLeft");
  await waitFor("Manual saved", () => state.sent.length === 2 || undefined);
  await page.getByRole("button", { name: "Voice", exact: true }).click();
  expect(await page.getByRole("heading", { name: "How much Engine does alone" }).isVisible()).toBe(false);
}, T);
