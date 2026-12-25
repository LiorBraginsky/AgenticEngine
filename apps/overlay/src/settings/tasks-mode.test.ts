import { afterEach, expect, test } from "bun:test";
import type { TaskMode } from "@agentic/contracts";
import { mountTasksMode } from "./tasks-mode.js";

afterEach(() => document.body.replaceChildren());
const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve(); };

const describedBy = (el: Element | null): HTMLElement | null => document.getElementById(el?.getAttribute("aria-describedby") ?? "");

async function mounted(over: { mode?: TaskMode; off?: boolean; folders?: number } = {}) {
  const t = { mode: over.mode ?? ("manual" as TaskMode), off: over.off ?? false, folders: over.folders ?? 2, down: false, refuse: false, loseReply: false, asked: 0, held: undefined as Promise<void> | undefined, heldRead: undefined as Promise<void> | undefined, sent: [] as unknown[] };
  const root = document.createElement("section");
  root.hidden = true;
  document.body.append(root);
  const panel = mountTasksMode(root, {
    baseUrl: "http://127.0.0.1:7777",
    token: "T",
    fetchFn: async (url, init) => {
      if (t.down) throw new Error("down");
      if (t.off) return Response.json({ error: "not_found" }, { status: 404 });
      if (init?.method !== "POST") {
        const reply = Response.json({ mode: t.mode, tasks: [] });
        await t.heldRead;
        return reply;
      }
      t.asked += 1;
      await t.held;
      if (t.refuse) return Response.json({ error: "not_saved" }, { status: 500 });
      const body = JSON.parse(String(init.body)) as { mode: TaskMode };
      t.sent.push([new URL(url).pathname, body]);
      t.mode = body.mode;
      if (t.loseReply) throw new Error("lost");
      return Response.json({ mode: t.mode, allowedFolders: t.folders });
    },
  });
  await panel.refresh();
  const input = (mode: string): HTMLInputElement => root.querySelector<HTMLInputElement>(`input[value="${mode}"]`)!;
  const pick = async (mode: string): Promise<void> => { input(mode).click(); await flush(); };
  const chosen = (): string[] => [...root.querySelectorAll("input")].filter((i) => i.checked).map((i) => i.value);
  const said = (): string => root.querySelector('[role="status"]')?.textContent ?? "";
  return { t, root, panel, pick, chosen, said };
}

test("the row is hidden while tasks are off and shows the saved mode when they are on", async () => {
  const off = await mounted({ off: true });
  expect(off.root.hidden).toBe(true);
  off.t.off = false;
  await off.panel.refresh();
  expect([off.root.hidden, off.chosen()]).toStrictEqual([false, ["manual"]]);
});

test("Auto is saved by its own request and says in how many folders tasks stop asking", async () => {
  const m = await mounted();
  await m.pick("auto");
  expect([m.t.sent, m.chosen(), m.said()]).toStrictEqual([[["/tasks/mode", { mode: "auto" }]], ["auto"], "Tasks now work without asking in 2 folders you allowed."]);
  await m.pick("manual");
  expect([m.chosen(), m.said()]).toStrictEqual([["manual"], ""]);
  m.t.folders = 0;
  await m.pick("auto");
  expect(m.said()).toBe("");
});

test("a mode that was not saved goes back and says so", async () => {
  const m = await mounted();
  m.t.refuse = true;
  await m.pick("auto");
  expect([m.chosen(), m.said()]).toStrictEqual([["manual"], "Not saved. Try again."]);
});

function hold(): { until: Promise<void>; release(): void } {
  let release!: () => void;
  const until = new Promise<void>((r) => { release = r; });
  return { until, release };
}

test("a mode that was saved while its reply got lost is shown as it is", async () => {
  const m = await mounted();
  m.t.loseReply = true;
  await m.pick("auto");
  expect([m.t.mode, m.chosen(), m.said()]).toStrictEqual(["auto", ["auto"], ""]);
});

test("a list read before a save and answered after it does not bring the old mode back", async () => {
  const m = await mounted();
  const read = hold();
  m.t.heldRead = read.until;
  const refreshed = m.panel.refresh();
  await flush();
  await m.pick("auto");
  read.release();
  await refreshed;
  expect([m.chosen(), m.said()]).toStrictEqual([["auto"], "Tasks now work without asking in 2 folders you allowed."]);
});

test("the last of two quick presses wins", async () => {
  const m = await mounted();
  const save = hold();
  m.t.held = save.until;
  await m.pick("auto");
  await m.pick("manual");
  const sentDuringSave = m.t.asked;
  save.release();
  await flush();
  expect(sentDuringSave).toBe(1);
  expect([m.t.sent.length, m.t.mode, m.chosen(), m.said()]).toStrictEqual([2, "manual", ["manual"], ""]);
});

test("presses during a save end as one change from the mode the person saw first", async () => {
  const from = async (mode: "manual" | "auto", presses: string[]): Promise<unknown[]> => {
    const m = await mounted({ mode });
    const save = hold();
    m.t.held = save.until;
    for (const press of presses) await m.pick(press);
    save.release();
    await flush();
    return [m.t.mode, m.said()];
  };
  expect(await from("manual", ["auto", "manual", "auto"])).toStrictEqual(["auto", "Tasks now work without asking in 2 folders you allowed."]);
  expect(await from("auto", ["manual", "auto"])).toStrictEqual(["auto", ""]);
});

test("when neither the save nor the mode can be confirmed the row claims no mode, and either one can be pressed again", async () => {
  const m = await mounted();
  const save = hold();
  m.t.held = save.until;
  m.t.loseReply = true;
  await m.pick("auto");
  await m.pick("manual");
  m.t.down = true;
  save.release();
  await flush();
  expect([m.chosen(), m.said()]).toStrictEqual([[], "Not saved. Try again."]);
  m.t.down = m.t.loseReply = false;
  await m.pick("auto");
  expect([m.t.mode, m.chosen(), m.said()]).toStrictEqual(["auto", ["auto"], "Tasks now work without asking in 2 folders you allowed."]);
});

const buttons = (root: HTMLElement): string[] => [...root.querySelectorAll("button")].map((b) => b.textContent ?? "");
const push = async (root: HTMLElement, label: string): Promise<void> => {
  [...root.querySelectorAll("button")].find((b) => b.textContent === label)!.click();
  await flush();
};

test("Bypass is saved only after the warning, with a confirmation", async () => {
  const m = await mounted({ mode: "auto" });
  await m.pick("bypass");
  expect([m.t.sent, m.chosen(), buttons(m.root)]).toStrictEqual([[], ["auto"], ["Keep Auto", "Turn on Bypass"]]);
  expect(m.root.textContent).toContain("without a sandbox and without asking. They can read your keys, change any file and send data anywhere. A program started in Bypass can keep running after you switch back, and could turn Bypass on again.");
  expect(document.activeElement?.textContent).toBe("Keep Auto");
  await push(m.root, "Turn on Bypass");
  expect([m.t.sent, m.chosen(), buttons(m.root)]).toStrictEqual([[["/tasks/mode", { mode: "bypass", confirm: true }]], ["bypass"], []]);
  await m.pick("auto");
  expect([m.t.mode, m.chosen()]).toStrictEqual(["auto", ["auto"]]);
});

test("a no to Bypass, or another choice, takes the warning away and saves no Bypass", async () => {
  const m = await mounted({ mode: "manual" });
  await m.pick("bypass");
  await push(m.root, "Keep Manual");
  expect([m.t.sent, m.chosen(), buttons(m.root)]).toStrictEqual([[], ["manual"], []]);
  await m.pick("bypass");
  await m.pick("auto");
  expect([m.t.sent, m.chosen(), buttons(m.root)]).toStrictEqual([[["/tasks/mode", { mode: "auto" }]], ["auto"], []]);
});

test("the words about the modes name the questions that stay in Bypass", async () => {
  const m = await mounted({ mode: "auto" });
  const about = ["manual", "auto", "bypass"].map((mode) => describedBy(m.root.querySelector(`input[value="${mode}"]`))?.textContent);
  expect(about).toEqual([
    "Asks before every change and command.",
    "Works alone in folders you allowed. Can change and delete files there.",
    "Runs without protection and doesn’t ask, except for tools set to Ask first and requests that came from outside text.",
  ]);
});
