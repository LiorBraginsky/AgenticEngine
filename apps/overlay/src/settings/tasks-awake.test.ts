import { afterEach, expect, test } from "bun:test";
import { createTasksAwake } from "./tasks-awake.js";

afterEach(() => document.body.replaceChildren());
const flush = async (): Promise<void> => { for (let i = 0; i < 60; i++) await Promise.resolve(); };

function mounted(keepAwake?: boolean) {
  const t = {
    settings: { usage: "voice", tasks: { mode: "manual", ...(keepAwake === undefined ? {} : { keepAwake }) } } as Record<string, unknown>,
    puts: [] as unknown[],
    down: false,
    loseReply: false,
    held: undefined as Promise<void> | undefined,
  };
  const row = createTasksAwake({
    baseUrl: "http://127.0.0.1:7777",
    token: "T",
    fetchFn: async (_url, init) => {
      if (t.down) throw new Error("down");
      if (init?.method === "PUT") {
        t.puts.push(JSON.parse(String(init.body)));
        await t.held;
        t.settings = t.puts.at(-1) as Record<string, unknown>;
        if (t.loseReply) throw new Error("lost");
      }
      return Response.json({ settings: t.settings, revision: "r1", status: {}, catalog: {} });
    },
  });
  document.body.append(row.element);
  const box = row.element.querySelector("input")!;
  const said = (): string => row.element.querySelector('[role="status"]')?.textContent ?? "";
  return { t, row, box, said, press: async () => { box.click(); await flush(); } };
}

test("the switch shows what is saved, off when nothing is", async () => {
  const none = mounted();
  await none.row.refresh();
  expect(none.box.checked).toBe(false);
  const on = mounted(true);
  await on.row.refresh();
  expect(on.box.checked).toBe(true);
});

test("a press saves only this, on top of the settings as they are now", async () => {
  const m = mounted();
  await m.press();
  expect(m.t.puts).toStrictEqual([{ usage: "voice", tasks: { mode: "manual", keepAwake: true } }]);
  expect([m.box.checked, m.said()]).toStrictEqual([true, ""]);
});

test("a switch that was not saved goes back and says so; one whose reply got lost shows what was saved", async () => {
  const m = mounted();
  m.t.down = true;
  await m.press();
  expect([m.box.checked, m.said()]).toStrictEqual([false, "Not saved. Try again."]);
  m.t.down = false;
  m.t.loseReply = true;
  await m.press();
  expect([m.box.checked, m.said()]).toStrictEqual([true, ""]);
});

test("the last of two quick presses wins", async () => {
  const m = mounted();
  const save = Promise.withResolvers<void>();
  m.t.held = save.promise;
  await m.press();
  await m.press();
  save.resolve();
  await flush();
  expect([m.t.puts.length, m.box.checked]).toStrictEqual([2, false]);
  expect(m.t.settings["tasks"]).toStrictEqual({ mode: "manual", keepAwake: false });
});
