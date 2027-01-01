import { afterEach, expect, test } from "bun:test";
import type { SettingsApiDeps } from "./api.js";
import { pointsIn } from "../ui/tooltip/tooltip.test-util.js";
import { sampleView } from "./fixtures.test-util.js";
import { openModels, tick, type ModelsHarness } from "./service-page.test-util.js";
import type { KeyState, SettingsView } from "./types.js";

const CONSOLE = "https://console.example/team/settings";
const RULE = "Acme asks you not to send personal data unless Zero Storage is on.";
const TYPED = `${RULE} Engine checks this once the key is saved. About this setting`;
const KEPT = [null, null, "Kept 30 days", "Acme keeps your requests for 30 days. Zero Storage is off, so leave personal data out. Turn it on in Acme Console"];
const NOT_KEPT = [null, null, "Not kept", "Zero Storage is on: Acme doesn't save what you send."];
const ASKS = `${RULE} About this setting`;
const UNKNOWN = [null, null, null, ASKS];

const KEYS_AT = "https://console.example/keys";
const CREDIT_AT = "https://console.example/billing";
const ACCOUNT = { company: "Acme", place: "Acme Console", keysAt: KEYS_AT, creditAt: CREDIT_AT };
const REFUSED = ["Key refused", "Acme didn't accept this key. Create a new one, copy it whole and paste it with Change key. Open Acme Console", null, ASKS];
const NO_CREDIT = ["No credit", "The key works, but your Acme account has no credit or reached its spending limit. Add credit in Acme Console", null, ASKS];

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

const ID = "model:acme";
let models: ModelsHarness;
afterEach(() => models.close());

const flush = tick;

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
  models = await openModels(api, { isOpen: open });
  models.open(ID);
  await flush();
  return { asks, opened, engine, retention: models.retention, controller: models.controller };
}

const at = (selector: string): HTMLElement | null => models.card().querySelector<HTMLElement>(selector);
const line = (): HTMLElement => at('[data-note="data"]')!;
const lines = (): number => models.card().querySelectorAll('[data-note="data"]').length;
const ON_SETTING = "Depends on a setting";
const openSent = (): void => at(`[name="sent ${ID}"]`)!.click();
const sent = (): string | null => {
  if (at(`[name="sent ${ID}"]`) === null) return null;
  openSent();
  const rule = at('[data-note="data"]')?.textContent ?? null;
  models.open(ID);
  return rule;
};
const shown = (): (string | null)[] => {
  const [trouble, problem, badge] = [at("[data-key] .ds-status"), at('.card-body > [data-note="data"]'), at("[data-terms] .ds-badge")].map((n) => n?.textContent ?? null);
  const told = pointsIn(at("[data-terms]"))[0]?.text;
  const rule = sent();
  if (rule !== null) expect(rule).toStartWith(told!);
  return [trouble ?? null, problem ?? null, badge === ON_SETTING ? null : (badge ?? null), rule];
};
const changeKey = (): void => at('[data-action="change-key"]')!.click();

async function saveKey(): Promise<void> {
  at('[data-action="change-key"]')?.click();
  models.card().querySelector("input")!.value = "a new one";
  at('[data-action="save-key"]')!.click();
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
  ["the key is of another kind", () => refused("key_refused", { otherKey: "Team Key" }), ["Key refused", "This is a Team Key, and Engine needs an API key. Create one under API keys and paste it with Change key. Open Acme Console", null, ASKS]],
  ["the engine refuses", () => json({ retention: "not_kept" }, 500), UNKNOWN],
  ["the engine is gone", () => new Error("offline"), UNKNOWN],
])("a saved key when %s", async (_what, reply, expected) => {
  const { asks } = await settings(viewWith("present"));
  expect(shown()).toEqual(UNKNOWN);
  expect(asks.map((a) => a.query)).toEqual(["?provider=acme"]);
  await asks[0]!.answer(reply());
  expect(shown()).toEqual(expected);
});

test("with no key nothing is asked; the page with the field for it says the rule", async () => {
  const { asks } = await settings(viewWith("missing"));
  expect(models.card("models").textContent).not.toContain("Zero Storage");
  expect([line().textContent, lines(), asks.length]).toEqual([TYPED, 1, 0]);
});

test("a key that can only be added in Terminal has the rule next to its command", async () => {
  await settings({ ...viewWith("missing"), keyEntry: false });
  expect(at("code")?.textContent).toBe("keychain-set model:acme");
  expect(line().textContent).toBe(TYPED);
});

test("a saved key being replaced: its page speaks about the one being typed, the service's page about the saved one", async () => {
  const { asks } = await settings(viewWith("present"));
  changeKey();
  await asks[0]!.answer(list({ retention: "kept" }));
  expect([models.at(), line().textContent, lines()]).toEqual(["service-key", TYPED, 1]);
  models.open(ID);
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
  expect(asks.map((x) => x.query)).toContain("?provider=acme");
  for (const about of asks) await about.answer(list({ retention: "not_kept" }));
  expect(shown()).toEqual(NOT_KEPT);
});

test("another key: what was known is dropped, the answer about the old key is ignored", async () => {
  const { asks, retention } = await settings(viewWith("present"));
  await asks[0]!.answer(list({ retention: "not_kept" }));
  retention.opened();
  await saveKey();
  await asks[3]!.answer(list());
  expect([models.at(), asks.length, shown()]).toEqual(["service", 4, UNKNOWN]);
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
  expect([models.at(), asks.length]).toEqual(["service-key", 1]);
  models.open(ID);
  expect(shown()).toEqual(KEPT);
});

test("a key that is gone takes its answer with it", async () => {
  const { asks, engine, controller } = await settings(viewWith("present"));
  await asks[0]!.answer(list({ retention: "not_kept" }));
  engine.view = viewWith("missing");
  await controller.load();
  expect([at("[data-terms] .ds-badge")?.textContent, line().textContent]).toEqual([ON_SETTING, TYPED]);
  engine.view = viewWith("present");
  await controller.load();
  expect([asks.length, shown()]).toEqual([2, UNKNOWN]);
});

test("an answer that comes while a key is typed leaves the field alone, and so do a repaint and a window that comes back", async () => {
  const { asks, controller } = await settings(viewWith("present"));
  changeKey();
  const field = at("input")! as HTMLInputElement;
  field.value = "half";
  expect(document.activeElement === field).toBe(true);
  let left = 0;
  field.addEventListener("blur", () => left++);
  await asks[0]!.answer(list({ retention: "kept" }));
  expect([at("input") === field, field.value, document.activeElement === field, left]).toEqual([true, "half", true, 0]);
  await controller.load();
  models.page.open("service-key", { id: ID, label: "Acme AI" });
  expect([at("input") === field, field.value, document.activeElement === field]).toEqual([true, "half", true]);
  models.open(ID);
  changeKey();
  expect((at("input")! as HTMLInputElement).value).toBe("");
});

test("a redraw leaves the keyboard on the link", async () => {
  const { asks, controller } = await settings(viewWith("present"));
  await asks[0]!.answer(list({ retention: "kept" }));
  openSent();
  line().querySelector("button")!.focus();
  await controller.load();
  expect(document.activeElement === line().querySelector("button")).toBe(true);
});

test("what the service keeps stands with what is sent; a problem of the key stands on the list of services too", async () => {
  const { asks, retention } = await settings(viewWith("present"));
  await asks[0]!.answer(list({ retention: "kept" }));
  expect([at("[data-terms] .ds-badge")?.textContent, at("[data-terms] .field-text > .hint")?.textContent]).toEqual(["Kept 30 days", "Leave personal data out"]);
  openSent();
  expect([at("[data-sent] .hint")?.textContent, line().textContent]).toEqual(["Nothing now. Engine does not use this service.", KEPT[3]!]);
  models.open(ID);
  const listed = (): string | null | undefined => models.card("models").querySelector(`[data-item="${ID}"] .ds-press-sub`)?.textContent;
  expect(listed()).toBe("Connected, not used now");
  retention.opened();
  await asks[1]!.answer(refused("key_refused"));
  expect(listed()).toBe("Key refused");
});

test("the link is opened by the engine, in the browser", async () => {
  const { asks, opened } = await settings(viewWith("present"));
  await asks[0]!.answer(list({ retention: "kept" }));
  openSent();
  line().querySelector("button")!.click();
  await flush();
  expect(opened).toEqual([{ url: CONSOLE }]);
});

test("an address that is not https is not offered, and names are shown as text", async () => {
  await settings(viewWith("present", "http://console.example/"));
  expect(lines()).toBe(0);
  models.close();
  const view = viewWith("present");
  view.catalog.providers.at(-1)!.dataCondition!.company = "<b>Acme</b>";
  await settings(view);
  openSent();
  expect([line().querySelectorAll("b").length, line().textContent]).toEqual([0, `<b>Acme</b>${ASKS.slice(4)}`]);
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
  await asks[3]!.answer(list({ retention: "kept" }));
  await asks[2]!.answer(list({ retention: "kept" }));
  expect(shown()).toEqual(KEPT);
});

test("a service with no data condition shows nothing until its key is refused, and a page to add credit on is not made up", async () => {
  const view = viewWith("present");
  const acme = view.catalog.providers.at(-1)!;
  delete acme.dataCondition;
  acme.account = { company: "Acme", place: "Acme Console", keysAt: KEYS_AT };
  const { asks, retention } = await settings(view);
  await asks[0]!.answer(list());
  expect([shown(), lines()]).toEqual([[null, null, null, null], 0]);
  retention.opened();
  await asks[1]!.answer(refused("no_credit"));
  expect(shown()).toEqual(["No credit", NO_CREDIT[1]!.replace("Add credit in", "Open"), null, null]);
});
