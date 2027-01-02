import { afterEach, expect, test } from "bun:test";
import type { SettingsApiDeps } from "./api.js";
import { mountEngineModelsPanel, type EngineModelsPanel } from "./engine-models-panel.js";
import type { EngineModelEntry, EngineModelState, EngineModelsView } from "./types.js";

const model = (id: string, recommended: boolean): EngineModelEntry => ({
  id,
  name: `Model ${id}`,
  file: `${id}.gguf`,
  url: `https://example.test/${id}.gguf`,
  bytes: 4_000_000_000,
  sha256: "0".repeat(64),
  licence: "Apache-2.0",
  licenceUrl: "https://example.test/licence",
  recommended,
  note: "Quick.",
});

const viewWith = (states: Record<string, EngineModelState>, canDownload = true): EngineModelsView => ({
  canDownload,
  inUse: [],
  server: "engine",
  models: [model("a", true), model("b", false)],
  states: { a: { state: "missing", bytes: 0 }, b: { state: "missing", bytes: 0 }, ...states },
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function fakeDaemon(replies: { get: () => Response; post?: (body: unknown) => Response }) {
  const posts: unknown[] = [];
  const fetchFn: SettingsApiDeps["fetchFn"] = async (_url, init) => {
    if ((init?.method ?? "GET") === "POST") {
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
      posts.push(body);
      return (replies.post ?? replies.get)(body);
    }
    return replies.get();
  };
  return { posts, api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 } };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

let panel: EngineModelsPanel | null = null;
afterEach(() => {
  panel?.destroy();
  panel = null;
});

function mount(api: SettingsApiDeps, onInstalled: () => void = () => {}) {
  const polls: (() => void)[] = [];
  panel = mountEngineModelsPanel({ api, onInstalled, schedule: (run) => {
    polls.push(run);
    return () => { polls.length = 0; };
  } });
  document.body.appendChild(panel.el);
  return { el: panel.el, polls };
}

test("lists Engine's models with size and licence; only one is called a good first choice", async () => {
  const d = fakeDaemon({ get: () => json(200, viewWith({})) });
  const { el } = mount(d.api);
  panel!.refresh();
  await flush();
  const rows = [...el.querySelectorAll<HTMLElement>(".em-row")];
  expect(rows.map((r) => r.dataset["model"])).toEqual(["a", "b"]);
  expect(rows.map((r) => r.textContent?.includes("Good first choice. "))).toEqual([true, false]);
  expect(el.querySelector(".ds-badge")).toBeNull();
  expect(rows[0]!.textContent).toContain("4.0 GB · Apache-2.0");
  expect(rows.every((r) => r.querySelector('[data-action="engine-download"]')?.textContent === "Download")).toBe(true);
});

test("the same search again keeps the rows, and with them the button under the pointer or the keyboard", async () => {
  const { el } = mount(fakeDaemon({ get: () => json(200, viewWith({})) }).api);
  panel!.refresh();
  await flush();
  const press = el.querySelector<HTMLElement>('[data-action="engine-download"]')!;
  press.focus();
  panel!.search("");
  expect(document.activeElement).toBe(press);
  panel!.search("b");
  panel!.search("b");
  expect([...el.querySelectorAll<HTMLElement>(".em-row")].map((r) => r.dataset["model"])).toEqual(["b"]);
});

test("Download asks for the model, shows progress while it runs, and reports when it is in Engine", async () => {
  let now: EngineModelsView = viewWith({});
  const d = fakeDaemon({
    get: () => json(200, now),
    post: () => {
      now = viewWith({ a: { state: "downloading", bytes: 0, done: 1_000_000_000 } });
      return json(202, now);
    },
  });
  let installed = 0;
  const { el, polls } = mount(d.api, () => installed++);
  panel!.refresh();
  await flush();
  el.querySelector<HTMLButtonElement>('[data-model="a"] [data-action="engine-download"]')!.click();
  await flush();
  expect(d.posts).toEqual([{ model: "a" }]);
  expect(el.querySelector('[data-model="a"]')?.getAttribute("data-state")).toBe("downloading");
  expect(el.querySelector('[data-model="a"] [data-note="progress"]')?.textContent).toBe("1.0 GB of 4.0 GB");
  expect(el.querySelector<HTMLProgressElement>('[data-model="a"] progress')!.value).toBe(1_000_000_000);
  expect(polls.length).toBe(1);
  now = viewWith({ a: { state: "installed", bytes: 4_000_000_000 } });
  polls.shift()!();
  await flush();
  expect(el.querySelector('[data-model="a"] .vm-ok')?.textContent).toBe("✓ In Engine");
  expect(installed).toBe(1);
  expect(polls.length).toBe(0);
});

test("a failed download shows why and offers Try again", async () => {
  const d = fakeDaemon({ get: () => json(200, viewWith({ b: { state: "failed", bytes: 0, detail: "The download stopped. Check the connection and try again." } })) });
  const { el } = mount(d.api);
  panel!.refresh();
  await flush();
  expect(el.querySelector('[data-model="b"] [data-note="failed"]')?.textContent).toBe("The download stopped. Check the connection and try again.");
  expect(el.querySelector('[data-model="b"] [data-action="engine-download"]')?.textContent).toBe("Try again");
});

test("a refused download shows the Engine's reason", async () => {
  const d = fakeDaemon({ get: () => json(200, viewWith({})), post: () => json(400, { detail: "Unknown model." }) });
  const { el } = mount(d.api);
  panel!.refresh();
  await flush();
  el.querySelector<HTMLButtonElement>('[data-model="b"] [data-action="engine-download"]')!.click();
  await flush();
  expect(el.querySelector('[data-note="engine-models"]')?.textContent).toBe("Unknown model.");
});

test("nothing shows when this build has no model server, or the Engine is older", async () => {
  const none = fakeDaemon({ get: () => json(200, viewWith({}, false)) });
  const a = mount(none.api);
  panel!.refresh();
  await flush();
  expect(a.el.childElementCount).toBe(0);
  panel!.destroy();
  const old = fakeDaemon({ get: () => json(404, { error: "not_found" }) });
  const b = mount(old.api);
  panel!.refresh();
  await flush();
  expect(b.el.childElementCount).toBe(0);
});

test("Browse all models lists the catalogue as neutral facts; Add queues the download and the new row shows its progress", async () => {
  const repo = "pub/small-GGUF";
  let now: EngineModelsView = viewWith({});
  const reqs: { path: string; body: unknown }[] = [];
  const fetchFn: SettingsApiDeps["fetchFn"] = async (url, init) => {
    const u = new URL(url);
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    reqs.push({ path: u.pathname + u.search, body });
    if (u.pathname === "/settings/model-catalog") return json(200, { results: [{ repo, publisher: "pub", downloads: 12_345, likes: 3, licence: "apache-2.0" }, { bad: true }] });
    if (u.pathname === "/settings/engine-models/add") {
      now = { ...now, models: [...now.models, { ...model("hub:pub/small-GGUF", false), name: "small-Q4_K_M" }], states: { ...now.states, [`hub:${repo}`]: { state: "downloading", bytes: 4e9, done: 0 } } };
      return json(202, now);
    }
    return json(200, now);
  };
  const { el } = mount({ fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 });
  panel!.refresh();
  await flush();
  el.querySelector<HTMLButtonElement>('[data-action="browse-models"]')!.click();
  await flush();
  expect(reqs.some((r) => r.path === "/settings/model-catalog?q=")).toBe(true);
  const rows = [...el.querySelectorAll<HTMLElement>('[data-panel="catalog"] .em-row')];
  expect(rows.map((r) => r.dataset["repo"])).toEqual([repo]);
  expect(rows[0]!.textContent).toContain("pub · 12k downloads · apache-2.0");
  expect(rows[0]!.textContent).not.toContain("Good first choice");
  el.querySelector<HTMLInputElement>('[name="catalog-search"]')!.value = "tiny";
  el.querySelector<HTMLButtonElement>('[data-action="catalog-search"]')!.click();
  await flush();
  expect(reqs.some((r) => r.path === "/settings/model-catalog?q=tiny")).toBe(true);
  el.querySelector<HTMLButtonElement>(`[data-action="catalog-add"][data-repo="${repo}"]`)!.click();
  await flush();
  expect(reqs.find((r) => r.path === "/settings/engine-models/add")?.body).toEqual({ repo, licence: "apache-2.0" });
  expect(el.querySelector(`.em-panel > [data-model="hub:${repo}"]`)?.getAttribute("data-state")).toBe("downloading");
});

test("an unreachable catalogue says so", async () => {
  const fetchFn: SettingsApiDeps["fetchFn"] = async (url) => (new URL(url).pathname === "/settings/model-catalog" ? json(502, { error: "unreachable" }) : json(200, viewWith({})));
  const { el } = mount({ fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 });
  panel!.refresh();
  await flush();
  el.querySelector<HTMLButtonElement>('[data-action="browse-models"]')!.click();
  await flush();
  expect(el.querySelector('[data-note="catalog"]')?.textContent).toBe("The catalogue could not be reached. Check the connection and try again.");
});
