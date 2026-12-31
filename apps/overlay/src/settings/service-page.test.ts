import { afterEach, expect, test } from "bun:test";
import { listOn } from "../ui/dropdown/dropdown.test-util.js";
import { revisioned, sampleView } from "./fixtures.test-util.js";
import { openModels, tick, type ModelsHarness } from "./service-page.test-util.js";
import type { SettingsView } from "./types.js";
import { voiceLive } from "./voice/voice-page.test-util.js";

const ACME = "model:acme";
const TYPED = ["typed", "in", "a", "test"].join("-");
const json = (body: unknown, status = 200): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body), { status }));

function viewWith({ hasModel = true, hasKey = false }: { hasModel?: boolean; hasKey?: boolean } = {}): SettingsView {
  const view = sampleView();
  view.keyEntry = true;
  view.settings.agent = "llm";
  view.catalog.providers.push({
    vendor: "acme", label: "Acme AI", name: "Acme", connection: "api-key", keyProvider: ACME, suggestedModels: ["one", "two"], modelNames: { one: "Acme One", two: "Acme Two" },
    account: { company: "Acme", place: "Acme Console", keysAt: "https://console.example/keys" },
  });
  view.status.keys.push({ name: "ACME", label: "Acme", provider: ACME, setCommand: "keychain-set acme", state: hasKey ? "present" : "missing" });
  view.status.keys.push({ name: "OPENAI", label: "OpenAI", provider: "openai", setCommand: "keychain-set openai", state: "missing" });
  if (!hasModel) {
    view.status.keys[0]!.state = "missing";
    view.status.running.brain = { ref: null, error: "no key" };
  }
  return view;
}

let m: ModelsHarness;
afterEach(() => m.close());

async function openService(id: string, view: SettingsView, { managesMac = false }: { managesMac?: boolean | (() => boolean) } = {}) {
  const engine = revisioned(view);
  const sent: { path: string; body: string }[] = [];
  const answers: { list: unknown; late?: ((list: unknown) => void)[]; key?: () => Promise<Response>; put?: () => Promise<Response> } = { list: { reachable: true, models: [{ id: "one", name: "Acme One", free: false }, { id: "two", name: "Acme Two", free: false }] } };
  const api = {
    baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000,
    fetchFn: (url: string, init?: RequestInit): Promise<Response> => {
      const { pathname, search } = new URL(url);
      if (init?.method !== undefined && init.method !== "GET") sent.push({ path: pathname + search, body: typeof init.body === "string" ? init.body : "" });
      if (pathname === "/settings/remote-models") {
        const { late } = answers;
        return late === undefined ? json(answers.list) : new Promise<Response>((done) => late.push((list) => done(new Response(JSON.stringify(list)))));
      }
      if (pathname === "/settings/local-models") return json({ reachable: true, models: ["qwen3:8b"] });
      if (pathname === "/settings/voice-services") return json({ services: [] });
      if (pathname === "/settings/key") {
        if (answers.key !== undefined) return answers.key();
        const { provider } = JSON.parse(String(init?.body)) as { provider: string };
        view.status.keys = view.status.keys.map((k) => (k.provider === provider ? { ...k, state: "present" as const } : k));
      }
      if (init?.method === "PUT" && answers.put !== undefined) return answers.put();
      return engine.fetchFn(url, init);
    },
  };
  m = await openModels(api, { managesMac, voice: voiceLive(api) });
  m.open(id);
  await tick();
  return { engine, sent, answers };
}

const find = <T extends HTMLElement = HTMLElement>(selector: string): T | null => m.card().querySelector<T>(selector);
const planBlock = (): HTMLElement | undefined => [...m.card().querySelectorAll<HTMLElement>("section")].find((s) => s.querySelector("h2")?.textContent === "Or use your plan");
const text = (selector: string): string | null | undefined => find(selector)?.textContent;
const field = (): HTMLInputElement => find<HTMLInputElement>('[name="setup-key"]')!;
const press = async (selector: string): Promise<void> => {
  find(selector)!.click();
  await tick();
};
const save = async (value = TYPED): Promise<void> => {
  field().value = value;
  await press('[data-action="save-key"]');
};
const rowOf = (id: string): string | null | undefined => m.card("models").querySelector(`[data-item="${id}"] .ds-press-sub`)?.textContent;

test("the first key: the page says beforehand which model will answer, and after the press it does", async () => {
  const { engine, sent } = await openService(ACME, viewWith({ hasModel: false }));
  expect(text('[data-note="changes"]')).toStartWith("Acme One will answer you. Your messages and the talks and facts Engine remembers will go to Acme and are paid with your key.");
  expect(engine.puts.length).toBe(0);
  await save();
  expect(engine.get().models).toEqual({ brain: "acme:one", fast: "acme:one", memory: null });
  expect(engine.get().myModels?.map((x) => x.name)).toEqual(["Acme One"]);
  expect([text('[data-note="connected"]'), text("[data-key] .hint"), rowOf(ACME)]).toEqual(["✓ Connected. Acme One answers you now.", "In the macOS Keychain", "Thinks"]);
  expect(sent.filter((r) => r.body.includes(TYPED))).toEqual([{ path: "/settings/key", body: JSON.stringify({ provider: ACME, value: TYPED }) }]);
  expect([m.root.innerHTML.includes(TYPED), sent.some((r) => r.path.includes(TYPED))]).toEqual([false, false]);
});

test("one more key: the page says the model stays, and it does; an edit not saved yet stays too", async () => {
  const { engine } = await openService(ACME, viewWith());
  expect(text('[data-note="changes"]')).toBe("claude-sonnet-4-6 stays the model that answers you. Connecting changes nothing else.");
  listOn(m.root, "replyLanguage").pick("Ukrainian");
  await save();
  expect(m.controller.draft()?.voice.replyLanguage).toBe("uk");
  expect([engine.puts.length, engine.get().models.brain]).toEqual([0, null]);
  expect([text('[data-note="connected"]'), rowOf(ACME)]).toEqual(["✓ Connected. claude-sonnet-4-6 stays the model that answers you.", "Connected, not used now"]);
});

test("an edit the engine refuses waits on its page, and the key added meanwhile still shows in the list", async () => {
  const { answers } = await openService(ACME, viewWith());
  answers.put = () => json({ error: "invalid", issues: ["not this one"] }, 400);
  listOn(m.root, "replyLanguage").pick("Ukrainian");
  await m.controller.flush();
  await m.controller.load();
  await save();
  expect([m.root.querySelector("[data-issues]")?.textContent?.includes("not this one"), rowOf(ACME)]).toEqual([true, "Connected, not used now"]);
});

test("a refused key stays at its field with the reason, and no place reads it as working", async () => {
  const { engine, answers } = await openService(ACME, viewWith({ hasModel: false }));
  answers.list = { reachable: false, reason: "key_refused" };
  await save();
  expect(text('[data-note="key"]')).toBe("Acme didn't accept this key. Create a new one, copy it whole and paste it here.");
  expect([field().value, find('[data-note="connected"]') === null, engine.get().models.brain]).toEqual(["", true, null]);
  expect(rowOf(ACME)).toBe("Key refused");
  expect([find("[data-one-key]") === null, text('[data-note="changes"]')?.startsWith("Acme One will answer you.")]).toEqual([true, true]);
  await m.controller.load();
  expect(text('[data-note="key"]')).toStartWith("Acme didn't accept this key.");
  answers.list = { reachable: true, models: [{ id: "one", name: "Acme One", free: false }] };
  await save();
  expect([text('[data-note="connected"]'), rowOf(ACME)]).toEqual(["✓ Connected. Acme One answers you now.", "Thinks"]);
});

test("a key the Keychain does not take is told at the field", async () => {
  const { answers } = await openService(ACME, viewWith());
  answers.key = () => json({ error: "not_stored", detail: "the Keychain did not accept the key" }, 422);
  await save();
  expect([text('[data-note="key"]'), rowOf(ACME)]).toStrictEqual(["the Keychain did not accept the key", undefined]);
});

test("Change key is a page of its own, and saving there leads back with a note; the model stays", async () => {
  const { engine } = await openService(ACME, viewWith({ hasKey: true }));
  expect([find("input[type=password]") === null, text('[data-action="change-key"]')]).toEqual([true, "Change key"]);
  await press('[data-action="change-key"]');
  expect([m.went.at(-1), document.activeElement === field(), text('[data-action="save-key"]')]).toEqual([`service-key ${ACME} Change key`, true, "Save key"]);
  await save();
  expect([m.at(), text('[data-note="connected"]'), engine.puts.length]).toEqual(["service", "✓ New key saved.", 0]);
});

test("a half-typed key survives a repaint and another answer from the engine", async () => {
  await openService(ACME, viewWith());
  const typed = field();
  typed.value = "half";
  await m.controller.load();
  m.page.refresh();
  await tick();
  expect([field() === typed, field().value]).toEqual([true, "half"]);
});

test("a key still being stored when another service is opened moves nobody and tells nothing there", async () => {
  const { answers } = await openService(ACME, viewWith());
  let answer = (): void => undefined;
  answers.key = () => new Promise((resolve) => { answer = () => { answers.key = undefined; resolve(new Response("{}", { status: 503 })); }; });
  await save();
  m.open("openai");
  await tick();
  const waiting = m.card().textContent;
  answer();
  await tick();
  expect([waiting?.includes(TYPED), m.at(), find('[data-note="connected"]') === null, find('[data-note="key"]') === null, field().value]).toEqual([false, "service", true, true, ""]);
});

test("where keys can't be typed the page has the Terminal command instead, and nothing to run for a key Engine can read", async () => {
  await openService(ACME, { ...viewWith(), keyEntry: false });
  expect([text("code"), find("input[type=password]") === null, find('[name="copy-command"]') === null]).toEqual(["keychain-set acme", true, false]);
  await press('[name="copy-command"]');
  expect(m.copied).toEqual(["keychain-set acme"]);
  m.open("anthropic");
  await tick();
  expect([find("code") === null, text("[data-key] .hint"), find('[data-action="change-key"]') === null]).toEqual([true, "In the macOS Keychain", true]);
});

test("ChatGPT: the page takes a key, and says the subscription comes soon with nothing to press", async () => {
  await openService("openai", viewWith());
  const plan = planBlock()!;
  expect([plan.textContent, plan.querySelectorAll("button").length]).toEqual(["Or use your planSign in with ChatGPTNo key neededSoon", 0]);
  expect(field().type).toBe("password");
});

test.each(["denied", "unavailable"] as const)("where keys can't be typed, a key that is %s has its Terminal command on the page too", async (state) => {
  const view: SettingsView = { ...viewWith({ hasKey: true }), keyEntry: false };
  view.status.keys.find((k) => k.provider === ACME)!.state = state;
  await openService(ACME, view);
  expect([find("[data-key] .ds-status") === null, text("code")]).toEqual([false, "keychain-set acme"]);
  await press('[name="copy-command"]');
  expect(m.copied).toEqual(["keychain-set acme"]);
});

test("ChatGPT with an API key saved: the plan can still be chosen, and the page then says what answers", async () => {
  const view = viewWith();
  view.catalog.providers = [
    ...view.catalog.providers.filter((p) => p.vendor !== "chatgpt" && p.vendor !== "openai"),
    { vendor: "openai", label: "OpenAI", connection: "api-key", keyProvider: "openai", suggestedModels: ["o-1"], modelNames: { "o-1": "Model O" } },
    { vendor: "chatgpt", label: "ChatGPT", connection: "sign-in", suggestedModels: ["p-1"], modelNames: { "p-1": "Model P" } },
  ];
  view.status.keys.find((k) => k.provider === "openai")!.state = "present";
  const { engine } = await openService("openai", view);
  expect([find("[data-key]") === null, planBlock()?.textContent]).toEqual([false, "Or use your planSign in with ChatGPTNo key neededSign in"]);
  await press('[name="sign-in"]');
  await press('[data-action="use-chatgpt"]');
  expect(engine.get().models.brain).toBe("chatgpt:p-1");
  expect([text('[data-note="connected"]'), planBlock()?.textContent]).toEqual(["✓ Connected. Model P answers you now.", "Or use your planSign in with ChatGPTNo key neededIn use"]);
});

test("the model in use has lost its key: before and after another service is connected, the page says nothing answers", async () => {
  const view = viewWith();
  view.settings.models.brain = "anthropic:claude-sonnet-4-6";
  view.status.keys[0]!.state = "missing";
  const { engine } = await openService(ACME, view);
  expect(text('[data-note="changes"]')).toBe("claude-sonnet-4-6 is set to answer you, but it has no key, so nothing answers you now. Connecting does not switch the model. You can do that next.");
  await save();
  expect(engine.get().models.brain).toBe("anthropic:claude-sonnet-4-6");
  expect(text('[data-note="connected"]')).toBe("✓ Connected. claude-sonnet-4-6 is still set to answer you, but it has no key. Nothing answers you until you switch the model.");
});

test("a first key saved while its service can't be reached is not told as working", async () => {
  const { engine, answers } = await openService(ACME, viewWith({ hasModel: false }));
  answers.list = { reachable: false, reason: "unreachable" };
  await save();
  expect(engine.get().models.brain).toBe("acme:one");
  expect(text('[data-note="connected"]')).toBe("The key is saved, but Engine could not check it with Acme just now. Acme One is set to answer you.");
});

const NO_CREDIT = { reachable: false, reason: "no_credit" };
const WORKS = { reachable: true, models: [{ id: "one", name: "Acme One", free: false }] };
const NOTHING_ANSWERS = "✓ Connected. Acme One is set to answer you, but its account has no credit left. Nothing answers you until you add credit or switch the model.";

test.each([
  ["the page's own check is late", [1, 0], NO_CREDIT, [NOTHING_ANSWERS, NOTHING_ANSWERS]],
  ["the setup's check is late", [0, 1], NO_CREDIT, [undefined, NOTHING_ANSWERS]],
  ["only the late check finds it", [1, 0], WORKS, ["✓ Connected. Acme One answers you now.", NOTHING_ANSWERS]],
] as const)("a first key without credit is never told as answering once a check says so: %s", async (_name, [first, second], early, said) => {
  const { answers } = await openService(ACME, viewWith({ hasModel: false }));
  const late: ((list: unknown) => void)[] = [];
  answers.late = late;
  await save();
  expect(late.length).toBe(2);
  late[first]!(early);
  await tick();
  expect(text('[data-note="connected"]')).toBe(said[0]);
  late[second]!(NO_CREDIT);
  await tick();
  expect([text('[data-note="connected"]'), text("[data-key] .ds-status")]).toEqual([said[1], "No credit"]);
});

test.each([["one more key", false], ["a changed key", true]])("%s saved while its service can't be reached says it was not checked", async (_name, hasKey) => {
  const { answers } = await openService(ACME, viewWith({ hasKey }));
  answers.list = { reachable: false, reason: "unreachable" };
  if (hasKey) await press('[data-action="change-key"]');
  await save();
  expect([m.at(), text('[data-note="connected"]')]).toEqual(["service", `The key is saved, but Engine could not check it with Acme just now.${hasKey ? "" : " claude-sonnet-4-6 stays the model that answers you."}`]);
  answers.list = { reachable: true, models: [{ id: "one", name: "Acme One", free: false }] };
  await press('[data-action="change-key"]');
  await save();
  expect(text('[data-note="connected"]')).toBe("✓ New key saved.");
});

test("your own server and this Mac say what the switch changes before the press", async () => {
  await openService("custom", viewWith());
  const says = "The model you choose will answer you instead of claude-sonnet-4-6. Memory follows it.";
  expect([text('[data-note="changes"]'), find('[name="custom-url"]') === null]).toEqual([says, false]);
  m.open("local");
  await tick();
  expect([text('[data-note="changes"]'), find('[data-action="use-local"]') === null]).toEqual([says, false]);
});

test.each([
  ["nothing is here", false, false, [false, true]],
  ["a model is here, and Engine uses none of them", true, false, [true, true]],
  ["Engine uses one", true, true, [true, false]],
])("this Mac when %s: what is here is listed, and one can be picked until one is in use", async (_name, managesMac, isUsed, parts) => {
  const view = viewWith();
  if (isUsed) view.settings.myModels = [{ ref: "openai-compat:qwen3:8b@ollama", name: "Local" }];
  await openService("local", view, { managesMac });
  expect([m.macModels.isConnected, find('[data-action="use-local"]') !== null]).toEqual([...parts]);
});

test("this Mac opened before its models are read lists them once they are", async () => {
  let isRead = false;
  await openService("local", viewWith(), { managesMac: () => isRead });
  expect(m.macModels.isConnected).toBe(false);
  isRead = true;
  m.page.macRead();
  await tick();
  expect([m.macModels.isConnected, find('[data-action="use-local"]') !== null]).toEqual([true, true]);
});
