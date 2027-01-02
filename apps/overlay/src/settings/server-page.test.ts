import { afterEach, expect, test } from "bun:test";
import { answer } from "../ui/ask/ask.test-util.js";
import { revisioned, sampleView } from "./fixtures.test-util.js";
import { findsOf } from "./models-finds.js";
import { openModels, tick, type ModelsHarness } from "./service-page.test-util.js";
import { takeOut } from "./server-card.js";
import type { EngineSettings, SettingsView } from "./types.js";

const ONLINE = { baseUrl: "https://models.example/v1", profile: "generic" } as const;
const ON_MAC = { baseUrl: "http://127.0.0.1:1234/v1", profile: "generic" } as const;

let m: ModelsHarness;
afterEach(() => m.close());

function viewWith(endpoints: EngineSettings["endpoints"]): SettingsView {
  const view = sampleView();
  view.keyEntry = true;
  view.settings.endpoints = { ...view.settings.endpoints, ...endpoints };
  return view;
}

function withRouter(endpoints: EngineSettings["endpoints"]): SettingsView {
  const view = viewWith(endpoints);
  view.catalog.providers = [...view.catalog.providers, { vendor: "openai-compat", label: "Router", connection: "api-key", keyProvider: "compat:router", endpoint: { name: "router", baseUrl: "https://router.example/v1", profile: "generic" }, suggestedModels: ["maker/a"] }];
  return view;
}

let keysFor: string[] = [];

async function openServer(id: string, view: SettingsView): Promise<() => EngineSettings["endpoints"]> {
  const engine = revisioned(view);
  keysFor = [];
  const keysOf = (endpoints: EngineSettings["endpoints"]) => Object.entries(endpoints).filter(([, e]) => e.baseUrl.startsWith("https:"))
    .map(([name]) => ({ name, label: name, provider: `compat:${name}`, setCommand: "", state: "missing" as const }));
  const api = {
    baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000,
    async fetchFn(url: string, init?: RequestInit): Promise<Response> {
      const { pathname } = new URL(url);
      if (pathname === "/settings/voice-services") return new Response(JSON.stringify({ services: [] }));
      if (pathname === "/settings/key") {
        const { provider, address } = JSON.parse(String(init?.body)) as { provider: string; address?: string };
        keysFor.push(`${provider} ${address}`);
      }
      if (pathname !== "/settings") return engine.fetchFn(url, init);
      const answer = await engine.fetchFn(url, init);
      const body = await answer.json() as SettingsView;
      if (!answer.ok) return new Response(JSON.stringify(body), { status: answer.status });
      return new Response(JSON.stringify({ ...body, status: { ...body.status, keys: [...view.status.keys, ...keysOf(body.settings.endpoints)] } }), { status: answer.status, headers: answer.headers });
    },
  };
  m = await openModels(api);
  m.open(id);
  await tick();
  return () => m.controller.draft()!.endpoints;
}

const find = <T extends HTMLElement = HTMLInputElement>(name: string): T | null => m.card().querySelector<T>(`[name="${name}"]`);
const note = (name: string): string | null | undefined => m.card().querySelector(`[data-note="${name}"]`)?.textContent;
const rows = (page: "models" | "connect" = "models"): (string | undefined)[] => [...m.card(page).querySelectorAll<HTMLElement>("[data-item]")].map((d) => d.dataset["item"]);
async function write(name: string, value: string, type: "input" | "change"): Promise<void> {
  const input = find(name)!;
  input.value = value;
  input.dispatchEvent(new window.Event(type));
  await m.controller.flush();
  await tick();
}

test("the page of a server on this Mac has its settings and no key form; the page of one online also takes its key", async () => {
  await openServer("compat:workshop", viewWith({ workshop: ON_MAC, studio: ONLINE }));
  expect([find("endpoint-url-workshop")?.value, find("setup-key")]).toEqual([ON_MAC.baseUrl, null]);
  m.open("compat:studio");
  await tick();
  expect([find("endpoint-url-studio")?.value, find("setup-key")?.type]).toEqual([ONLINE.baseUrl, "password"]);
});

test("a model of an own server is added by its name, and the page Thinks opens with it in the list", async () => {
  const view = viewWith({ studio: ONLINE });
  view.status.keys.push({ name: "STUDIO", label: "studio", provider: "compat:studio", setCommand: "", state: "present" });
  await openServer("compat:studio", view);
  const add = async (): Promise<void> => { find<HTMLButtonElement>("add-server-model")!.click(); await tick(); };
  await add();
  expect([note("model-not-added"), m.at()]).toEqual(["Type the name of the model first.", "service"]);
  const input = find("server-model")!;
  input.value = " maker/big ";
  input.dispatchEvent(new window.Event("input"));
  await add();
  expect([m.controller.draft()!.myModels?.at(-1), m.at()]).toEqual([{ ref: "openai-compat:maker/big@studio", name: "maker/big" }, "thinks"]);
});

test("a server on this Mac that lists its models itself, and one online without a key, take no name by hand", async () => {
  for (const [id, view] of [["compat:ollama", viewWith({})], ["compat:studio", viewWith({ studio: ONLINE })]] as const) {
    await openServer(id, view);
    expect([id, m.page.current(), find("server-model")]).toEqual([id, id, null]);
  }
});

test("Remove also lets go of an older model for quick jobs on that server, which no page shows; one elsewhere stays", () => {
  const { settings } = viewWith({ studio: ONLINE, workshop: ON_MAC });
  settings.models.fast = "openai-compat:small@studio";
  const other = structuredClone(settings);
  takeOut(other, "workshop");
  takeOut(settings, "studio");
  expect([settings.models.fast, other.models.fast]).toEqual([null, "openai-compat:small@studio"]);
});

test("a renamed server stays on the screen under its new name, and under the old one after Undo", async () => {
  const servers = await openServer("compat:workshop", viewWith({ workshop: ON_MAC }));
  await write("endpoint-name-workshop", "shed", "change");
  expect([Object.keys(servers()), find("endpoint-url-shed")?.value, m.page.current(), m.went.at(-1)]).toEqual([["ollama", "shed"], ON_MAC.baseUrl, "compat:shed", "service compat:shed"]);
  m.controller.undo();
  await m.controller.flush();
  await tick();
  expect([Object.keys(servers()), find("endpoint-url-workshop")?.value, m.page.current()]).toEqual([["ollama", "workshop"], ON_MAC.baseUrl, "compat:workshop"]);
});

test("a new name is tidied like the name of an added server, and its fields stay the same ones, so the keyboard keeps its place", async () => {
  const servers = await openServer("compat:workshop", viewWith({ workshop: ON_MAC }));
  const [name, remove] = [find("endpoint-name-workshop"), find("endpoint-remove-workshop")];
  await write("endpoint-name-workshop", "My Shed", "change");
  expect([Object.keys(servers()), find("endpoint-name-my-shed") === name, name?.value, find("endpoint-remove-my-shed") === remove]).toEqual([["ollama", "my-shed"], true, "my-shed", true]);
});

test("a server online says what a new name and Remove do to its key, and after a rename takes the key for the new name", async () => {
  const servers = await openServer("compat:studio", viewWith({ studio: ONLINE, workshop: ON_MAC }));
  expect(note("key-stays")).toBe("A new name or address asks for the key again and leaves the old key in the Keychain. Remove deletes the key of the name and address shown here.");
  await write("endpoint-name-studio", "shed", "change");
  find("setup-key")!.value = "typed";
  find("setup-key")!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter" }) as unknown as Event);
  await tick();
  expect([servers()["shed"], keysFor]).toEqual([ONLINE, [`compat:shed ${ONLINE.baseUrl}`]]);
  m.open("compat:workshop");
  await tick();
  expect(note("key-stays")).toBeUndefined();
});

test("a name that a service uses is refused with the reason, when adding and when renaming", async () => {
  const view = withRouter({ workshop: ON_MAC });
  const servers = await openServer("compat:workshop", view);
  const why = "Router uses the name router. Write another name.";
  await write("endpoint-name-workshop", "Router", "change");
  expect([note("name"), find("endpoint-name-workshop")?.value]).toEqual([why, "workshop"]);
  m.open("new-server");
  await tick();
  find("server-name")!.value = "Router";
  find("server-address")!.value = ONLINE.baseUrl;
  m.card().querySelector("form")!.dispatchEvent(new window.Event("submit", { cancelable: true }) as unknown as Event);
  await tick();
  expect([note("server"), Object.keys(servers())]).toEqual([why, ["ollama", "workshop"]]);
});

test("a server that already has the name of a service says why it can't have a key, until it is renamed", async () => {
  await openServer("server router", withRouter({ router: ONLINE }));
  expect([note("clash"), note("key-stays"), find("setup-key")]).toStrictEqual(["Router uses the name router. Rename this server to add its key.", undefined, null]);
  await write("endpoint-name-router", "mine", "change");
  expect([note("clash"), m.page.current(), find("setup-key")?.type]).toStrictEqual([undefined, "compat:mine", "password"]);
});

test("an address that is being written keeps its field while the page is drawn again, and Undo brings the old one back into it", async () => {
  await openServer("compat:workshop", viewWith({ workshop: ON_MAC }));
  const field = find("endpoint-url-workshop")!;
  field.value = "http://127.0.0.1:99/v1";
  field.dispatchEvent(new window.Event("input"));
  m.page.refresh();
  expect([find("endpoint-url-workshop") === field, field.value]).toEqual([true, "http://127.0.0.1:99/v1"]);
  await m.controller.flush();
  m.controller.undo();
  await tick();
  expect(find("endpoint-url-workshop")?.value).toBe(ON_MAC.baseUrl);
});

test("Remove asks, then takes the server out and goes back to Models, where it is no longer listed", async () => {
  const servers = await openServer("compat:workshop", viewWith({ workshop: ON_MAC }));
  expect(rows()).toContain("compat:workshop");
  find<HTMLButtonElement>("endpoint-remove-workshop")!.click();
  await tick();
  answer("Remove");
  await tick();
  expect([m.at(), Object.keys(servers()), rows().includes("compat:workshop")]).toEqual(["models", ["ollama"], false]);
});

test("a server is added on its own page: a wrong address or a taken name is said there and saves nothing, then its page opens and asks for the key", async () => {
  const servers = await openServer("new-server", viewWith({ workshop: ON_MAC }));
  const add = async (name: string, address: string): Promise<string | null | undefined> => {
    find("server-name")!.value = name;
    find("server-address")!.value = address;
    m.page.refresh();
    m.card().querySelector("form")!.dispatchEvent(new window.Event("submit", { cancelable: true }) as unknown as Event);
    await tick();
    return m.card().querySelector('[data-note="server"]')?.textContent;
  };
  expect(await add("", ONLINE.baseUrl)).toBe("Write a name with English letters or digits.");
  expect(await add("My Studio", "models.example")).toStartWith("Write the whole address");
  expect(await add("My Studio", "http://models.example/v1")).toContain("needs an address with https://");
  expect(await add("Workshop", ONLINE.baseUrl)).toBe("You already have a server named workshop. Write another name.");
  expect([Object.keys(servers()), find("server-name")?.value]).toEqual([["ollama", "workshop"], "Workshop"]);
  await add("My Studio", ONLINE.baseUrl);
  expect([m.went.at(-1), servers()["my-studio"], find("setup-key") !== null, rows().includes("compat:my-studio")]).toEqual(["service compat:my-studio", ONLINE, true, true]);
});

test("the address of Ollama is reached from On this Mac; it is not a row in Services", async () => {
  await openServer("local", viewWith({}));
  expect(rows()).not.toContain("compat:ollama");
  find<HTMLButtonElement>("open compat:ollama")!.click();
  await tick();
  expect([m.went.at(-1), find("endpoint-url-ollama")?.value]).toEqual(["service compat:ollama", "http://127.0.0.1:11434/v1"]);
});

test("search finds each server by its name and opens its page", async () => {
  const view = viewWith({ workshop: ON_MAC });
  await openServer("compat:workshop", view);
  const went: string[] = [];
  const finds = findsOf({ known: { view, services: [], models: null }, thinking: undefined, browse: undefined, go: (page, item) => went.push(`${page} ${item?.id}`) });
  for (const name of ["workshop", "Ollama"]) finds.find((f) => f.name === name)?.open?.();
  expect(went).toEqual(["service compat:workshop", "service compat:ollama"]);
});
