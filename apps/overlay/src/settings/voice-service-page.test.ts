import { afterEach, expect, test } from "bun:test";
import type { VoiceServiceView } from "@agentic/contracts";
import { LARK, modelsView, viewWith } from "./one-key.test-util.js";
import { revisioned } from "./fixtures.test-util.js";
import { openModels, tick, type ModelsHarness } from "./service-page.test-util.js";
import type { EngineSettings } from "./types.js";

const TYPED = ["typed", "in", "a", "test"].join("-");
const PAGE = "speech:lark";
const OWN: VoiceServiceView = { id: "own", label: "Custom provider", hears: true, speaks: true, listsVoices: false, custom: true, key: "missing", connected: false };
const json = (body: unknown, status = 200): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body), { status }));

let m: ModelsHarness;
afterEach(() => m.close());

interface Options {
  services?: VoiceServiceView[];
  voice?: Partial<EngineSettings["voice"]>;
  key?: () => Promise<Response>;
  refuses?: (voice: EngineSettings["voice"]) => boolean;
  page?: string;
}

async function open({ services = [{ ...LARK, key: "missing" }], voice = {}, key, refuses, page = PAGE }: Options = {}) {
  const engine = revisioned(viewWith(voice));
  const posts: { path: string; body: unknown }[] = [];
  const api = {
    baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000,
    fetchFn: (url: string, init?: RequestInit): Promise<Response> => {
      const { pathname } = new URL(url);
      if (init?.method === "POST") posts.push({ path: pathname, body: JSON.parse(String(init.body)) as unknown });
      if (pathname === "/settings/voice-services") return json({ services });
      if (pathname.startsWith("/settings/voice-models")) return json(modelsView());
      if (pathname === "/settings/key") {
        if (key !== undefined) return key();
        const { provider } = JSON.parse(String(init?.body)) as { provider: string };
        for (const s of services) if (`speech:${s.id}` === provider) s.key = "present";
      }
      if (init?.method === "PUT" && refuses?.((JSON.parse(String(init.body)) as EngineSettings).voice) === true) return json({ error: "invalid", issues: [{ path: "voice.cloud", message: "refused" }] }, 400);
      return engine.fetchFn(url, init);
    },
  };
  m = await openModels(api);
  m.open(page);
  await tick();
  return { engine, posts, cloud: () => engine.get().voice.cloud };
}

const find = <T extends HTMLElement = HTMLElement>(selector: string): T | null => m.card().querySelector<T>(selector);
const field = (name: string): HTMLInputElement => find<HTMLInputElement>(`[name="${name}"]`)!;
const type = (name: string, value: string): void => { field(name).value = value; };
const press = async (name: string): Promise<void> => { (name === "toast-undo" ? m.root : m.card()).querySelector<HTMLElement>(`[name="${name}"]`)!.click(); await tick(); };
const save = async (): Promise<void> => {
  find("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await tick();
};
const said = (): string | null | undefined => find('[data-note="connect"]')?.textContent;

test("a first key: the page says what would leave the Mac, sends the key to the Keychain only, and then shows its jobs, switched off", async () => {
  const p = await open();
  expect(document.activeElement).toBe(field("service-key"));
  expect([field("service-key").type, find('[data-note="leaves-mac"]')?.textContent]).toEqual(["password", "Nothing leaves this Mac yet. When you switch on a job of Larkspur, your voice or the text of answers goes to Larkspur."]);
  expect(find("form")?.textContent).toContain("Engine keeps the key in the macOS Keychain.");
  expect(find(`[data-terms="${PAGE}"] .ds-badge`)?.textContent).toBe("Read its data terms");
  await save();
  expect(said()).toBe("Paste the key first.");
  type("service-key", TYPED);
  await save();
  expect(p.posts).toEqual([{ path: "/settings/key", body: { provider: PAGE, value: TYPED } }]);
  expect(p.cloud()).toEqual({ services: ["lark"] });
  expect(find("form")).toBeNull();
  expect(document.activeElement?.textContent).toBe("✓ Connected. Now choose what it does for you.");
  expect([...m.card().querySelectorAll("[data-set] .ds-press-title")].map((n) => n.textContent)).toEqual(["Hear and speak", "Nothing for now"]);
  await press("set none");
  expect(p.cloud()).toEqual({ services: ["lark"] });
  expect([...m.card().querySelectorAll<HTMLInputElement>('[role="switch"]')].map((n) => [n.name, n.checked])).toEqual([["one-key listens", false], ["one-key speaks", false]]);
  expect(m.card().textContent).not.toContain(TYPED);
});

test("right after a key a service only for voice gets both its jobs with one press, and one Undo takes them back", async () => {
  const p = await open();
  type("service-key", TYPED);
  await save();
  await press("set voice");
  expect(p.engine.get().voice).toMatchObject({ mode: "cloud", cloud: { services: ["lark"], hear: { service: "lark" }, speak: { service: "lark", voice: "l1" } } });
  expect([find("[data-set]") === null, m.root.querySelector('[data-toast] .st-toast-text')?.textContent ?? ""]).toEqual([true, "Larkspur listens and speaks now."]);
  await press("toast-undo");
  expect(p.cloud()).toEqual({ services: ["lark"] });
});

test("a job switched on works at once; What is sent names it", async () => {
  const p = await open({ services: [{ ...LARK }], voice: { cloud: { services: ["lark"] } } });
  await press("one-key listens");
  expect(p.engine.get().voice).toMatchObject({ mode: "cloud", cloud: { services: ["lark"], hear: { service: "lark" } } });
  await press(`sent ${PAGE}`);
  expect([m.went.at(-1), m.card().textContent]).toEqual([`service-data ${PAGE} What Larkspur gets`, expect.stringContaining("Your voice.")]);
  expect(m.card().textContent).toContain("Larkspur keeps nothing.");
});

test("a service that speaks but names no first voice leads to Speaks instead of saying it can't", async () => {
  const rest = { ...LARK };
  delete rest.starter;
  await open({ services: [rest], voice: { cloud: { services: ["lark"] } } });
  await press("one-key speaks");
  expect(m.went.at(-1)).toBe("speaks");
});

test("a half-typed key stays when the page is drawn again, and is gone when another page was opened", async () => {
  await open();
  const input = field("service-key");
  input.value = TYPED;
  await m.controller.load();
  m.page.refresh();
  await tick();
  expect([field("service-key") === input, field("service-key").value]).toEqual([true, TYPED]);
  m.open("anthropic");
  m.open(PAGE);
  await tick();
  expect(field("service-key").value).toBe("");
});

test("a half-typed key is still there after What is sent and Back, and is gone once it was saved", async () => {
  const p = await open({ services: [{ ...OWN, hears: true, speaks: false }], page: "speech:own" });
  type("service-address", "https://voice.invalid/v1");
  type("service-hear-model", "ear-1");
  type("service-key", TYPED);
  await press("sent speech:own");
  expect([m.at(), m.card().textContent?.includes(TYPED)]).toEqual(["service-data", false]);
  m.open("speech:own");
  await tick();
  expect([field("service-address").value, field("service-key").value]).toEqual(["https://voice.invalid/v1", TYPED]);
  expect(JSON.stringify([p.posts, p.engine.get()])).not.toContain(TYPED);
  await save();
  await press("change own");
  expect(field("service-key").value).toBe("");
});

test("a key the Keychain did not take is said at the field and nothing is connected", async () => {
  const p = await open({ key: () => json({ detail: "the Keychain is locked" }, 422) });
  type("service-key", TYPED);
  await save();
  expect([said(), p.cloud()]).toStrictEqual(["Not saved: the Keychain is locked", undefined]);
});

test("when the address of your own voice server was saved and its key was not, the words say both", async () => {
  const p = await open({ services: [{ ...OWN }], page: "speech:own", voice: { cloud: { services: ["own"], custom: { baseUrl: "https://old.invalid/v1", hearModel: "ear-1" } } }, key: () => json({ detail: "the Keychain is locked" }, 422) });
  await press("change own");
  type("service-address", "https://new.invalid/v1");
  type("service-key", TYPED);
  await save();
  expect([said(), p.cloud()?.custom?.baseUrl]).toEqual(["The address is saved, but the key is not: the Keychain is locked", "https://new.invalid/v1"]);
});

test("a key already in the Keychain needs no typing; Stop using leaves it there and stops every use", async () => {
  const other = { ...LARK, id: "other", label: "Eastwind", keyProvider: "speech:other" };
  const p = await open({ services: [{ ...LARK }, other], voice: { mode: "cloud", cloud: { services: ["other"], hear: { service: "other" } } } });
  expect(find("form")).toBeNull();
  const look = (): boolean[] => ["ds-btn-connect", "ds-btn-danger"].map((c) => find('[name="service lark"]')!.classList.contains(c));
  expect(look()).toEqual([true, false]);
  await press("service lark");
  expect([look(), find('[name="service lark"]')?.textContent]).toEqual([[false, false], "Stop using"]);
  expect(p.cloud()).toEqual({ services: ["other", "lark"], hear: { service: "other" } });
  await press("one-key speaks");
  expect(p.cloud()?.speak?.service).toBe("lark");
  expect(find('[name="service lark"]')?.closest(".field")?.textContent).toContain("The key stays in your Keychain");
  await press("service lark");
  expect([p.cloud(), p.posts]).toEqual([{ services: ["other"], hear: { service: "other" } }, []]);
  expect(find('[name="service lark"]')?.textContent).toBe("Connect");
});

test("Change key is a page of its own; a new key is saved without disconnecting, and the page says so", async () => {
  const cloud = { services: ["lark"], hear: { service: "lark" } };
  const p = await open({ services: [{ ...LARK }], voice: { mode: "cloud", cloud } });
  await press("change lark");
  expect([m.at(), document.activeElement === field("service-key"), find('[data-note="leaves-mac"]')]).toEqual(["service-key", true, null]);
  type("service-key", TYPED);
  await save();
  expect(p.posts).toEqual([{ path: "/settings/key", body: { provider: PAGE, value: TYPED } }]);
  expect([m.at(), p.cloud(), document.activeElement?.textContent]).toEqual(["service", cloud, "✓ New key saved."]);
});

test("a key page is a link only when it starts with https", async () => {
  await open({ services: [{ ...LARK, key: "missing", keyPage: "https://lark.invalid/keys" }] });
  expect(m.card().textContent).toContain("Get a key");
  m.close();
  await open({ services: [{ ...LARK, key: "missing", keyPage: "http://lark.invalid/keys" }] });
  expect(m.card().textContent).not.toContain("Get a key");
});

test("your own voice server needs an https address and a model, and is saved with both", async () => {
  const p = await open({ services: [{ ...OWN, note: "Any server with the common speech address." }], page: "speech:own" });
  expect(find('[data-note="about"]')?.textContent).toBe("Listens and speaks. Any server with the common speech address.");
  type("service-address", "http://voice.invalid/v1");
  type("service-key", TYPED);
  await save();
  expect(said()).toBe("The address must start with https://.");
  type("service-address", "https://voice.invalid/v1");
  await save();
  expect(said()).toBe("Write a model that hears you or a model that speaks.");
  type("service-hear-model", "ear-1");
  await save();
  expect(p.cloud()).toEqual({ services: ["own"], custom: { baseUrl: "https://voice.invalid/v1", hearModel: "ear-1" } });
  expect(p.posts).toEqual([{ path: "/settings/key", body: { provider: "speech:own", value: TYPED } }]);
  expect(find('[name="change own"]')?.textContent).toBe("Change server");
});

test("a server on this Mac gets no key, and localhost is asked for as the address the engine takes", async () => {
  const p = await open({ services: [{ ...OWN }], page: "speech:own" });
  type("service-address", "http://localhost:9000/v1");
  type("service-hear-model", "ear-1");
  await save();
  expect(said()).toBe("For a server on this Mac write 127.0.0.1 instead of localhost.");
  type("service-address", "http://127.0.0.1:9000/v1");
  type("service-key", TYPED);
  await save();
  expect(said()).toBe("A server on this Mac gets no key. Leave the key empty.");
  type("service-key", "");
  await save();
  expect([p.posts, p.cloud()?.services]).toEqual([[], ["own"]]);
  expect(find('[name="service own"]')?.closest(".field")?.textContent).toContain("Its address stays saved");
});

test("an address the engine refuses is not kept, and the key is not sent to the old address", async () => {
  const cloud = { services: [], custom: { baseUrl: "https://old.invalid/v1", hearModel: "ear-1" } };
  const p = await open({ services: [{ ...OWN }], page: "speech:own", voice: { cloud }, refuses: (voice) => voice.cloud?.custom?.baseUrl.includes("?") === true });
  expect(field("service-address").value).toBe("https://old.invalid/v1");
  type("service-address", "https://new.invalid/v1?x=1");
  type("service-key", TYPED);
  await save();
  expect([said(), p.posts, m.controller.draft()?.voice.cloud, m.controller.unsaved()]).toEqual(["Not saved: Engine did not take this address.", [], cloud, false]);
});

test("a service this Engine no longer has can still be disconnected on its page", async () => {
  const p = await open({ page: "speech:gone", voice: { cloud: { services: ["gone"] } } });
  expect(m.card().textContent).toContain("Not available in this version of Engine.");
  await press("service gone");
  expect(p.cloud()).toEqual({ services: [] });
});
