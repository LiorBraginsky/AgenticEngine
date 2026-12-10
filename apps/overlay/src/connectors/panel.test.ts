/**
 * Connectors panel — DOM tests (happy-dom) against a scripted fake daemon (fetchFn).
 */
import { test, expect, afterEach } from "bun:test";
import { mountConnectorsPanel, parseArgLines, type ConnectorsPanel } from "./panel.js";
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

/** A fake daemon: GET /connectors returns `state.connectors`; other routes via `routes`. */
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

function mount(daemon: ReturnType<typeof fakeDaemon>): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  panel = mountConnectorsPanel(el, { api: daemon.api });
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
  expect(q(w, ".cx-state").textContent).toBe("Ready");
  expect(q(w, ".cx-transport").textContent).toBe("https://mcp.example.com/mcp");
  expect(q<HTMLInputElement>(w, ".cx-enable").checked).toBe(true);
  expect(q<HTMLSelectElement>(w, '.cx-tool[data-tool="forecast"] .cx-policy').value).toBe("auto");
  expect(q<HTMLSelectElement>(w, '.cx-tool[data-tool="set_alert"] .cx-policy').value).toBe("ask");
  expect(q(w, '.cx-tool[data-tool="forecast"]').textContent).toContain("read-only");
  const f = q<HTMLElement>(el, '.cx-connector[data-id="files"]');
  expect(q(f, ".cx-transport").textContent).toBe("npx -y server-fs");
  expect(q(f, ".cx-source").textContent).toBe("from Claude Desktop");
  expect(f.querySelector(".cx-signin")).not.toBeNull();
  expect(w.querySelector(".cx-signin")).toBeNull();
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
  await waitFor(() => q(el, '.cx-connector[data-id="weather"] .cx-state').textContent === "Disabled");
  expect(d.reqs.find((r) => r.method === "PATCH")).toEqual({ method: "PATCH", path: "/connectors/weather", body: { enabled: false } });
  const row = q<HTMLElement>(el, '.cx-connector[data-id="weather"]');
  expect(q<HTMLInputElement>(row, ".cx-enable").checked).toBe(false);
  expect(q<HTMLInputElement>(row, ".cx-enable").disabled).toBe(false);
  expect(el.querySelectorAll(".cx-connector").length).toBe(2);
  expect(d.reqs.filter((r) => r.method === "GET")).toHaveLength(1);
});

test("changing a tool's policy sends PATCH {tools: {name: policy}}", async () => {
  const d = fakeDaemon({ "PATCH /connectors/weather": () => json(200, { connector: weather }) });
  const el = mount(d);
  await waitFor(() => el.querySelector('.cx-tool[data-tool="set_alert"]') !== null);
  const sel = q<HTMLSelectElement>(el, '.cx-tool[data-tool="set_alert"] .cx-policy');
  sel.value = "off";
  change(sel);
  await waitFor(() => d.reqs.some((r) => r.method === "PATCH"));
  expect(d.reqs.find((r) => r.method === "PATCH")!.body).toEqual({ tools: { set_alert: "off" } });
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
  // The row is re-rendered as it was: the toggle shows the daemon's (unchanged) state again.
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

// ── Catalog ───────────────────────────────────────────────────────────────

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

/** A fake daemon that also serves the catalog; `added` marks entries as added (by connector id). */
function catalogDaemon(routes: Record<string, (r: Req) => Response> = {}) {
  const added: Record<string, string> = {};
  const d = fakeDaemon({
    "GET /connectors/catalog": () => json(200, { catalog: [catGithub, catFiles, catBrave, catTime].map((e) => ({ ...e, added_id: added[e.id] ?? null })) }),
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
  // A docs link that is not https gets no button at all.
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
  // The key never shows up as text anywhere in the panel.
  expect(el.textContent).not.toContain("sk-ant-test-brave");
});

test("catalog: an engine without the catalog route says so", async () => {
  const d = fakeDaemon();
  const el = mount(d);
  await waitFor(() => el.querySelectorAll(".cx-connector").length === 2);
  q<HTMLButtonElement>(el, ".cx-catalog-open").click();
  await waitFor(() => el.querySelector(".cx-catalog-list .cx-empty") !== null);
  expect(q(el, ".cx-catalog-list .cx-empty").textContent).toBe("The catalog is not available from this engine.");
});
