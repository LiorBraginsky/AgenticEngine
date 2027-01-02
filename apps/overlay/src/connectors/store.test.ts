import { afterEach, expect, test } from "bun:test";
import type { ConnectorView, Policy } from "./connectors-api.js";
import { afterClick, connector, fire, gone, json, pickOf, q, until, world, type Req, type World, type WorldOptions } from "./connectors.test-util.js";

let here: World | undefined;
afterEach(() => {
  here?.stop();
  here = undefined;
});

const TOOL = "tool search";
const refused = (): Response => json({ error: "bad_body", message: "not saved" }, 400);
const lost = (): Promise<Response> => Promise.reject(new TypeError("away"));

async function open(connectors: ConnectorView[], more: WorldOptions = {}): Promise<World & { value(id: string): string; pick(id: string, policy: Policy): void }> {
  const w = (here = world({ connectors, routes: { PATCH: refused }, ...more }));
  await w.store.refresh();
  for (const { id } of connectors) w.page(id);
  return { ...w, value: (id) => pickOf(w.page(id), id, TOOL).value(), pick: (id, policy) => pickOf(w.page(id), id, TOOL).pick(policy) };
}

const waiting = (): { ask(): Promise<Response>; answers: ((r: Response) => void)[] } => {
  const answers: ((r: Response) => void)[] = [];
  return { answers, ask: () => new Promise((answer) => answers.push(answer)) };
};

function relists(): { queue: (() => void)[]; schedule(fn: () => void): () => void; next(): void } {
  const queue: (() => void)[] = [];
  return {
    queue,
    schedule(fn) {
      queue.push(fn);
      return () => { if (queue.includes(fn)) queue.splice(queue.indexOf(fn), 1); };
    },
    next: () => queue.shift()?.(),
  };
}

test("two connectors with a tool of the same name have controls of different names, and each saves to its own connector", async () => {
  const s = await open([connector("notes"), connector("mail")], { routes: { PATCH: () => json({ connector: connector("mail", "off") }) } });
  s.pick("mail", "off");
  await until(() => s.sent("PATCH").length === 1 && s.store.find("mail")?.tools[0]?.policy === "off");
  expect(s.sent("PATCH").map(({ path, body }) => ({ path, body }))).toStrictEqual([{ path: "/connectors/mail", body: { tools: { search: "off" } } }]);
  expect([s.value("notes"), s.value("mail")]).toStrictEqual(["ask", "off"]);
});

test("a permission that was not saved goes back to the stored one, says why and can be tried again", async () => {
  const s = await open([connector("notes")]);
  s.pick("notes", "auto");
  expect(s.value("notes")).toBe("auto");
  await until(() => s.said() === "not saved");
  expect(s.value("notes")).toBe("ask");
  s.pick("notes", "auto");
  await until(() => s.sent("PATCH").length === 2);
});

test("a list asked for before a permission was saved does not bring the old one back", async () => {
  const slow = waiting();
  const engine = { policy: "ask" as Policy, isSlow: false };
  const s = await open([connector("notes")], { routes: {
    "GET /connectors": () => (engine.isSlow ? slow.ask() : json({ connectors: [connector("notes", engine.policy)] })),
    PATCH: () => { engine.policy = "off"; return json({ connector: connector("notes", "off") }); },
  } });
  engine.isSlow = true;
  const refreshed = s.store.refresh();
  await until(() => slow.answers.length === 1);
  engine.isSlow = false;
  s.pick("notes", "off");
  await until(() => s.sent("PATCH").length === 1 && s.store.find("notes")?.tools[0]?.policy === "off");
  await afterClick();
  slow.answers[0]?.(json({ connectors: [connector("notes", "ask")] }));
  await refreshed;
  expect(s.value("notes")).toBe("off");
});

test("while permissions are being saved they are shown as picked, whatever a refresh brings, and go to the engine one by one", async () => {
  const patch = waiting();
  const s = await open([connector("notes"), connector("mail")], { routes: { PATCH: patch.ask } });
  s.pick("notes", "off");
  s.pick("mail", "off");
  await until(() => patch.answers.length === 1);
  s.engine.connectors = [connector("notes"), connector("mail", "auto")];
  await s.store.refresh();
  expect([s.value("notes"), s.value("mail"), s.sent("PATCH").length]).toStrictEqual(["off", "off", 1]);
  patch.answers[0]?.(json({ connector: connector("notes", "off") }));
  await until(() => patch.answers.length === 2);
  patch.answers[1]?.(json({ connector: connector("mail", "off") }));
  await until(() => s.said() === "");
  await afterClick();
  expect([s.value("notes"), s.value("mail")]).toStrictEqual(["off", "off"]);
  expect(s.sent("PATCH").map((r) => r.path)).toStrictEqual(["/connectors/notes", "/connectors/mail"]);
});

test("a save that got no answer though the engine kept it is shown as stored, and its failure is not wiped by the next save", async () => {
  const s = await open([connector("notes"), connector("mail")], { routes: { PATCH: ({ path }: Req) => {
    if (path !== "/connectors/notes") return json({ connector: connector("mail", "off") });
    s.engine.connectors = [connector("notes", "off"), connector("mail", "off")];
    return json({ error: "internal", message: "no answer" }, 500);
  } } });
  s.pick("notes", "off");
  s.pick("mail", "off");
  await until(() => s.sent("GET").length === 2);
  await afterClick();
  expect([s.value("notes"), s.value("mail"), q(s.list, ".cx-said").dataset["kind"]]).toStrictEqual(["off", "off", "error"]);
});

for (const [end, act] of [
  ["the click is over", () => fire(document.body, "pointerup")],
  ["the pointer moves with no button down", () => document.body.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true, buttons: 0 }) as unknown as Event)],
  ["a key is pressed", () => document.body.dispatchEvent(new window.KeyboardEvent("keyup", { bubbles: true, key: "Shift" }) as unknown as Event)],
] as const) {
  test(`news that lands while a control is pressed waits until ${end}`, async () => {
    const s = await open([connector("notes"), connector("mail")]);
    const tile = q(s.list, '[name="connector mail"]');
    fire(tile, "pointerdown");
    s.engine.connectors = [connector("notes", "auto")];
    await s.store.refresh();
    expect([tile.isConnected, s.list.querySelectorAll("[data-item]").length]).toStrictEqual([true, 2]);
    act();
    await until(() => s.list.querySelectorAll("[data-item]").length === 1);
  });
}

test("news waits while the button is still down and the pointer moves", async () => {
  const s = await open([connector("notes"), connector("mail")]);
  fire(q(s.list, '[name="connector mail"]'), "pointerdown");
  s.engine.connectors = [];
  await s.store.refresh();
  document.body.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true, buttons: 1 }) as unknown as Event);
  await afterClick();
  expect(s.list.querySelectorAll("[data-item]").length).toBe(2);
});

test("while a connector is connecting the list is read again until it settles, and then no more", async () => {
  const settle = relists();
  const s = await open([connector("notes", "ask", { status: "connecting" })], { scheduleSettle: settle.schedule });
  expect(settle.queue.length).toBe(1);
  settle.next();
  await until(() => settle.queue.length === 1);
  s.engine.connectors = [connector("notes")];
  settle.next();
  await until(() => s.store.find("notes")?.status === "ready");
  expect(settle.queue.length).toBe(0);
});

test("a connector stuck connecting is read again ten times at most, and a refresh starts the count over", async () => {
  const settle = relists();
  const s = await open([connector("notes", "ask", { status: "connecting" })], { scheduleSettle: settle.schedule });
  for (let i = 1; i <= 10; i++) {
    await until(() => settle.queue.length === 1 && s.sent("GET").length === i);
    settle.next();
  }
  await until(() => s.sent("GET").length === 11);
  await afterClick();
  expect(settle.queue.length).toBe(0);
  await s.store.refresh();
  expect(settle.queue.length).toBe(1);
});

interface Line { isAway: boolean; stored: ConnectorView[] }
const line = (...stored: ConnectorView[]): Line => ({ isAway: false, stored });
const listOf = (at: Line) => (): Response | Promise<Response> => (at.isAway ? lost() : json({ connectors: at.stored }));

test("a list that cannot be read again keeps the connectors, says so, and is tried again", async () => {
  const settle = relists();
  const at = line(connector("notes", "ask", { status: "connecting" }));
  const s = await open(at.stored, { scheduleSettle: settle.schedule, routes: { "GET /connectors": listOf(at) } });
  at.isAway = true;
  settle.next();
  await until(() => s.said() !== "");
  expect([s.list.querySelectorAll("[data-item]").length, settle.queue.length]).toStrictEqual([1, 1]);
  Object.assign(at, line(connector("notes", "auto")));
  settle.next();
  await until(() => s.value("notes") === "auto");
  expect(s.said()).toBe("");
});

test("an engine that is away from the start is said, no connectors are not claimed, and the list is tried again", async () => {
  const settle = relists();
  const at = { ...line(), isAway: true };
  const s = await open([], { scheduleSettle: settle.schedule, routes: { "GET /connectors": listOf(at) } });
  expect([s.said(), q(s.list, ".cx-none").hidden, settle.queue.length]).toStrictEqual(["Engine unreachable — is it running?", true, 1]);
  at.isAway = false;
  settle.next();
  await until(() => !q(s.list, ".cx-none").hidden);
  expect(s.said()).toBe("");
});

test("why a permission was refused stays on screen when the list cannot be read, and after the window comes back", async () => {
  const at = line(connector("notes"));
  const s = await open(at.stored, { scheduleSettle: () => () => undefined, routes: { "GET /connectors": listOf(at), PATCH: () => { at.isAway = true; return refused(); } } });
  s.pick("notes", "auto");
  await until(() => s.sent("GET").length === 2);
  await afterClick();
  expect([s.value("notes"), s.said()]).toStrictEqual(["ask", "not saved"]);
  await s.store.refresh();
  at.isAway = false;
  await s.store.refresh();
  expect([s.value("notes"), s.said()]).toStrictEqual(["ask", "not saved"]);
});

test("a refresh that began before a save was refused does not wipe the reason when it ends", async () => {
  const slow = waiting();
  const engine = { isSlow: false };
  const s = await open([connector("notes")], { routes: { "GET /connectors": () => (engine.isSlow ? slow.ask() : json({ connectors: [connector("notes")] })), PATCH: refused } });
  engine.isSlow = true;
  const refreshed = s.store.refresh();
  await until(() => slow.answers.length === 1);
  engine.isSlow = false;
  s.pick("notes", "auto");
  await until(() => s.said() === "not saved");
  slow.answers[0]?.(json({ connectors: [connector("notes")] }));
  await refreshed;
  expect(s.said()).toBe("not saved");
});

test("a save that failed while the engine was away says so after it is back, and the page shows what is stored", async () => {
  const settle = relists();
  const at = line(connector("notes", "ask", { status: "connecting" }));
  const fails: (() => void)[] = [];
  const s = await open(at.stored, { scheduleSettle: settle.schedule, routes: { "GET /connectors": listOf(at), PATCH: () => new Promise((_, fail) => fails.push(() => fail(new TypeError("away")))) } });
  at.isAway = true;
  settle.next();
  await until(() => s.said() !== "");
  s.pick("notes", "off");
  await until(() => fails.length === 1);
  Object.assign(at, line(connector("notes", "off")));
  fails[0]?.();
  await until(() => s.store.find("notes")?.status === "ready");
  expect([s.value("notes"), s.said().includes("unreachable")]).toStrictEqual(["off", true]);
});

test("a save that worked does not hide that another permission could not be read again", async () => {
  const at = line(connector("notes"), connector("mail"));
  const s = await open(at.stored, { scheduleSettle: () => () => undefined, routes: { "GET /connectors": listOf(at), PATCH: ({ path }: Req) => {
    if (path === "/connectors/mail") return json({ connector: connector("mail", "off") });
    at.isAway = true;
    return json({ error: "internal", message: "no answer" }, 500);
  } } });
  s.pick("notes", "off");
  await until(() => s.sent("GET").length === 2);
  await afterClick();
  const reason = s.said();
  s.pick("mail", "off");
  await until(() => s.sent("PATCH").length === 2);
  await afterClick();
  expect([reason === "", s.said()]).toStrictEqual([false, reason]);
  at.isAway = false;
  await s.store.refresh();
  expect(s.said()).toBe("");
});

test("a reason from the page a person left does not follow them, but a lost engine does", async () => {
  const at = line(connector("notes"));
  const s = await open(at.stored, { scheduleSettle: () => () => undefined, routes: { "GET /connectors": listOf(at), PATCH: refused } });
  s.pick("notes", "off");
  await until(() => s.said() === "not saved");
  s.store.hush();
  expect(s.said()).toBe("");
  at.isAway = true;
  await s.store.refresh();
  s.store.hush();
  expect(s.said()).toContain("unreachable");
});

test("stopping the store takes the next reading back", async () => {
  const settle = relists();
  const s = await open([connector("notes", "ask", { status: "connecting" })], { scheduleSettle: settle.schedule });
  s.store.stop();
  expect(settle.queue.length).toBe(0);
});

test("removing a connector takes it off the list even when the list cannot be read again, and says what went wrong", async () => {
  const at = line(connector("notes"), connector("mail"));
  const s = await open(at.stored, { scheduleSettle: () => () => undefined, routes: {
    "GET /connectors": listOf(at),
    DELETE: () => { at.isAway = true; return gone(); },
    PATCH: refused,
  } });
  s.pick("notes", "auto");
  await until(() => s.said() === "not saved");
  expect(await s.store.remove("mail")).toBe(true);
  expect([s.store.list()?.map((c) => c.id), s.said().includes("unreachable")]).toStrictEqual([["notes"], true]);
  Object.assign(at, line(connector("notes")));
  await s.store.refresh();
  expect(s.said()).toBe("");
});

test("of two readings the newer one wins, whichever answers last", async () => {
  const slow = waiting();
  const engine = { isSlow: false };
  const s = await open([connector("notes")], { routes: { "GET /connectors": () => (engine.isSlow ? slow.ask() : json({ connectors: [connector("notes")] })) } });
  engine.isSlow = true;
  const readings = [s.store.refresh(), s.store.refresh()];
  await until(() => slow.answers.length === 2);
  slow.answers[1]?.(json({ connectors: [connector("notes", "off")] }));
  slow.answers[0]?.(json({ connectors: [connector("notes", "auto")] }));
  await Promise.all(readings);
  expect(s.value("notes")).toBe("off");
});

test("a reading that ends after the store stopped asks for no other", async () => {
  const settle = relists();
  const slow = waiting();
  const engine = { isSlow: false };
  const s = await open([connector("notes")], { scheduleSettle: settle.schedule, routes: { "GET /connectors": () => (engine.isSlow ? slow.ask() : json({ connectors: [connector("notes")] })) } });
  engine.isSlow = true;
  const reading = s.store.refresh();
  await until(() => slow.answers.length === 1);
  s.store.stop();
  slow.answers[0]?.(json({ connectors: [connector("notes", "off", { status: "connecting" })] }));
  await reading;
  expect([settle.queue.length, s.store.find("notes")?.status]).toStrictEqual([0, "ready"]);
});

test("a check that answers connecting is followed until it settles, and an action of the person starts the count over", async () => {
  const settle = relists();
  const busy = connector("notes", "ask", { status: "connecting" });
  const s = await open([connector("notes", "ask", { status: "error" })], { scheduleSettle: settle.schedule, routes: {
    "POST /connectors/notes/check": () => json({ connector: busy }), "POST /connectors": () => json({ error: "bad", message: "no" }, 400),
  } });
  const useUp = async (): Promise<number> => {
    let times = 0;
    for (; settle.queue.length > 0; times++) {
      const seen = s.sent("GET").length;
      settle.next();
      await until(() => s.sent("GET").length > seen);
      await afterClick();
    }
    return times;
  };
  expect(settle.queue.length).toBe(0);
  s.engine.connectors = [busy];
  await s.store.check("notes");
  expect(await useUp()).toBe(10);
  await s.store.add({ name: "x", transport: { type: "http", url: "https://x.example.com/mcp" } });
  expect(await useUp()).toBeGreaterThan(8);
  await s.store.check("notes");
  expect(await useUp()).toBe(10);
});
