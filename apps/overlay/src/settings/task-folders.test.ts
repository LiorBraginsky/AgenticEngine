import { afterEach, expect, test } from "bun:test";
import type { AllowedFolder } from "@agentic/contracts";
import { mountTaskFolders } from "./task-folders.js";

afterEach(() => document.body.replaceChildren());
const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve(); };

const DEMO: AllowedFolder = { id: "11111111-1111-4111-8111-111111111111", path: "/Users/me/Projects/demo", internet: true };
const NOTES: AllowedFolder = { id: "22222222-2222-4222-8222-222222222222", path: "/Users/me/Notes", internet: false };

async function mounted(folders: AllowedFolder[]) {
  const t = { folders, status: 200, sent: [] as unknown[] };
  const root = document.createElement("section");
  document.body.append(root);
  const panel = mountTaskFolders(root, {
    baseUrl: "http://127.0.0.1:7777",
    token: "T",
    fetchFn: (_url, init) => {
      if (t.status !== 200) return Promise.resolve(Response.json({ error: "not_found" }, { status: t.status }));
      if (init?.method === "POST") {
        const { id } = JSON.parse(String(init.body)) as { id: string };
        t.sent.push(id);
        t.folders = t.folders.filter((f) => f.id !== id);
      }
      return Promise.resolve(Response.json({ folders: t.folders }));
    },
  });
  await panel.refresh();
  const press = async (name: string): Promise<void> => { root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!.click(); await flush(); };
  return { t, root, panel, press, rows: () => [...root.querySelectorAll('[role="listitem"]')].map((r) => r.textContent), said: () => root.querySelector('[role="status"]')!.textContent };
}

test("each folder is shown with its place, and Remove takes out that one", async () => {
  const m = await mounted([NOTES, DEMO]);
  expect(m.rows()).toStrictEqual(["Notes/Users/me/NotesRemove", "demo/Users/me/Projects/demo · Commands may use the internetRemove"]);
  await m.press("Remove: /Users/me/Projects/demo");
  expect([m.t.sent, m.rows().length]).toStrictEqual([[DEMO.id], 1]);
  expect(m.said()).toBe("Removed. Tasks will ask before they work in /Users/me/Projects/demo again.");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Remove: /Users/me/Notes");
  await m.press("Remove: /Users/me/Notes");
  expect(m.root.textContent).toContain("None yet.");
});

test("a removal that failed keeps the row and says so", async () => {
  const m = await mounted([NOTES]);
  m.t.status = 500;
  await m.press("Remove: /Users/me/Notes");
  expect([m.rows().length, m.said(), m.root.querySelector("button")!.disabled]).toStrictEqual([1, "Not removed. Try again.", false]);
});

test("the list is hidden while tasks are off, and a list that cannot be read is not shown as empty", async () => {
  const m = await mounted([]);
  m.t.status = 404;
  await m.panel.refresh();
  expect(m.root.hidden).toBe(true);
  m.t.status = 500;
  await m.panel.refresh();
  expect([m.root.hidden, m.root.textContent?.includes("None yet")]).toStrictEqual([false, false]);
  expect(m.said()).toBe("I couldn’t read the list. Try again");
});

test("hidden characters in a folder's name are visible", async () => {
  const m = await mounted([{ ...NOTES, path: "/Users/me/a\u202Eb" }]);
  expect(m.rows()[0]).toContain("a\uFFFDb");
});
