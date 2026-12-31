import { afterEach, expect, test } from "bun:test";
import type { SettingsApiDeps } from "./api.js";
import { createSettingsController } from "./controller.js";
import { watchRetention } from "./data-retention.js";
import { sampleView } from "./fixtures.test-util.js";
import type { KeyState, SettingsView } from "./types.js";

const CONSOLE = "https://console.example/team/settings";
const RULE = "Acme asks you not to send personal data unless Zero Storage is on.";
const TYPED = `${RULE} Engine checks this once the key is saved. About this setting`;
const KEPT = ["Kept 30 days", "Acme keeps your requests for 30 days. Zero Storage is off, so leave personal data out. Turn it on in Acme Console"];
const NOT_KEPT = ["Not kept", "Zero Storage is on: Acme doesn't save what you send."];
const UNKNOWN = [null, `${RULE} About this setting`];

const KEYS_AT = "https://console.example/keys";
const CREDIT_AT = "https://console.example/billing";
const ACCOUNT = { company: "Acme", place: "Acme Console", keysAt: KEYS_AT, creditAt: CREDIT_AT };
const REFUSED = ["Key refused", "Acme didn't accept this key. Create a new one, copy it whole and paste it with Change key. Open Acme Console"];
const NO_CREDIT = ["No credit", "The key works, but your Acme account has no credit or reached its spending limit. Add credit in Acme Console"];

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const list = (more: object = {}): Response => json({ reachable: true, models: [], ...more });

const refused = (reason: string, more: object = {}): Response => json({ reachable: false, reason, ...more });

function viewWith(state: KeyState, changeAt = CONSOLE): SettingsView {
  const view = sampleView();
  view.keyEntry = true;
  view.catalog.providers.push({ vendor: "acme", label: "Acme AI", name: "Acme AI", connection: "api-key", keyProvider: "model:acme", suggestedModels: ["a-1"], dataCondition: { company: "Acme", setting: "Zero Storage", keptDays: 30, changeIn: "Acme Console", changeAt }, account: ACCOUNT });
  view.status.keys.push({ name: "MODEL_ACME_API_KEY", label: "Acme AI", provider: "model:acme", setCommand: "keychain-set model:acme", state });
  return view;
}

let root: HTMLElement;
afterEach(() => root.remove());

const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve(); };

async function settings(view: SettingsView, { open = true } = {}) {
  const asks: { query: string; answer(reply: Response | Error): Promise<void> }[] = [];
  const opened: unknown[] = [];
  const engine = { view, refuseKey: false };
  const fetchFn: SettingsApiDeps["fetchFn"] = (url, init) => {
    const { pathname, search } = new URL(url);
    if (pathname === "/connectors/open-link") {
      opened.push(JSON.parse(String(init?.body)));
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (pathname === "/settings/remote-models") {
      return new Promise((resolve, reject) => {
        asks.push({ query: search, answer: (reply) => { if (reply instanceof Error) reject(reply); else resolve(reply); return flush(); } });
      });
    }
    if (pathname === "/settings/key") {
      if (engine.refuseKey) return Promise.resolve(json({ detail: "no" }, 422));
      engine.view = { ...engine.view, status: { ...engine.view.status, keys: engine.view.status.keys.map((k) => (k.provider === (JSON.parse(String(init?.body)) as { provider: string }).provider ? { ...k, state: "present" } : k)) } };
    }
    return Promise.resolve(json(engine.view));
  };
  const api: SettingsApiDeps = { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 };
  root = document.createElement("main");
  document.body.append(root);
  const retention = watchRetention(api);
  const controller = createSettingsController({ api, root, retention });
  if (open) retention.opened();
  await controller.load();
  return { asks, opened, engine, retention, controller };
}

const row = (service = "Acme AI"): HTMLElement => root.querySelector<HTMLElement>(`[data-service="${service}"]`)!;
const line = (): HTMLElement => root.querySelector<HTMLElement>('[data-note="data"]')!;
const lines = (): number => root.querySelectorAll('[data-note="data"]:not([hidden])').length;
const shown = (): (string | null)[] => {
  const mark = row().querySelector<HTMLElement>(".ds-badge");
  return [mark === null || mark.hidden ? null : mark.textContent, row().querySelector('[data-note="data"]')?.textContent ?? null];
};
const press = (action: string): void => row().querySelector<HTMLElement>(`[data-action="${action}"]`)!.click();

async function saveKey(): Promise<void> {
  press("change-key");
  row().querySelector("input")!.value = "a new one";
  press("store-key");
  await flush();
}

test.each([
  ["it keeps requests", () => list({ retention: "kept" }), KEPT],
  ["it keeps none", () => list({ retention: "not_kept" }), NOT_KEPT],
  ["the list says nothing", () => list(), UNKNOWN],
  ["the list says something else", () => list({ retention: "no" }), UNKNOWN],
  ["the list can't be reached", () => json({ reachable: false, reason: "unreachable", retention: "not_kept" }), UNKNOWN],
  ["the key is refused", () => refused("key_refused"), REFUSED],
  ["there is no credit", () => refused("no_credit"), NO_CREDIT],
  ["the key is of another kind", () => refused("key_refused", { otherKey: "Team Key" }), ["Key refused", "This is a Team Key, and Engine needs an API key. Create one under API keys and paste it with Change key. Open Acme Console"]],
  ["the engine refuses", () => json({ retention: "not_kept" }, 500), UNKNOWN],
  ["the engine is gone", () => new Error("offline"), UNKNOWN],
])("a saved key when %s", async (_what, reply, expected) => {
  const { asks } = await settings(viewWith("present"));
  expect(shown()).toEqual(UNKNOWN);
  expect(asks.map((a) => a.query)).toEqual(["?provider=acme"]);
  await asks[0]!.answer(reply());
  expect(shown()).toEqual(expected);
  expect(lines()).toBe(1);
});

test("with no key nothing is asked or said, until the field for it is open", async () => {
  const { asks } = await settings(viewWith("missing"));
  expect(lines()).toBe(0);
  press("change-key");
  expect(shown()).toEqual([null, TYPED]);
  row("Google").querySelector<HTMLElement>('[data-action="change-key"]')!.click();
  expect([lines(), asks.length]).toEqual([0, 0]);
});

test("a key that can only be added in Terminal has the rule next to its command", async () => {
  await settings({ ...viewWith("missing"), keyEntry: false });
  expect(row().querySelector("code")?.textContent).toBe("keychain-set model:acme");
  expect(shown()).toEqual([null, TYPED]);
});

test("a saved key being replaced: the badge still tells about the saved one, the line about the one being typed", async () => {
  const { asks } = await settings(viewWith("present"));
  press("change-key");
  await asks[0]!.answer(list({ retention: "kept" }));
  expect(shown()).toEqual([KEPT[0]!, TYPED]);
  press("change-key");
  expect(shown()).toEqual(KEPT);
});

test("asked once each time the page is opened, not on a redraw; the last answer stays up meanwhile", async () => {
  const { asks, retention, controller } = await settings(viewWith("present"), { open: false });
  await controller.load();
  expect(asks).toHaveLength(0);
  retention.opened();
  retention.opened();
  await controller.load();
  expect(asks).toHaveLength(1);
  await asks[0]!.answer(list({ retention: "kept" }));
  await controller.load();
  expect([asks.length, shown()]).toEqual([1, KEPT]);
  retention.opened();
  expect([asks.length, shown()]).toEqual([2, KEPT]);
  await asks[1]!.answer(list({ retention: "not_kept" }));
  expect(shown()).toEqual(NOT_KEPT);
  retention.opened();
  await asks[2]!.answer(json({ reachable: false, reason: "unreachable" }));
  expect(shown()).toEqual(UNKNOWN);
});

test("the first key saved is asked about", async () => {
  const { asks } = await settings(viewWith("missing"));
  await saveKey();
  expect([asks.length, shown()]).toEqual([1, UNKNOWN]);
  await asks[0]!.answer(list({ retention: "not_kept" }));
  expect(shown()).toEqual(NOT_KEPT);
});

test("another key: what was known is dropped, the answer about the old key is ignored", async () => {
  const { asks, retention } = await settings(viewWith("present"));
  await asks[0]!.answer(list({ retention: "not_kept" }));
  retention.opened();
  await saveKey();
  expect([asks.length, shown()]).toEqual([3, UNKNOWN]);
  await asks[1]!.answer(list({ retention: "not_kept" }));
  expect(shown()).toEqual(UNKNOWN);
  await asks[2]!.answer(list({ retention: "kept" }));
  expect(shown()).toEqual(KEPT);
});

test("a key that was not saved changes nothing", async () => {
  const { asks, engine } = await settings(viewWith("present"));
  await asks[0]!.answer(list({ retention: "kept" }));
  engine.refuseKey = true;
  await saveKey();
  expect([asks.length, shown()]).toEqual([1, KEPT]);
});

test("a key that is gone takes its answer with it", async () => {
  const { asks, engine, controller } = await settings(viewWith("present"));
  await asks[0]!.answer(list({ retention: "not_kept" }));
  engine.view = viewWith("missing");
  await controller.load();
  expect(shown()).toEqual([null, null]);
  engine.view = viewWith("present");
  await controller.load();
  expect([asks.length, shown()]).toEqual([2, UNKNOWN]);
});

test("an answer that comes while a key is typed leaves the field alone", async () => {
  const { asks } = await settings(viewWith("present"));
  row("Google").querySelector<HTMLElement>('[data-action="change-key"]')!.click();
  const field = row("Google").querySelector("input")!;
  field.value = "half";
  let left = 0;
  field.addEventListener("blur", () => left++);
  await asks[0]!.answer(list({ retention: "kept" }));
  expect(shown()).toEqual(KEPT);
  expect([row("Google").querySelector("input") === field, field.value, document.activeElement === field, left]).toEqual([true, "half", true, 0]);
});

test("a redraw leaves the keyboard on the link", async () => {
  const { asks, controller } = await settings(viewWith("present"));
  await asks[0]!.answer(list({ retention: "kept" }));
  line().querySelector("button")!.focus();
  await controller.load();
  expect(document.activeElement).toBe(line().querySelector("button"));
});

test("the badge is a word of its own beside the name", async () => {
  const { asks } = await settings(viewWith("present"));
  await asks[0]!.answer(list({ retention: "kept" }));
  expect(row().querySelector(".field-label")!.textContent).toBe("Acme AI Kept 30 days");
});

test("the link is opened by the engine, in the browser", async () => {
  const { asks, opened } = await settings(viewWith("present"));
  await asks[0]!.answer(list({ retention: "kept" }));
  line().querySelector("button")!.click();
  await flush();
  expect(opened).toEqual([{ url: CONSOLE }]);
});

test("an address that is not https is not offered, and names are shown as text", async () => {
  await settings(viewWith("present", "http://console.example/"));
  expect(lines()).toBe(0);
  root.remove();
  const view = viewWith("present");
  view.catalog.providers.at(-1)!.dataCondition!.company = "<b>Acme</b>";
  await settings(view);
  expect([line().querySelectorAll("b").length, line().textContent]).toEqual([0, `<b>Acme</b>${UNKNOWN[1]!.slice(4)}`]);
});

test.each([
  ["key_refused", KEYS_AT],
  ["no_credit", CREDIT_AT],
])("%s: the link leads to where it is put right", async (reason, url) => {
  const { asks, opened } = await settings(viewWith("present"));
  await asks[0]!.answer(refused(reason));
  line().querySelector("button")!.click();
  await flush();
  expect(opened).toEqual([{ url }]);
});

test("a refused key stays marked until a good one is saved", async () => {
  const { asks, retention } = await settings(viewWith("present"));
  await asks[0]!.answer(refused("key_refused"));
  retention.opened();
  expect(shown()).toEqual(REFUSED);
  await asks[1]!.answer(refused("key_refused"));
  expect(shown()).toEqual(REFUSED);
  await saveKey();
  await asks[2]!.answer(list({ retention: "kept" }));
  expect(shown()).toEqual(KEPT);
});

test("a service with no data condition shows nothing until its key is refused, and a page to add credit on is not made up", async () => {
  const view = viewWith("present");
  const acme = view.catalog.providers.at(-1)!;
  delete acme.dataCondition;
  acme.account = { company: "Acme", place: "Acme Console", keysAt: KEYS_AT };
  const { asks, retention } = await settings(view);
  const visible = (): boolean => !line().hidden;
  await asks[0]!.answer(list());
  expect([shown()[0], visible()]).toEqual([null, false]);
  retention.opened();
  await asks[1]!.answer(refused("no_credit"));
  expect([shown(), visible()]).toEqual([["No credit", NO_CREDIT[1]!.replace("Add credit in", "Open")], true]);
});
