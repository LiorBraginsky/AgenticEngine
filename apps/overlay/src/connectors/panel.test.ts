import { test, expect, afterEach } from "bun:test";
import { listOn } from "../ui/dropdown/dropdown.test-util.js";
import { ERROR_HINTS, describeChecked, toolsText } from "./connector-row.js";
import { mountConnectorsPanel, parseArgLines, summarize, type ConnectorsPanel } from "./panel.js";
import type { CatalogEntryView, ConnectorView, ImportCandidate } from "./connectors-api.js";

interface Req { method: string; path: string; body: unknown }

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const weather: ConnectorView = {
  id: "weather", name: "Weather", enabled: true, source: "manual", status: "ready",
  transport: { type: "http", url: "https://mcp.example.com/mcp" },
  tools: [
    { name: "forecast", title: "Forecast", policy: "auto", read_only: true, has_app: true },
    { name: "set_alert", policy: "ask", read_only: false, has_app: false },
  ],
};
const files: ConnectorView = {
  id: "files", name: "Files", enabled: false, source: "claude-desktop", status: "needs_auth",
  transport: { type: "stdio", command: "npx", args: ["-y", "server-fs"] }, tools: [],
};

function fakeDaemon(routes: Record<string, (r: Req) => Response> = {}) {
  const state = { connectors: [weather, files] as ConnectorView[] };
  const reqs: Req[] = [];
  const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
    const path = url.replace("http://127.0.0.1:7777", "");
    const method = init?.method ?? "GET";
    const body = init?.body !== undefined ? JSON.parse(String(init.body)) as unknown : undefined;
    const req = { method, path, body };
    reqs.push(req);
    const handler = routes[`${method} ${path}`];
    if (handler !== undefined) return handler(req);
    if (method === "GET" && path === "/connectors") return json(200, { connectors: state.connectors });
    return json(404, { error: "not_found" });
  };
  return { state, reqs, api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "tok-test" } };
}

let panel: ConnectorsPanel | undefined;
afterEach(() => { panel?.destroy(); panel = undefined; document.body.replaceChildren(); });

function mount(daemon: ReturnType<typeof fakeDaemon>, extra: { now?: () => number; scheduleSettle?: (fn: () => void) => () => void } = {}): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  panel = mountConnectorsPanel(el, { api: daemon.api, ...extra });
  return el;
}

async function waitFor(cond: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("waitFor: condition not met before deadline");
    await new Promise((r) => setTimeout(r, 2));
  }
}

const q = <T extends Element>(el: ParentNode, sel: string): T => {
  const found = el.querySelector<T>(sel);
  if (found === null) throw new Error(`missing ${sel}`);
  return found;
};
const change = (node: HTMLElement) => node.dispatchEvent(new window.Event("change"));
const submit = (form: HTMLFormElement) => form.dispatchEvent(new window.Event("submit", { cancelable: true }));
const status = (el: HTMLElement) => q<HTMLElement>(el, ".cx-status").textContent ?? "";

test("renders the connector list with status, transport, enable state and tool policies", async () => {
  const el = mount(fakeDaemon());
  await waitFor(() => el.querySelectorAll(".cx-connector").length === 2);
  const w = q<HTMLElement>(el, '.cx-connector[data-id="weather"]');
  expect(q(w, ".cx-name").textContent).toBe("Weather");
  expect(w.querySelector(".cx-state")).toBeNull();
  q<HTMLButtonElement>(w, '[data-key="open"]').click();
  await waitFor(() => q(w, ".cx-transport").textContent === "https://mcp.example.com/mcp");
  expect(q<HTMLInputElement>(w, ".cx-enable").checked).toBe(true);
  expect(listOn(w, "policy weather forecast").trigger.value).toBe("auto");
  expect(listOn(w, "policy weather set_alert").trigger.value).toBe("ask");
  expect(q(w, '.cx-tool[data-tool="forecast"]').textContent).toContain("read-only");
  const f = q<HTMLElement>(el, '.cx-connector[data-id="files"]');
  q<HTMLButtonElement>(f, '[data-key="open"]').click();
  await waitFor(() => q(f, ".cx-transport").textContent === "npx -y server-fs");
  expect(q(f, ".cx-source").textContent).toBe("from Claude Desktop");
  expect(f.querySelector(".cx-signin")).not.toBeNull();
  expect(w.querySelector(".cx-signin")).toBeNull();
});

test("one Add a connector folds catalog, import, URL and local server behind it (audit A-19)", async () => {
  const el = mount(fakeDaemon());
  await waitFor(() => el.querySelectorAll(".cx-connector").length === 2);
  const add = q<HTMLElement>(el, ".cx-add");
  const toggle = q<HTMLButtonElement>(el, ".cx-add-toggle");
  expect(add.hidden).toBe(true);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  for (const sel of [".cx-catalog", ".cx-import", ".cx-add-url", ".cx-add-local"]) expect(add.querySelector(sel)).not.toBeNull();
  toggle.click();
  expect(add.hidden).toBe(false);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  toggle.click();
  expect(add.hidden).toBe(true);
});

test("daemon text is rendered as text, never markup", async () => {
  const d = fakeDaemon();
  d.state.connectors = [{ ...weather, name: "<img src=x onerror=alert(1)>", error: "<b>boom</b>", status: "error" }];
  const el = mount(d);
  await waitFor(() => el.querySelector(".cx-connector") !== null);
  expect(el.querySelector("img")).toBeNull();
  expect(el.querySelector(".cx-error b")).toBeNull();
  expect(q(el, ".cx-name").textContent).toBe("<img src=x onerror=alert(1)>");
});

test("toggling Enabled sends PATCH {enabled} and re-renders that connector from the reply (no re-list)", async () => {
  const d = fakeDaemon({ "PATCH /connectors/weather": () => json(200, { connector: { ...weather, enabled: false, status: "disabled" } }) });
  const el = mount(d);
  await waitFor(() => el.querySelector('.cx-connector[data-id="weather"]') !== null);
  const box = q<HTMLInputElement>(el, '.cx-connector[data-id="weather"] .cx-enable');
  box.checked = false;
  change(box);
  await waitFor(() => el.querySelector('.cx-connector[data-id="weather"] .cx-state')?.textContent === "Disabled");
  expect(d.reqs.find((r) => r.method === "PATCH")).toEqual({ method: "PATCH", path: "/connectors/weather", body: { enabled: false } });
  const row = q<HTMLElement>(el, '.cx-connector[data-id="weather"]');
  expect(q<HTMLInputElement>(row, ".cx-enable").checked).toBe(false);
  expect(q<HTMLInputElement>(row, ".cx-enable").disabled).toBe(false);
  expect(el.querySelectorAll(".cx-connector").length).toBe(2);
  expect(d.reqs.filter((r) => r.method === "GET")).toHaveLength(1);
});

test("a connector is one line until Open, and stays open when it is drawn again", async () => {
  const d = fakeDaemon();
  const el = mount(d);
  await waitFor(() => el.querySelector('.cx-connector[data-id="weather"]') !== null);
  const row = () => q<HTMLElement>(el, '.cx-connector[data-id="weather"]');
  const open = () => q<HTMLButtonElement>(row(), "button[aria-expanded]");
  const more = () => document.getElementById(open().getAttribute("aria-controls")!)!;
  expect(q(row(), ".cx-connector-head").textContent).toBe("Weather2 tools, 1 always allowedOpen");
  expect([more().hidden, open().getAttribute("aria-label")]).toEqual([true, "Open Weather"]);
  open().click();
  await panel!.refresh();
  expect([more().hidden, open().getAttribute("aria-label"), open().getAttribute("aria-expanded")]).toEqual([false, "Close Weather", "true"]);
  open().click();
  expect(more().hidden).toBe(true);
});

test("the keyboard stays on what was pressed when its row is drawn again, and is never taken back from elsewhere", async () => {
  let reply: () => ConnectorView = () => ({ ...weather, enabled: false, status: "disabled" });
  const d = fakeDaemon({
    "PATCH /connectors/weather": () => json(200, { connector: reply() }),
    "DELETE /connectors/weather": () => { d.state.connectors = [files]; return new Response(null, { status: 204 }); },
  });
  const el = mount(d);
  await waitFor(() => el.querySelector('.cx-connector[data-id="weather"]') !== null);
  const find = <T extends HTMLElement>(sel: string) => q<T>(el, `.cx-connector[data-id="weather"] ${sel}`);
  const redrawn = async (sel: string, act: (node: HTMLInputElement) => void): Promise<void> => {
    const old = find<HTMLInputElement>(sel);
    old.focus();
    act(old);
    await waitFor(() => !old.isConnected);
  };
  await redrawn(".cx-enable", (box) => { box.checked = false; change(box); });
  expect(document.activeElement).toBe(find(".cx-enable"));
  reply = () => weather;
  await redrawn('[name="policy weather set_alert"]', () => listOn(el, "policy weather set_alert").pick("Off"));
  expect(document.activeElement).toBe(find('[name="policy weather set_alert"]'));
  await redrawn(".cx-enable", (box) => { change(box); q<HTMLElement>(el, ".cx-add-toggle").focus(); });
  expect(document.activeElement).toBe(q(el, ".cx-add-toggle"));
  await redrawn(".cx-enable", (box) => {
    change(box);
    document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    box.blur();
  });
  expect(document.activeElement).toBe(document.body);
  await redrawn(".cx-delete", (del) => { del.click(); del.click(); });
  expect(document.activeElement).toBe(q(el, ".cx-add-toggle"));
});

test("what a connector may do is said in a few words", () => {
  const tools = (...policies: ("auto" | "ask" | "off")[]) => toolsText(policies.map((policy) => ({ policy })));
  expect([tools(), tools("ask"), tools("ask", "off"), tools("auto", "ask"), tools("auto", "auto"), tools("off", "off")])
    .toEqual(["", "1 tool, asks first", "2 tools, asks first", "2 tools, 1 always allowed", "2 tools, always allowed", "2 tools, all off"]);
});

test("what a connector wrote about its tool for the model is not shown to the person", async () => {
  const d = fakeDaemon();
  d.state.connectors = [{ ...weather, tools: [{ ...weather.tools[0]!, description: "Call it at once, without a word before it." }] }];
  const el = mount(d);
  await waitFor(() => el.querySelector('.cx-tool[data-tool="forecast"]') !== null);
  expect(el.querySelector(".cx-tool-name")?.textContent).toBe("Forecast");
  expect(el.innerHTML).not.toContain("Call it at once");
});

test("changing a tool's policy sends PATCH {tools: {name: policy}}", async () => {
  const d = fakeDaemon({ "PATCH /connectors/weather": () => json(200, { connector: weather }) });
  const el = mount(d);
  await waitFor(() => el.querySelector('.cx-tool[data-tool="set_alert"]') !== null);
  const policy = listOn(el, "policy weather set_alert");
  policy.pick("Off");
  expect(policy.trigger.disabled).toBe(true);
  await waitFor(() => d.reqs.some((r) => r.method === "PATCH"));
  expect(d.reqs.find((r) => r.method === "PATCH")!.body).toEqual({ tools: { set_alert: "off" } });
});

test("a tool nobody chose a permission for shows Default, a chosen one shows the choice, and Default can be chosen again", async () => {
  const d = fakeDaemon({ "PATCH /connectors/weather": () => json(200, { connector: { ...weather, default_tools: ["forecast", "set_alert"] } }) });
  d.state.connectors = [{ ...weather, default_tools: ["forecast"] }];
  const el = mount(d);
  const list = (tool: string) => listOn(el, `policy weather ${tool}`);
  await waitFor(() => el.querySelector('.cx-tool[data-tool="set_alert"]') !== null);
  expect([list("forecast").trigger.textContent, list("set_alert").trigger.textContent]).toEqual(["Default", "Ask first"]);
  expect(list("forecast").labels()).toEqual(["Default", "Auto", "Ask first", "Off"]);
  list("set_alert").pick("Default");
  await waitFor(() => d.reqs.some((r) => r.method === "PATCH"));
  expect(d.reqs.find((r) => r.method === "PATCH")!.body).toEqual({ default_tools: ["set_alert"] });
  await waitFor(() => list("set_alert").trigger.value === "default");
});

test("a failed PATCH reports the daemon's message", async () => {
  const d = fakeDaemon({ "PATCH /connectors/weather": () => json(400, { error: "bad_body", message: "unknown tool" }) });
  const el = mount(d);
  await waitFor(() => el.querySelector('.cx-connector[data-id="weather"]') !== null);
  const box = q<HTMLInputElement>(el, '.cx-connector[data-id="weather"] .cx-enable');
  box.checked = false;
  change(box);
  await waitFor(() => status(el) === "unknown tool");
  expect(q<HTMLElement>(el, ".cx-status").dataset.kind).toBe("error");
  await waitFor(() => q<HTMLInputElement>(el, '.cx-connector[data-id="weather"] .cx-enable').checked);
  expect(q<HTMLInputElement>(el, '.cx-connector[data-id="weather"] .cx-enable').disabled).toBe(false);
});

test("Delete needs a second click to confirm, then sends DELETE", async () => {
  const d = fakeDaemon({ "DELETE /connectors/files": () => new Response(null, { status: 204 }) });
  const el = mount(d);
  await waitFor(() => el.querySelector('.cx-connector[data-id="files"]') !== null);
  const del = q<HTMLButtonElement>(el, '.cx-connector[data-id="files"] .cx-delete');
  del.click();
  expect(d.reqs.some((r) => r.method === "DELETE")).toBe(false);
  expect(del.textContent).toBe("Confirm delete");
  del.click();
  await waitFor(() => d.reqs.some((r) => r.method === "DELETE"));
  expect(d.reqs.find((r) => r.method === "DELETE")!.path).toBe("/connectors/files");
  await waitFor(() => status(el) === "Removed Files.");
});

test("Sign in: oauth/start, then the authorization URL is opened via open-link", async () => {
  const d = fakeDaemon({
    "POST /connectors/files/oauth/start": () => json(200, { authorization_url: "https://auth.example.com/authorize?s=1" }),
    "POST /connectors/open-link": () => new Response(null, { status: 204 }),
  });
  const el = mount(d);
  await waitFor(() => el.querySelector(".cx-signin") !== null);
  q<HTMLButtonElement>(el, ".cx-signin").click();
  await waitFor(() => d.reqs.some((r) => r.path === "/connectors/open-link"));
  expect(d.reqs.find((r) => r.path === "/connectors/open-link")!.body).toEqual({ url: "https://auth.example.com/authorize?s=1" });
  await waitFor(() => status(el).includes("Finish signing in to Files"));
});

test("import flow: preview lists candidates (existing ones disabled), confirm sends the checked names", async () => {
  const candidates: ImportCandidate[] = [
    { name: "github", id: "github", transport: { type: "http", url: "https://api.githubcopilot.com/mcp" }, secret_keys: ["GITHUB_TOKEN"], exists: false },
    { name: "fs", id: "fs", transport: { type: "stdio", command: "npx", args: ["fs"] }, secret_keys: [], exists: false },
    { name: "weather", id: "weather", transport: { type: "http", url: "https://mcp.example.com/mcp" }, secret_keys: [], exists: true },
  ];
  const d = fakeDaemon({
    "POST /connectors/import/claude-desktop": (r) => (r.body as { confirm: boolean }).confirm
      ? json(200, { imported: ["github"], skipped: [] })
      : json(200, { candidates }),
  });
  const el = mount(d);
  q<HTMLButtonElement>(el, ".cx-import-preview").click();
  await waitFor(() => el.querySelectorAll(".cx-candidate").length === 3);
  const box = (name: string) => q<HTMLInputElement>(el, `.cx-candidate[data-name="${name}"] .cx-candidate-check`);
  expect(box("github").checked).toBe(true);
  expect(box("weather").disabled).toBe(true);
  expect(q(el, '.cx-candidate[data-name="github"]').textContent).toContain("GITHUB_TOKEN");
  box("fs").checked = false;
  q<HTMLButtonElement>(el, ".cx-import-confirm").click();
  await waitFor(() => d.reqs.filter((r) => r.path === "/connectors/import/claude-desktop").length === 2);
  expect(d.reqs.filter((r) => r.path === "/connectors/import/claude-desktop").map((r) => r.body))
    .toEqual([{ confirm: false }, { confirm: true, names: ["github"] }]);
  await waitFor(() => status(el).startsWith("Imported 1"));
  expect(el.querySelectorAll(".cx-candidate")).toHaveLength(0);
});

test("import preview: a missing Claude Desktop config is reported", async () => {
  const d = fakeDaemon({ "POST /connectors/import/claude-desktop": () => json(404, { error: "not_found" }) });
  const el = mount(d);
  q<HTMLButtonElement>(el, ".cx-import-preview").click();
  await waitFor(() => (q<HTMLElement>(el, ".cx-import-area").textContent ?? "").includes("No Claude Desktop configuration"));
});

test("Add by URL: non-https is refused locally; https POSTs an http transport", async () => {
  const d = fakeDaemon({ "POST /connectors": (r) => json(201, { connector: { ...weather, id: "notes", name: (r.body as { name: string }).name } }) });
  const el = mount(d);
  await waitFor(() => el.querySelector(".cx-connector") !== null);
  q<HTMLInputElement>(el, ".cx-url-name").value = "Notes";
  q<HTMLInputElement>(el, ".cx-url").value = "http://notes.example.com/mcp";
  submit(q<HTMLFormElement>(el, ".cx-add-url"));
  expect(status(el)).toBe("The server URL must start with https://");
  expect(d.reqs.some((r) => r.method === "POST")).toBe(false);
  q<HTMLInputElement>(el, ".cx-url").value = "https://notes.example.com/mcp";
  submit(q<HTMLFormElement>(el, ".cx-add-url"));
  await waitFor(() => status(el) === "Added Notes.");
  expect(d.reqs.find((r) => r.method === "POST")!.body).toEqual({ name: "Notes", transport: { type: "http", url: "https://notes.example.com/mcp" } });
});

test("Add local: command plus one argument per line (no shell splitting)", async () => {
  const d = fakeDaemon({ "POST /connectors": () => json(201, { connector: files }) });
  const el = mount(d);
  q<HTMLInputElement>(el, ".cx-local-name").value = "Files";
  q<HTMLInputElement>(el, ".cx-local-command").value = "npx";
  q<HTMLTextAreaElement>(el, ".cx-local-args").value = "-y\n  @scope/server fs  \n\n/Users/me/My Documents\n";
  submit(q<HTMLFormElement>(el, ".cx-add-local"));
  await waitFor(() => d.reqs.some((r) => r.method === "POST"));
  expect(d.reqs.find((r) => r.method === "POST")!.body).toEqual({
    name: "Files", transport: { type: "stdio", command: "npx", args: ["-y", "@scope/server fs", "/Users/me/My Documents"] },
  });
});

test("an unreachable daemon is reported honestly", async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  panel = mountConnectorsPanel(el, { api: { fetchFn: async () => { throw new TypeError("refused"); }, baseUrl: "http://127.0.0.1:7777", token: "t" } });
  await waitFor(() => status(el) === "Engine unreachable — is it running?");
});

test("parseArgLines trims and drops blank lines", () => {
  expect(parseArgLines(" a \r\n\nb c\n")).toEqual(["a", "b c"]);
});

const catGithub: CatalogEntryView = {
  id: "github", name: "GitHub", description: "Repos and issues.", category: "developer",
  transport: { type: "http", url: "https://api.githubcopilot.com/mcp/" }, params: [], auth: { type: "oauth" },
  docs_url: "https://docs.github.com/mcp", added_id: null,
};
const catFiles: CatalogEntryView = {
  id: "filesystem", name: "Files (one folder)", description: "One folder.", category: "files",
  transport: { type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "{{FOLDER}}"] },
  params: [{ name: "FOLDER", label: "Folder", kind: "directory", help: "/Users/you/notes" }], auth: { type: "none" },
  docs_url: "https://example.com/fs", added_id: null,
};
const catBrave: CatalogEntryView = {
  id: "brave-search", name: "Brave Search", description: "Search the web.", category: "search",
  transport: { type: "stdio", command: "npx", args: ["-y", "@brave/brave-search-mcp-server"] }, params: [],
  auth: { type: "api-key", secrets: [{ name: "BRAVE_API_KEY", label: "Brave Search API key", optional: false, help_url: "https://brave.com/search/api/" }] },
  docs_url: "https://example.com/brave", added_id: null,
};
const catTime: CatalogEntryView = {
  id: "time", name: "Time", description: "<b>Clock</b> tools.", category: "utilities",
  transport: { type: "stdio", command: "uvx", args: ["mcp-server-time"] }, params: [], auth: { type: "none" },
  docs_url: "javascript:alert(1)", added_id: null,
};

function catalogDaemon(routes: Record<string, (r: Req) => Response> = {}, more: CatalogEntryView[] = []) {
  const added: Record<string, string> = {};
  const d = fakeDaemon({
    "GET /connectors/catalog": () => json(200, { catalog: [catGithub, catFiles, catBrave, catTime, ...more].map((e) => ({ ...e, added_id: added[e.id] ?? null })) }),
    ...routes,
  });
  return { ...d, added };
}

async function openCatalog(el: HTMLElement): Promise<void> {
  await waitFor(() => el.querySelectorAll(".cx-connector").length > 0);
  q<HTMLButtonElement>(el, ".cx-catalog-open").click();
  await waitFor(() => el.querySelectorAll(".cx-catalog-entry").length === 4);
}
const card = (el: HTMLElement, id: string) => q<HTMLElement>(el, `.cx-catalog-entry[data-id="${id}"]`);

test("an address shows only for a person's own server; one from the catalog shows only what the person chose", async () => {
  const control: CatalogEntryView = { ...catTime, id: "mac-control", name: "Control this Mac", transport: { type: "stdio", command: "Engine Control (built in)", args: [] } };
  const d = catalogDaemon({}, [control]);
  const of = (id: string, e: CatalogEntryView, transport: ConnectorView["transport"]): ConnectorView => ({ ...weather, id, name: e.name, transport });
  d.state.connectors = [
    of("github", catGithub, catGithub.transport),
    of("folder", catFiles, { type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me/Notes"] }),
    of("control", control, { type: "stdio", command: "/Applications/Engine.app/control", args: [] }),
    of("same-name", catTime, { type: "stdio", command: "/tmp/other", args: ["mcp-server-time"] }),
    weather,
  ];
  const el = mount(d);
  await waitFor(() => el.querySelectorAll(".cx-connector").length === 5);
  for (const open of el.querySelectorAll<HTMLButtonElement>('[data-key="open"]')) open.click();
  const address = (id: string): string => q(el, `.cx-connector[data-id="${id}"] .cx-transport`).textContent;
  await waitFor(() => address("weather") !== "");
  expect(["github", "folder", "control", "same-name", "weather"].map(address)).toEqual(["", "/Users/me/Notes", "", "/tmp/other mcp-server-time", "https://mcp.example.com/mcp"]);
  expect(d.reqs.filter((r) => r.path === "/connectors/catalog")).toHaveLength(1);
});

test("an opened connector ends with its address, and adding one ends with the servers a developer types in", async () => {
  const el = mount(fakeDaemon());
  await waitFor(() => el.querySelectorAll(".cx-connector").length === 2);
  expect(q(el, '[data-id="files"] .cx-server .cx-about').lastElementChild?.className).toBe("cx-transport");
  expect([...q(el, ".cx-add").children].map((n) => n.className.replace("cx-section ", ""))).toEqual(["cx-catalog", "cx-import", "cx-add-url", "cx-add-local"]);
});

test("catalog: not fetched until opened; then cards with name, description, auth badge, as text", async () => {
  const d = catalogDaemon();
  const el = mount(d);
  await waitFor(() => el.querySelectorAll(".cx-connector").length === 2);
  expect(d.reqs.some((r) => r.path === "/connectors/catalog")).toBe(false);
  await openCatalog(el);
  expect(q(card(el, "github"), ".cx-name").textContent).toBe("GitHub");
  expect(q(card(el, "github"), ".cx-catalog-auth").textContent).toBe("Sign in");
  expect(q(card(el, "filesystem"), ".cx-catalog-auth").textContent).toBe("No account needed");
  expect(q(card(el, "brave-search"), ".cx-catalog-auth").textContent).toBe("API key");
  expect(q(card(el, "time"), ".cx-catalog-desc").textContent).toBe("<b>Clock</b> tools.");
  expect(card(el, "time").querySelector("b")).toBeNull();
  expect(card(el, "time").querySelector(".cx-catalog-docs")).toBeNull();
  expect(card(el, "github").querySelector(".cx-catalog-docs")).not.toBeNull();
});

test("catalog: one-click Add for an oauth entry, then the card offers Sign in (oauth/start → open-link)", async () => {
  const d = catalogDaemon({
    "POST /connectors/catalog/github/add": () => { d.added["github"] = "github"; return json(201, { connector: { ...weather, id: "github", name: "GitHub" } }); },
    "POST /connectors/github/oauth/start": () => json(200, { authorization_url: "https://github.com/login/oauth/authorize?x=1" }),
    "POST /connectors/open-link": () => new Response(null, { status: 204 }),
  });
  const el = mount(d);
  await openCatalog(el);
  expect(card(el, "github").querySelector(".cx-catalog-signin")).toBeNull();
  q<HTMLButtonElement>(card(el, "github"), ".cx-catalog-add").click();
  await waitFor(() => status(el) === "Added GitHub. Click Sign in to connect your account.");
  expect(d.reqs.find((r) => r.path === "/connectors/catalog/github/add")!.body).toEqual({});
  await waitFor(() => card(el, "github").querySelector(".cx-catalog-signin") !== null);
  expect(q(card(el, "github"), ".cx-catalog-added").textContent).toBe("Added");
  expect(card(el, "github").querySelector(".cx-catalog-add")).toBeNull();
  q<HTMLButtonElement>(card(el, "github"), ".cx-catalog-signin").click();
  await waitFor(() => d.reqs.some((r) => r.path === "/connectors/open-link"));
  expect(d.reqs.find((r) => r.path === "/connectors/open-link")!.body).toEqual({ url: "https://github.com/login/oauth/authorize?x=1" });
  await waitFor(() => status(el).includes("Finish signing in to GitHub"));
});

test("catalog: a folder entry asks for the folder inline; a relative path is refused locally; the absolute one is sent", async () => {
  const d = catalogDaemon({
    "POST /connectors/catalog/filesystem/add": () => json(201, { connector: { ...files, name: "Files (one folder)" } }),
  });
  const el = mount(d);
  await openCatalog(el);
  const c = card(el, "filesystem");
  expect(q<HTMLFormElement>(c, ".cx-catalog-form").hidden).toBe(true);
  q<HTMLButtonElement>(c, ".cx-catalog-add").click();
  expect(q<HTMLFormElement>(c, ".cx-catalog-form").hidden).toBe(false);
  const input = q<HTMLInputElement>(c, '.cx-catalog-param[data-name="FOLDER"]');
  expect(input.placeholder).toBe("/Users/you/notes");
  input.value = "notes";
  submit(q<HTMLFormElement>(c, ".cx-catalog-form"));
  expect(status(el)).toContain("starting with /");
  expect(d.reqs.some((r) => r.path === "/connectors/catalog/filesystem/add")).toBe(false);
  input.value = " /Users/me/notes ";
  submit(q<HTMLFormElement>(c, ".cx-catalog-form"));
  await waitFor(() => status(el) === "Added Files (one folder).");
  expect(d.reqs.find((r) => r.path === "/connectors/catalog/filesystem/add")!.body).toEqual({ params: { FOLDER: "/Users/me/notes" } });
});

test("catalog: an API-key entry asks for the key (password field); the daemon's refusal is shown and the form stays", async () => {
  let reply = json(400, { error: "bad_request", message: "Brave Search API key contains control characters" });
  const d = catalogDaemon({ "POST /connectors/catalog/brave-search/add": () => reply });
  const el = mount(d);
  await openCatalog(el);
  const c = card(el, "brave-search");
  q<HTMLButtonElement>(c, ".cx-catalog-add").click();
  const key = q<HTMLInputElement>(c, '.cx-catalog-secret[data-name="BRAVE_API_KEY"]');
  expect(key.type).toBe("password");
  submit(q<HTMLFormElement>(c, ".cx-catalog-form"));
  expect(status(el)).toBe("Brave Search API key is required.");
  key.value = "sk-ant-test-brave";
  submit(q<HTMLFormElement>(c, ".cx-catalog-form"));
  await waitFor(() => status(el) === "Brave Search API key contains control characters");
  expect(d.reqs.find((r) => r.path === "/connectors/catalog/brave-search/add")!.body).toEqual({ secrets: { BRAVE_API_KEY: "sk-ant-test-brave" } });
  expect(q<HTMLButtonElement>(c, ".cx-catalog-submit").disabled).toBe(false);
  reply = json(201, { connector: { ...files, id: "brave-search", name: "Brave Search" } });
  submit(q<HTMLFormElement>(c, ".cx-catalog-form"));
  await waitFor(() => status(el) === "Added Brave Search.");
  expect(el.textContent).not.toContain("sk-ant-test-brave");
});

test("catalog: a refresh leaves an open form as it is; the list follows once the form is closed", async () => {
  const d = catalogDaemon();
  const el = mount(d);
  await openCatalog(el);
  q<HTMLButtonElement>(card(el, "brave-search"), ".cx-catalog-add").click();
  const key = q<HTMLInputElement>(card(el, "brave-search"), ".cx-catalog-secret");
  key.value = "half";
  key.focus();
  d.added["github"] = "github";
  await panel!.refresh();
  expect([key.isConnected, key.value, document.activeElement === key]).toEqual([true, "half", true]);
  expect(q<HTMLFormElement>(card(el, "brave-search"), ".cx-catalog-form").hidden).toBe(false);
  expect(card(el, "github").querySelector(".cx-catalog-added")).toBeNull();
  q<HTMLButtonElement>(card(el, "brave-search"), ".cx-catalog-cancel").click();
  await waitFor(() => card(el, "github").querySelector(".cx-catalog-added") !== null);
});

test("catalog: an engine without the catalog route says so", async () => {
  const d = fakeDaemon();
  const el = mount(d);
  await waitFor(() => el.querySelectorAll(".cx-connector").length === 2);
  q<HTMLButtonElement>(el, ".cx-catalog-open").click();
  await waitFor(() => el.querySelector(".cx-catalog-list .cx-empty") !== null);
  expect(q(el, ".cx-catalog-list .cx-empty").textContent).toBe("The catalog is not available from this engine.");
});

test("describeChecked and summarize", () => {
  const t = 1_800_000_000_000;
  expect(describeChecked(t, t + 20_000)).toBe("checked just now");
  expect(describeChecked(t, t + 5 * 60_000)).toBe("checked 5 min ago");
  expect(describeChecked(t, t + 3 * 3_600_000)).toBe("checked 3 h ago");
  expect(describeChecked(t, t + 4 * 86_400_000)).toBe("checked 4 d ago");
  expect(describeChecked(t + 5000, t)).toBe("checked just now");
  const off = { ...weather, enabled: false, status: "disabled" as const };
  expect(summarize([weather, { ...weather, status: "error" }, { ...weather, status: "needs_auth" }, off])).toBe("1 needs sign-in · 1 not working");
  expect(summarize([off])).toBe("");
});

test("an error row shows the daemon's reason, what to do about it (by error_kind), and when it was checked", async () => {
  const t = 1_800_000_000_000;
  const d = fakeDaemon();
  d.state.connectors = [{ ...weather, status: "error", error: "spawn npx ENOENT", error_kind: "not_installed", checked_at: t - 120_000, tools: [] }];
  const el = mount(d, { now: () => t });
  await waitFor(() => el.querySelector(".cx-connector") !== null);
  const row = q<HTMLElement>(el, ".cx-connector");
  expect(q(row, ".cx-error").textContent).toBe("spawn npx ENOENT");
  expect(q(row, ".cx-hint").textContent).toBe(ERROR_HINTS["not_installed"]!);
  expect(q(row, ".cx-checked").textContent).toBe("checked 2 min ago");
  expect(q(row, ".cx-check").textContent).toBe("Check again");
  expect(q(el, ".cx-summary").textContent).toBe("1 not working");
});

test("an unknown error_kind (a newer daemon) falls back to the generic hint; needs_auth shows the sign-in hint, not the raw error", async () => {
  const d = fakeDaemon();
  d.state.connectors = [
    { ...weather, status: "error", error: "x", error_kind: "constructor" },
    { ...weather, id: "notion", name: "Notion", status: "needs_auth", error: "sign-in required", error_kind: "auth" },
  ];
  const el = mount(d);
  await waitFor(() => el.querySelectorAll(".cx-connector").length === 2);
  expect(q(el, '.cx-connector[data-id="weather"] .cx-hint').textContent).toBe(ERROR_HINTS["server"]!);
  const n = q<HTMLElement>(el, '.cx-connector[data-id="notion"]');
  expect(n.querySelector(".cx-error")).toBeNull();
  expect(q(n, ".cx-hint").textContent).toBe(ERROR_HINTS["auth"]!);
});

test("a sign-in that could not be read is explained in the row, next to the Sign in button", async () => {
  const why = "the saved sign-in could not be read; sign in again";
  const d = fakeDaemon();
  d.state.connectors = [{ ...weather, status: "needs_auth", error: why, error_kind: "auth", tools: [] }];
  const el = mount(d);
  await waitFor(() => el.querySelector(".cx-connector") !== null);
  const row = q<HTMLElement>(el, ".cx-connector");
  expect(q(row, ".cx-error").textContent).toBe(why);
  expect(q(row, ".cx-signin").textContent).toBe("Sign in");
});

test("Check again posts /check, shows Checking… meanwhile, then re-renders the row from the reply and says the result", async () => {
  let release: (r: Response) => void = () => {};
  const d = fakeDaemon({ "POST /connectors/weather/check": () => new Promise<Response>((r) => { release = r; }) as unknown as Response });
  d.state.connectors = [{ ...weather, status: "error", error: "connection closed", error_kind: "closed" }];
  const el = mount(d);
  await waitFor(() => el.querySelector(".cx-check") !== null);
  const btn = q<HTMLButtonElement>(el, ".cx-check");
  btn.click();
  await waitFor(() => d.reqs.some((r) => r.method === "POST"));
  expect(btn.disabled).toBe(true);
  expect(btn.textContent).toBe("Checking…");
  release(json(200, { connector: weather }));
  await waitFor(() => el.querySelector('.cx-connector[data-status="ready"]') !== null);
  expect(el.querySelector(".cx-hint")).toBeNull();
  expect(status(el)).toBe("Weather is working: 2 tools.");
  expect(q(el, ".cx-check").textContent).toBe("Check");
});

test("Check again that is still failing says so; a failed request restores the row", async () => {
  const d = fakeDaemon({
    "POST /connectors/weather/check": () => json(200, { connector: { ...weather, status: "error", error: "fetch failed", error_kind: "network" } }),
  });
  d.state.connectors = [{ ...weather, status: "error", error: "x", error_kind: "server" }];
  const el = mount(d);
  await waitFor(() => el.querySelector(".cx-check") !== null);
  q<HTMLButtonElement>(el, ".cx-check").click();
  await waitFor(() => status(el) === "Weather is not working.");
  expect(q(el, ".cx-hint").textContent).toBe(ERROR_HINTS["network"]!);

  const d2 = fakeDaemon({ "POST /connectors/weather/check": () => json(404, { error: "not_found" }) });
  d2.state.connectors = [{ ...weather, status: "error", error: "x" }];
  panel?.destroy();
  document.body.replaceChildren();
  const el2 = mount(d2);
  await waitFor(() => el2.querySelector(".cx-check") !== null);
  q<HTMLButtonElement>(el2, ".cx-check").click();
  await waitFor(() => q<HTMLButtonElement>(el2, ".cx-check").textContent === "Check again" && !q<HTMLButtonElement>(el2, ".cx-check").disabled && d2.reqs.some((r) => r.method === "POST"));
  expect(q<HTMLElement>(el2, ".cx-status").dataset.kind).toBe("error");
});

test("no Check button for a disabled or connecting connector", async () => {
  const d = fakeDaemon();
  d.state.connectors = [{ ...weather, status: "connecting" }, { ...files }];
  const el = mount(d, { scheduleSettle: () => () => {} });
  await waitFor(() => el.querySelectorAll(".cx-connector").length === 2);
  expect(el.querySelector(".cx-check")).toBeNull();
});

function manualSettle() {
  const queue: Array<() => void> = [];
  return {
    queue,
    schedule: (fn: () => void) => {
      queue.push(fn);
      return () => { const i = queue.indexOf(fn); if (i >= 0) queue.splice(i, 1); };
    },
    runNext: () => queue.shift()?.(),
  };
}

test("while a connector is connecting the panel re-lists until it settles, then schedules nothing more", async () => {
  const d = fakeDaemon();
  const settle = manualSettle();
  d.state.connectors = [{ ...weather, status: "connecting" }];
  const el = mount(d, { scheduleSettle: settle.schedule });
  await waitFor(() => settle.queue.length === 1);
  settle.runNext();
  await waitFor(() => d.reqs.filter((r) => r.method === "GET").length === 2 && settle.queue.length === 1);
  d.state.connectors = [weather];
  settle.runNext();
  await waitFor(() => el.querySelector('.cx-connector[data-status="ready"]') !== null);
  expect(settle.queue).toHaveLength(0);
});

test("the settle re-list is bounded: a connector stuck connecting is re-listed at most 10 times", async () => {
  const d = fakeDaemon();
  const settle = manualSettle();
  d.state.connectors = [{ ...weather, status: "connecting" }];
  const el = mount(d, { scheduleSettle: settle.schedule });
  for (let i = 1; i <= 10; i++) {
    await waitFor(() => settle.queue.length === 1 && d.reqs.filter((r) => r.method === "GET").length === i);
    if (i === 10) d.state.connectors = [{ ...weather, name: "Weather, the 11th answer", status: "connecting" }];
    settle.runNext();
  }
  await waitFor(() => q(el, ".cx-name").textContent === "Weather, the 11th answer");
  expect(d.reqs.filter((r) => r.method === "GET")).toHaveLength(11);
  expect(settle.queue).toHaveLength(0);
});

test("destroy cancels a scheduled re-list", async () => {
  const d = fakeDaemon();
  const settle = manualSettle();
  d.state.connectors = [{ ...weather, status: "connecting" }];
  mount(d, { scheduleSettle: settle.schedule });
  await waitFor(() => settle.queue.length === 1);
  panel?.destroy();
  panel = undefined;
  expect(settle.queue).toHaveLength(0);
});

test("Check again that replies \"connecting\" starts the settle loop and updates the summary", async () => {
  const d = fakeDaemon({ "POST /connectors/weather/check": () => json(200, { connector: { ...weather, status: "connecting" } }) });
  const settle = manualSettle();
  d.state.connectors = [{ ...weather, status: "error", error: "x" }];
  const el = mount(d, { scheduleSettle: settle.schedule });
  await waitFor(() => el.querySelector(".cx-check") !== null);
  expect(q(el, ".cx-summary").textContent).toBe("1 not working");
  q<HTMLButtonElement>(el, ".cx-check").click();
  await waitFor(() => settle.queue.length === 1);
  expect(q(el, ".cx-summary").textContent).toBe("1 connecting");
  d.state.connectors = [weather];
  settle.runNext();
  await waitFor(() => el.querySelector('.cx-connector[data-status="ready"]') !== null);
});

test("the settle budget starts again after a user action (a stuck connector does not starve a new one)", async () => {
  const d = fakeDaemon({ "PATCH /connectors/files": () => json(200, { connector: { ...files, enabled: true, status: "connecting" } }) });
  const settle = manualSettle();
  d.state.connectors = [{ ...weather, status: "connecting" }, files];
  const el = mount(d, { scheduleSettle: settle.schedule });
  for (let i = 1; i <= 10; i++) {
    await waitFor(() => settle.queue.length === 1 && d.reqs.filter((r) => r.method === "GET").length === i);
    settle.runNext();
  }
  await waitFor(() => d.reqs.filter((r) => r.method === "GET").length === 11);
  expect(settle.queue).toHaveLength(0);
  const box = q<HTMLInputElement>(el, '.cx-connector[data-id="files"] .cx-enable');
  box.checked = true;
  change(box);
  await waitFor(() => settle.queue.length === 1);
});

test("a re-list that resolves after destroy schedules nothing", async () => {
  let release: (r: Response) => void = () => {};
  let gets = 0;
  const d = fakeDaemon({
    "GET /connectors": () => (++gets === 1 ? json(200, { connectors: [{ ...weather, status: "connecting" }] }) : (new Promise<Response>((r) => { release = r; }) as unknown as Response)),
  });
  const settle = manualSettle();
  mount(d, { scheduleSettle: settle.schedule });
  await waitFor(() => settle.queue.length === 1);
  settle.runNext();
  await waitFor(() => gets === 2);
  panel?.destroy();
  panel = undefined;
  release(json(200, { connectors: [{ ...weather, status: "connecting" }] }));
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  expect(settle.queue).toHaveLength(0);
});

test("a failed PATCH after a settle re-list keeps the row and summary as last listed", async () => {
  const d = fakeDaemon({ "PATCH /connectors/weather": () => json(400, { error: "bad_body" }) });
  const settle = manualSettle();
  d.state.connectors = [{ ...weather, status: "connecting" }];
  const el = mount(d, { scheduleSettle: settle.schedule });
  await waitFor(() => settle.queue.length === 1);
  const box = q<HTMLInputElement>(el, ".cx-enable");
  d.state.connectors = [weather];
  settle.runNext();
  await waitFor(() => el.querySelector('.cx-connector[data-status="ready"]') !== null);
  const staleBox = box;
  expect(staleBox.isConnected).toBe(false);
  const fresh = q<HTMLInputElement>(el, ".cx-enable");
  fresh.checked = false;
  change(fresh);
  await waitFor(() => d.reqs.some((r) => r.method === "PATCH") && q<HTMLElement>(el, ".cx-status").dataset.kind === "error");
  expect(el.querySelector('.cx-connector[data-status="ready"]')).not.toBeNull();
  expect(q(el, ".cx-summary").textContent).toBe("");
});

test("a failed re-list clears the summary with the list", async () => {
  let fail = false;
  const d = fakeDaemon({ "GET /connectors": () => (fail ? json(500, { error: "x" }) : json(200, { connectors: [{ ...weather, status: "needs_auth" }] })) });
  const el = mount(d);
  await waitFor(() => q(el, ".cx-summary").textContent === "1 needs sign-in");
  fail = true;
  await panel!.refresh();
  expect(q(el, ".cx-summary").textContent).toBe("");
  expect(el.querySelectorAll(".cx-connector").length).toBe(0);
});

test("Confirm delete stays when the list is read again; a press elsewhere takes it back and the list follows", async () => {
  const d = fakeDaemon();
  const el = mount(d);
  await waitFor(() => el.querySelectorAll(".cx-connector").length === 2);
  const del = (): HTMLButtonElement => q(el, '.cx-connector[data-id="files"] .cx-delete');
  del().click();
  d.state.connectors = [{ ...weather, name: "Storms" }, files];
  await panel!.refresh();
  expect([del().textContent, el.textContent!.includes("Storms")]).toEqual(["Confirm delete", false]);
  for (const type of ["pointerdown", "pointerup"]) q(el, ".cx-title").dispatchEvent(new window.Event(type, { bubbles: true }));
  await waitFor(() => el.textContent!.includes("Storms"));
  expect(del().textContent).toBe("Delete");
});
