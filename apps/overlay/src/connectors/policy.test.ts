import { afterEach, expect, test } from "bun:test";
import { listOn, pressKey } from "../ui/dropdown/dropdown.test-util.js";
import type { ConnectorView, Policy } from "./connectors-api.js";
import { mountConnectorsPanel, type ConnectorsPanel } from "./panel.js";

const connector = (id: string, policy: Policy): ConnectorView => ({
  id, name: id, enabled: true, source: "manual", status: "ready",
  transport: { type: "http", url: `https://${id}.example.com/mcp` },
  tools: [{ name: "search", policy, read_only: false, has_app: false }],
});
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

const afterClick = (): Promise<void> => new Promise((next) => setTimeout(next, 5));

interface Sent { path: string; body: unknown }

let panel: ConnectorsPanel | undefined;
afterEach(() => {
  panel?.destroy();
  panel = undefined;
  document.body.replaceChildren();
});

async function until(done: () => boolean): Promise<void> {
  for (const end = Date.now() + 4_000; !done(); await new Promise((next) => setTimeout(next, 1))) if (Date.now() > end) throw new Error("it did not happen");
}

async function open(connectors: ConnectorView[], answer: { list?: () => Promise<Response>; patch?: (sent: Sent) => Response | Promise<Response>; remove?: () => Response; scheduleSettle?: (relist: () => void) => () => void } = {}) {
  const engine = { connectors };
  const sent: Sent[] = [];
  const el = document.createElement("div");
  document.body.append(el);
  panel = mountConnectorsPanel(el, {
    ...(answer.scheduleSettle === undefined ? {} : { scheduleSettle: answer.scheduleSettle }),
    api: {
      baseUrl: "http://127.0.0.1:7777",
      token: "tok-test",
      fetchFn: async (url: string, init?: RequestInit) => {
        const path = new URL(url).pathname;
        if (init?.method === "DELETE") return answer.remove?.() ?? json({ error: "not_found" }, 404);
        if (init?.method !== "PATCH") return path === "/connectors" ? (answer.list?.() ?? json({ connectors: engine.connectors })) : json({ error: "not_found" }, 404);
        const one = { path, body: JSON.parse(String(init.body)) as unknown };
        sent.push(one);
        return answer.patch?.(one) ?? json({ error: "bad_body", message: "not saved" }, 400);
      },
    },
  });
  await until(() => el.querySelectorAll(".cx-connector").length === connectors.length);
  const list = (id: string) => listOn(el, `policy ${id} search`);
  return { el, engine, sent, list, panel };
}

test("two connectors with a tool of the same name have lists of different names, and each saves to its own connector", async () => {
  const s = await open([connector("notes", "ask"), connector("mail", "ask")], { patch: () => json({ connector: connector("mail", "off") }) });
  const names = [...s.el.querySelectorAll<HTMLButtonElement>(".dd-trigger")].map((b) => b.name);
  expect(new Set(names).size).toBe(2);
  s.list("mail").pick("Off");
  await until(() => s.list("mail").trigger.value === "off");
  expect(s.sent).toEqual([{ path: "/connectors/mail", body: { tools: { search: "off" } } }]);
  expect(s.list("notes").trigger.value).toBe("ask");
});

test("a background refresh leaves an open list alone, and what it brought is drawn when the list closes", async () => {
  const s = await open([connector("notes", "off"), connector("mail", "ask")]);
  const before = s.list("notes");
  before.trigger.focus();
  before.open();
  s.engine.connectors = [connector("notes", "off"), connector("mail", "auto")];
  await s.panel.refresh();
  expect([before.trigger.isConnected, before.isOpen(), s.list("mail").trigger.value]).toEqual([true, true, "ask"]);
  pressKey("Escape");
  await until(() => s.list("mail").trigger.value === "auto");
  expect([document.activeElement === s.list("notes").trigger, s.list("notes").isOpen(), s.sent]).toEqual([true, false, []]);
});

test("a permission that was not saved goes back to the stored one, says why and can be tried again", async () => {
  const s = await open([connector("notes", "ask")]);
  s.list("notes").pick("Auto");
  await until(() => !s.list("notes").trigger.disabled);
  expect([s.list("notes").trigger.value, s.el.querySelector(".cx-status")?.textContent]).toEqual(["ask", "not saved"]);
});

test("a list of connectors asked for before a permission was saved does not bring the old one back", async () => {
  const waiting: ((r: Response) => void)[] = [];
  let hold = false;
  const engine = { policy: "ask" as Policy };
  const s = await open([connector("notes", "ask")], {
    list: () => (hold ? new Promise((answer) => waiting.push(answer)) : Promise.resolve(json({ connectors: [connector("notes", engine.policy)] }))),
    patch: () => { engine.policy = "off"; return json({ connector: connector("notes", "off") }); },
  });
  hold = true;
  const refreshed = s.panel.refresh();
  await until(() => waiting.length === 1);
  hold = false;
  s.list("notes").pick("Off");
  await until(() => s.list("notes").trigger.value === "off");
  waiting[0]?.(json({ connectors: [connector("notes", "ask")] }));
  await refreshed;
  expect(s.list("notes").trigger.value).toBe("off");
});

test("while a permission is being saved it is shown as picked and cannot be picked again, whatever a refresh brings", async () => {
  const answers: ((r: Response) => void)[] = [];
  const s = await open([connector("notes", "ask"), connector("mail", "ask")], { patch: () => new Promise((answer) => answers.push(answer)) });
  s.list("notes").open();
  s.engine.connectors = [connector("notes", "ask"), connector("mail", "auto")];
  await s.panel.refresh();
  s.list("notes").pick("Off");
  s.list("mail").pick("Off");
  await until(() => answers.length === 1);
  await s.panel.refresh();
  await afterClick();
  expect(["notes", "mail"].map((id) => [s.list(id).trigger.value, s.list(id).trigger.disabled])).toEqual([["off", true], ["off", true]]);
  answers[0]?.(json({ connector: connector("notes", "off") }));
  await until(() => answers.length === 2);
  answers[1]?.(json({ connector: connector("mail", "off") }));
  await until(() => !s.list("mail").trigger.disabled);
  expect(["notes", "mail"].map((id) => [s.list(id).trigger.value, s.list(id).trigger.disabled])).toEqual([["off", false], ["off", false]]);
  expect(s.sent.map((one) => one.path)).toEqual(["/connectors/notes", "/connectors/mail"]);
});

test("a press that closes the list reaches the control under it, and the held news is drawn after the click", async () => {
  const s = await open([connector("notes", "ask"), connector("mail", "ask")]);
  s.list("notes").open();
  s.engine.connectors = [connector("notes", "auto"), connector("mail", "ask")];
  await s.panel.refresh();
  const enable = s.el.querySelector<HTMLInputElement>('[data-id="mail"] .cx-enable');
  const pointer = (type: string): unknown => enable?.dispatchEvent(new window.Event(type, { bubbles: true }) as unknown as Event);
  pointer("pointerdown");
  await afterClick();
  expect([s.list("notes").isOpen(), enable?.isConnected, s.list("notes").trigger.value]).toEqual([false, true, "ask"]);
  pointer("pointerup");
  await until(() => s.list("notes").trigger.value === "auto");
});

test("a save that got no answer though the engine kept it is shown as stored, and its failure is not wiped by the next save", async () => {
  const s = await open([connector("notes", "ask"), connector("mail", "ask")], {
    patch: ({ path }) => {
      if (path !== "/connectors/notes") return json({ connector: connector("mail", "off") });
      s.engine.connectors = [connector("notes", "off"), connector("mail", "off")];
      return json({ error: "internal", message: "no answer" }, 500);
    },
  });
  s.list("notes").pick("Off");
  s.list("mail").pick("Off");
  await until(() => !s.list("notes").trigger.disabled && s.list("notes").trigger.value === "off");
  expect([s.list("mail").trigger.value, s.el.querySelector<HTMLElement>(".cx-status")?.dataset["kind"]]).toEqual(["off", "error"]);
});

test("a refresh that lands while a control in the list is pressed waits for the click", async () => {
  const s = await open([connector("notes", "ask")]);
  const enable = s.el.querySelector<HTMLInputElement>(".cx-enable");
  const pointer = (type: string): unknown => enable?.dispatchEvent(new window.Event(type, { bubbles: true }) as unknown as Event);
  pointer("pointerdown");
  s.engine.connectors = [connector("notes", "auto")];
  await s.panel.refresh();
  expect(enable?.isConnected).toBe(true);
  pointer("pointerup");
  await until(() => s.list("notes").trigger.value === "auto");
});

test("a press below the list that closes it lands before the held news moves the page", async () => {
  const s = await open([connector("notes", "ask"), connector("mail", "ask")]);
  s.list("notes").open();
  s.engine.connectors = [connector("notes", "ask")];
  await s.panel.refresh();
  const press = (type: string): unknown => document.body.dispatchEvent(new window.Event(type, { bubbles: true }) as unknown as Event);
  press("pointerdown");
  await afterClick();
  expect([s.list("notes").isOpen(), s.el.querySelectorAll(".cx-connector").length]).toEqual([false, 2]);
  press("pointerup");
  await until(() => s.el.querySelectorAll(".cx-connector").length === 1);
});

for (const [next, act] of [
  ["the next click", (page: EventTarget) => ["pointerdown", "pointerup"].forEach((type) => page.dispatchEvent(new window.Event(type, { bubbles: true }) as unknown as Event))],
  ["the pointer moving with no button down", (page: EventTarget) => page.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true, buttons: 0 }) as unknown as Event)],
  ["a key", (page: EventTarget) => page.dispatchEvent(new window.KeyboardEvent("keyup", { bubbles: true, key: "Shift" }) as unknown as Event)],
] as const) {
  test(`held news whose press never ended is drawn with ${next}`, async () => {
    const s = await open([connector("notes", "ask")]);
    s.list("notes").open();
    s.engine.connectors = [connector("notes", "off")];
    await s.panel.refresh();
    document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true }) as unknown as Event);
    await afterClick();
    expect(s.list("notes").trigger.value).toBe("ask");
    act(document.body);
    await until(() => s.list("notes").trigger.value === "off");
  });
}

test("held news waits while the button is still down, also in the press after one that never ended", async () => {
  const s = await open([connector("notes", "ask")]);
  s.list("notes").open();
  s.engine.connectors = [connector("notes", "off")];
  await s.panel.refresh();
  document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true }) as unknown as Event);
  document.body.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true, buttons: 1 }) as unknown as Event);
  document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true }) as unknown as Event);
  await afterClick();
  expect(s.list("notes").trigger.value).toBe("ask");
});

test("a scheduled re-list that fails keeps the rows, says so, and is tried again", async () => {
  const relists: (() => void)[] = [];
  const connecting: ConnectorView = { ...connector("notes", "ask"), status: "connecting" };
  let away = false;
  let stored = connecting;
  const s = await open([connecting], {
    scheduleSettle: (relist) => { relists.push(relist); return () => undefined; },
    list: () => (away ? Promise.reject(new TypeError("away")) : Promise.resolve(json({ connectors: [stored] }))),
  });
  const status = (): string => s.el.querySelector(".cx-status")?.textContent ?? "";
  away = true;
  relists.at(-1)?.();
  await until(() => status() !== "");
  expect([s.el.querySelectorAll(".cx-connector").length, relists.length]).toEqual([1, 2]);
  away = false;
  stored = connector("notes", "auto");
  relists.at(-1)?.();
  await until(() => s.list("notes").trigger.value === "auto");
  expect(status()).toBe("");
});

test("why a permission was refused stays on screen when the list cannot be read again", async () => {
  let away = false;
  let asked = 0;
  const s = await open([connector("notes", "ask")], {
    list: () => {
      if (!away) return Promise.resolve(json({ connectors: [connector("notes", "ask")] }));
      asked++;
      return Promise.reject(new TypeError("away"));
    },
    patch: () => { away = true; return json({ error: "bad_body", message: "not saved" }, 400); },
  });
  s.list("notes").pick("Auto");
  await until(() => asked > 0 && !s.list("notes").trigger.disabled);
  await afterClick();
  expect([s.list("notes").trigger.value, s.el.querySelector(".cx-status")?.textContent]).toEqual(["ask", "not saved"]);
});

test("a save that failed while the engine was away says so after it is back, and the row shows what is stored", async () => {
  const relists: (() => void)[] = [];
  const answers: (() => void)[] = [];
  let away = false;
  let policy: Policy = "ask";
  const s = await open([{ ...connector("notes", "ask"), status: "connecting" }], {
    scheduleSettle: (relist) => { relists.push(relist); return () => undefined; },
    list: () => (away ? Promise.reject(new TypeError("away")) : Promise.resolve(json({ connectors: [{ ...connector("notes", policy), status: policy === "ask" ? "connecting" : "ready" }] }))),
    patch: () => new Promise((_, lost) => answers.push(() => lost(new TypeError("away")))),
  });
  const status = (): string => s.el.querySelector(".cx-status")?.textContent ?? "";
  away = true;
  relists.at(-1)?.();
  await until(() => status() !== "");
  s.list("notes").pick("Off");
  await until(() => answers.length === 1);
  away = false;
  policy = "off";
  answers[0]?.();
  await until(() => !s.list("notes").trigger.disabled && s.list("notes").trigger.value === "off");
  expect(status()).toContain("unreachable");
});

test("when a save got no answer and the list cannot be read, the list is read again though nothing is connecting", async () => {
  const relists: (() => void)[] = [];
  let away = false;
  let policy: Policy = "ask";
  const s = await open([connector("notes", "ask")], {
    scheduleSettle: (relist) => { relists.push(relist); return () => undefined; },
    list: () => (away ? Promise.reject(new TypeError("away")) : Promise.resolve(json({ connectors: [connector("notes", policy)] }))),
    patch: () => { away = true; policy = "off"; return Promise.reject(new TypeError("away")); },
  });
  s.list("notes").pick("Off");
  await until(() => relists.length === 1);
  away = false;
  relists[0]?.();
  await until(() => s.list("notes").trigger.value === "off");
  expect(relists.length).toBe(1);
});

test("coming back to the window does not wipe why a permission was refused, whether the list can be read or not", async () => {
  let away = false;
  const s = await open([connector("notes", "ask")], { list: () => (away ? Promise.reject(new TypeError("away")) : Promise.resolve(json({ connectors: [connector("notes", "ask")] }))) });
  const status = (): string => s.el.querySelector(".cx-status")?.textContent ?? "";
  s.list("notes").pick("Auto");
  await until(() => !s.list("notes").trigger.disabled);
  await s.panel.refresh();
  expect(status()).toBe("not saved");
  away = true;
  await s.panel.refresh();
  away = false;
  await s.panel.refresh();
  expect([status(), s.list("notes").trigger.value]).toEqual(["not saved", "ask"]);
});

test("a refresh that began before a save was refused does not wipe the reason when it ends", async () => {
  const waiting: (() => void)[] = [];
  let slow = false;
  const answer = (): Response => json({ connectors: [connector("notes", "ask")] });
  const s = await open([connector("notes", "ask")], { list: () => (slow ? new Promise((done) => waiting.push(() => done(answer()))) : Promise.resolve(answer())) });
  slow = true;
  const refreshed = s.panel.refresh();
  await until(() => waiting.length === 1);
  slow = false;
  s.list("notes").pick("Auto");
  await until(() => !s.list("notes").trigger.disabled);
  waiting[0]?.();
  await refreshed;
  expect(s.el.querySelector(".cx-status")?.textContent).toBe("not saved");
});

test("a save that worked does not hide that another permission could not be read again", async () => {
  let away = false;
  const s = await open([connector("notes", "ask"), connector("mail", "ask")], {
    scheduleSettle: () => () => undefined,
    list: () => (away ? Promise.reject(new TypeError("away")) : Promise.resolve(json({ connectors: [connector("notes", "ask"), connector("mail", "ask")] }))),
    patch: ({ path }) => {
      if (path === "/connectors/mail") return json({ connector: connector("mail", "off") });
      away = true;
      return json({ error: "internal", message: "no answer" }, 500);
    },
  });
  const status = (): string => s.el.querySelector(".cx-status")?.textContent ?? "";
  s.list("notes").pick("Off");
  await until(() => !s.list("notes").trigger.disabled && status() !== "");
  await afterClick();
  const reason = status();
  s.list("mail").pick("Off");
  await until(() => !s.list("mail").trigger.disabled && s.list("mail").trigger.value === "off");
  expect(status()).toBe(reason);
  away = false;
  await s.panel.refresh();
  expect(status()).toBe("");
});

test("a permission saved on the second try does not leave the first failure on screen once the list is read", async () => {
  const relists: (() => void)[] = [];
  let away = true;
  let policy: Policy = "ask";
  let listed = 0;
  const s = await open([connector("notes", "ask")], {
    scheduleSettle: (relist) => { relists.push(relist); return () => undefined; },
    list: () => (away && ++listed > 1 ? Promise.reject(new TypeError("away")) : Promise.resolve(json({ connectors: [connector("notes", policy)] }))),
    patch: () => {
      if (away) return Promise.reject(new TypeError("away"));
      policy = "off";
      return json({ connector: connector("notes", "off") });
    },
  });
  const status = (): string => s.el.querySelector(".cx-status")?.textContent ?? "";
  s.list("notes").pick("Off");
  await until(() => relists.length === 1);
  expect(status()).toContain("unreachable");
  away = false;
  s.list("notes").pick("Off");
  await until(() => !s.list("notes").trigger.disabled && s.list("notes").trigger.value === "off");
  relists.at(-1)?.();
  await until(() => status() === "");
});

test("the refusal of an earlier save gives way when a later action worked but the list cannot be read", async () => {
  let away = false;
  const s = await open([connector("notes", "ask"), connector("mail", "ask")], {
    list: () => (away ? Promise.reject(new TypeError("away")) : Promise.resolve(json({ connectors: [connector("notes", "ask"), connector("mail", "ask")] }))),
    remove: () => { away = true; return new Response(null, { status: 204 }); },
  });
  const status = (): string => s.el.querySelector(".cx-status")?.textContent ?? "";
  s.list("notes").pick("Auto");
  await until(() => status() === "not saved" && !s.list("notes").trigger.disabled);
  const button = (): HTMLButtonElement | null => s.el.querySelector('[data-id="mail"] .cx-delete');
  button()?.click();
  button()?.click();
  await until(() => status().includes("unreachable"));
  away = false;
  await s.panel.refresh();
  expect(status()).toBe("");
});

test("why a connector was not added survives a re-list that fails in the background", async () => {
  const relists: (() => void)[] = [];
  let away = false;
  const connecting: ConnectorView = { ...connector("notes", "ask"), status: "connecting" };
  const s = await open([connecting], {
    scheduleSettle: (relist) => { relists.push(relist); return () => undefined; },
    list: () => (away ? Promise.reject(new TypeError("away")) : Promise.resolve(json({ connectors: [connecting] }))),
  });
  const status = (): string => s.el.querySelector(".cx-status")?.textContent ?? "";
  s.el.querySelector<HTMLFormElement>(".cx-add-url")?.dispatchEvent(new window.Event("submit", { cancelable: true }) as unknown as Event);
  await until(() => status() !== "");
  const reason = status();
  away = true;
  const before = relists.length;
  relists.at(-1)?.();
  await until(() => relists.length > before);
  expect(status()).toBe(reason);
});
