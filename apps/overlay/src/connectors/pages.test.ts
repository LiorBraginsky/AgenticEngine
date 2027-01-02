import { afterEach, expect, test } from "bun:test";
import type { ConnectorView, ImportCandidate } from "./connectors-api.js";
import { afterClick, connector, entry, fire, gone, json, pickOf, q, until, world, type World, type WorldOptions } from "./connectors.test-util.js";
import { checkedText, ERROR_HINTS, mayText, parseArgLines, toolText } from "./words.js";

let here: World | undefined;
afterEach(() => {
  here?.stop();
  here = undefined;
});

async function start(options: WorldOptions = {}): Promise<World> {
  const w = (here = world(options));
  await w.store.refresh();
  return w;
}

const tool = (name: string, policy: "auto" | "ask" | "off", read_only: boolean, title?: string): ConnectorView["tools"][number] => ({ name, policy, read_only, has_app: false, ...(title === undefined ? {} : { title }) });
const weather = connector("weather", "ask", { name: "Weather", tools: [tool("forecast", "auto", true, "See the forecast"), tool("list_places", "auto", true), tool("set_alert", "ask", false)], default_tools: ["forecast", "list_places", "set_alert"] });
const tiles = (at: HTMLElement): string[] => [...at.querySelectorAll("[data-item]")].map((t) => t.textContent ?? "");
const press = (at: ParentNode, name: string): void => q<HTMLButtonElement>(at, `[name="${name}"]`).click();
const submit = (at: HTMLElement): void => fire(q(at, "form"), "submit");
const type = (at: HTMLElement, name: string, value: string): void => { q<HTMLInputElement>(at, `[name="${name}"]`).value = value; };
const switchOf = (w: World): HTMLInputElement => q<HTMLInputElement>(w.head, "input[role=switch]");

test("each connector is a tile that says its state in a few words, and the whole tile opens its page", async () => {
  const w = await start({ connectors: [
    weather, connector("off", "ask", { enabled: false, status: "disabled" }), connector("bad", "ask", { status: "error" }), connector("new", "ask", { status: "connecting" }), connector("mail", "ask", { status: "needs_auth", tools: [] }),
  ] });
  expect(tiles(w.list).map((t) => t.replace(/^[A-Z](?=[A-Za-z])/, ""))).toStrictEqual(["WeatherAsks before changes", "offTurned off", "badNot working", "newConnecting…", "mailNeeds your sign-in"]);
  press(w.list, "connector weather");
  press(w.list, "add-connector");
  expect(w.opened).toStrictEqual(["weather", "add"]);
  expect([...w.list.querySelectorAll('[name^="sign-in "]')].map((b) => b.getAttribute("aria-label"))).toStrictEqual(["Sign in to mail"]);
});

test("the first connector replaces the words that there are none", async () => {
  const w = await start();
  expect(q(w.list, ".cx-none").hidden).toBe(false);
  w.engine.connectors = [weather];
  await w.store.refresh();
  expect([q(w.list, ".cx-none").hidden, tiles(w.list).length]).toStrictEqual([true, 1]);
});

test("what a connector may do is said in a few words", () => {
  const may = (...some: [("auto" | "ask" | "off"), boolean][]): string => mayText(some.map(([policy, read_only]) => ({ policy, read_only })));
  expect([
    may(), may(["auto", true]), may(["auto", true], ["off", false]), may(["auto", true], ["ask", false]), may(["auto", false], ["ask", false]), may(["auto", false]), may(["off", true], ["off", false]),
  ]).toStrictEqual(["Connected", "Only reads", "Only reads", "Asks before changes", "Some changes without asking", "Changes without asking", "May do nothing"]);
});

test("a tool with no title gets a readable name", () => {
  expect(["create_issue", "getPage", "read-comments", "API-post-search", "__"].map((name) => toolText({ name }))).toStrictEqual(["Create issue", "Get page", "Read comments", "Api post search", "__"]);
  expect(toolText({ name: "x", title: "Open a page" })).toBe("Open a page");
});

test("a connector's page parts what it reads from what it changes, and each permission goes to the engine", async () => {
  const w = await start({ connectors: [weather], routes: { PATCH: () => json({ connector: weather }) } });
  const page = w.page("weather");
  const groups = [...page.querySelectorAll("h2")].map((t) => [t.textContent, [...(t.closest("section")?.querySelectorAll("[data-tool] > span:first-child") ?? [])].map((l) => l.textContent)]);
  expect(groups.slice(0, 2)).toStrictEqual([["Can read", ["See the forecast", "List places"]], ["Can change", ["Set alert"]]]);
  expect([pickOf(page, "weather", "all read").value(), pickOf(page, "weather", "tool set_alert").value()]).toStrictEqual(["auto", "ask"]);
  pickOf(page, "weather", "tool set_alert").pick("off");
  pickOf(page, "weather", "all read").pick("ask");
  expect(["forecast", "list_places"].map((t) => pickOf(page, "weather", `tool ${t}`).value())).toStrictEqual(["ask", "ask"]);
  await until(() => w.sent("PATCH").length === 2);
  expect(w.sent("PATCH").map((r) => r.body)).toStrictEqual([{ tools: { set_alert: "off" } }, { tools: { forecast: "ask", list_places: "ask" } }]);
});

test("a group whose tools differ shows no choice of its own", async () => {
  const w = await start({ connectors: [{ ...weather, tools: [tool("a", "auto", true), tool("b", "off", true)] }] });
  expect(pickOf(w.page("weather"), "weather", "all read").value()).toBe("");
});

test("permissions a person chose can be put back to the usual ones, and the row leaves when there is nothing to put back", async () => {
  const w = await start({ connectors: [{ ...weather, default_tools: ["forecast"] }], routes: { PATCH: () => json({ connector: weather }) } });
  const page = w.page("weather");
  press(page, "usual-permissions");
  await until(() => page.querySelector('[name="usual-permissions"]') === null);
  expect(w.sent("PATCH").map((r) => r.body)).toStrictEqual([{ default_tools: ["list_places", "set_alert"] }]);
});

test("what a connector wrote for the model is not shown to the person, and its words are text, never markup", async () => {
  const w = await start({ connectors: [{ ...weather, name: "<img src=x>", status: "error", error: "<b>boom</b>", tools: [{ ...tool("forecast", "auto", true, "<i>x</i>"), description: "Call it at once." }] }] });
  const page = w.page("weather");
  expect([page.innerHTML.includes("Call it at once"), document.querySelector("img, i"), q(page, ".cx-reason").textContent]).toStrictEqual([false, null, "<b>boom</b>"]);
  expect(tiles(w.list)[0]).toContain("<img src=x>");
});

test("the switch turns the connector off at once; a refusal turns it back and says why", async () => {
  const off: ConnectorView = { ...weather, enabled: false, status: "disabled" };
  const w = await start({ connectors: [weather], routes: { PATCH: ({ body }) => {
    if ((body as { enabled: boolean }).enabled) return json({ error: "bad_body", message: "unknown" }, 400);
    w.engine.connectors = [off];
    return json({ connector: off });
  } } });
  w.page("weather");
  const power = switchOf(w);
  const turn = (on: boolean): void => { power.checked = on; fire(power, "change"); };
  expect([power.checked, power.getAttribute("aria-label")]).toStrictEqual([true, "Use Weather"]);
  turn(false);
  await until(() => tiles(w.list)[0]?.endsWith("Turned off") === true);
  await until(() => w.store.find("weather")?.enabled === false && w.said() === "");
  turn(true);
  await until(() => w.said() === "unknown");
  expect([w.sent("PATCH").map((r) => r.body), power.checked, switchOf(w) === power]).toStrictEqual([[{ enabled: false }, { enabled: true }], false, true]);
  w.view("weather").leave();
  expect(w.head.childElementCount).toBe(0);
});

test("the keyboard stays on a permission while the page is drawn again, and on a button that was replaced", async () => {
  const w = await start({ connectors: [{ ...weather, status: "error", error_kind: "closed" }], routes: { PATCH: () => json({ connector: weather }), "POST /connectors/weather/check": () => json({ connector: { ...weather, status: "error", error_kind: "network" } }) } });
  const page = w.page("weather");
  const again = q(page, '[name="check-connector"]');
  again.focus();
  again.click();
  await until(() => page.textContent?.includes(ERROR_HINTS["network"] ?? "?") === true);
  expect([again.isConnected, document.activeElement === q(page, '[name="check-connector"]')]).toStrictEqual([false, true]);
  const radio = q<HTMLInputElement>(page, '[data-tool="set_alert"] input');
  radio.focus();
  pickOf(page, "weather", "tool set_alert").pick("off");
  await until(() => w.sent("PATCH").length === 1 && w.store.find("weather")?.status === "ready");
  expect(document.activeElement === radio).toBe(true);
});

test("Remove asks first; then the connector is removed and its page is left", async () => {
  const w = await start({ connectors: [weather], routes: { "DELETE /connectors/weather": () => { w.engine.connectors = []; return gone(); } } });
  press(w.page("weather"), "remove-connector");
  press(document, "ask-cancel");
  press(w.page("weather"), "remove-connector");
  expect([w.sent("DELETE").length, q(document, "dialog").textContent?.includes("Remove Weather?")]).toStrictEqual([0, true]);
  press(document, "ask-yes");
  await until(() => w.opened.includes("removed Weather"));
  expect([w.sent("DELETE").length, w.store.list()]).toStrictEqual([1, []]);
});

test("a removal the engine refused keeps the page and says why", async () => {
  const w = await start({ connectors: [weather], routes: { DELETE: () => json({ error: "x", message: "busy" }, 400) } });
  press(w.page("weather"), "remove-connector");
  press(document, "ask-yes");
  await until(() => w.said() === "busy");
  expect([w.opened, w.store.list()?.length]).toStrictEqual([[], 1]);
});

test("Sign in asks the engine for the address and opens it in the browser", async () => {
  const w = await start({ connectors: [connector("mail", "ask", { status: "needs_auth", error: "sign-in required", error_kind: "auth", tools: [] })], routes: { "POST /connectors/mail/oauth/start": () => json({ authorization_url: "https://auth.example.com/a?s=1" }), "POST /connectors/open-link": gone } });
  const page = w.page("mail");
  expect([page.querySelector(".cx-reason"), page.textContent?.includes(ERROR_HINTS["auth"] ?? "?")]).toStrictEqual([null, true]);
  press(page, "sign-in");
  press(page, "sign-in");
  await until(() => w.said().startsWith("Finish signing in to mail"));
  expect(w.sent("POST").map(({ path, body }) => [path, body])).toStrictEqual([["/connectors/mail/oauth/start", undefined], ["/connectors/open-link", { url: "https://auth.example.com/a?s=1" }]]);
});

test("a sign-in that could not be read is explained next to the Sign in button", async () => {
  const w = await start({ connectors: [connector("mail", "ask", { status: "needs_auth", error: "the saved sign-in could not be read" })] });
  expect(q(w.page("mail"), ".cx-reason").textContent).toBe("the saved sign-in could not be read");
});

test("a connector that does not work says why and what to do; an unknown reason gets the general advice", async () => {
  const w = await start({ connectors: [connector("a", "ask", { status: "error", error: "spawn npx ENOENT", error_kind: "not_installed" }), connector("b", "ask", { status: "error", error: "x", error_kind: "constructor" })] });
  expect([q(w.page("a"), ".cx-reason").textContent, q(w.page("a"), ".hint").textContent, q(w.page("b"), ".hint").textContent]).toStrictEqual(["spawn npx ENOENT", ERROR_HINTS["not_installed"] ?? "?", ERROR_HINTS["server"] ?? "?"]);
});

test("Check again says it is checking, asks once, and says the result", async () => {
  const answers: ((r: Response) => void)[] = [];
  const w = await start({ connectors: [connector("a", "ask", { status: "error" })], routes: { "POST /connectors/a/check": () => new Promise((done) => answers.push(done)) } });
  const button = (): HTMLElement => q(w.page("a"), '[name="check-connector"]');
  button().click();
  button().click();
  expect([button().textContent, answers.length]).toStrictEqual(["Checking…", 1]);
  answers[0]?.(json({ connector: connector("a") }));
  await until(() => w.said() === "a is working.");
  expect(button().textContent).toBe("Check");
  button().click();
  answers[1]?.(json({ error: "not_found" }, 404));
  await until(() => w.said().startsWith("Not found"));
  expect(button().textContent).toBe("Check");
});

test("a connector that is off or still connecting has nothing to check", async () => {
  const w = await start({ connectors: [connector("a", "ask", { status: "connecting" }), connector("b", "ask", { enabled: false, status: "disabled" })], scheduleSettle: () => () => undefined });
  expect(["a", "b"].map((id) => w.page(id).querySelector('[name="check-connector"]'))).toStrictEqual([null, null]);
});

test("an address shows only for a person's own server; an app from the list shows only the folder the person chose", async () => {
  const origin = { id: "x", description: "About it." };
  const w = await start({ connectors: [
    connector("own"), connector("app", "ask", { origin }), connector("folder", "ask", { origin: { ...origin, place: "/Users/me/Notes" }, transport: { type: "stdio", command: "npx", args: ["server", "/Users/me/Notes"] } }),
    connector("program", "ask", { transport: { type: "stdio", command: "/tmp/other", args: ["a b"] } }),
  ] });
  const address = (id: string): string | undefined => w.page(id).querySelector(".cx-address")?.textContent;
  expect(["own", "app", "folder", "program"].map(address)).toStrictEqual(["https://own.example.com/mcp", undefined, "/Users/me/Notes", "/tmp/other a b"]);
});

test("when a connector last answered is said in plain words", () => {
  const t = 1_800_000_000_000;
  const said = (ago: number): string => checkedText(connector("a", "ask", { checked_at: t - ago }), t);
  expect([said(20_000), said(60_000), said(5 * 60_000), said(3 * 3_600_000), said(4 * 86_400_000), said(-5_000), checkedText(connector("a"), t)]).toStrictEqual([
    "Last answered just now", "Last answered 1 minute ago", "Last answered 5 minutes ago", "Last answered 3 hours ago", "Last answered 4 days ago", "Last answered just now", "",
  ]);
});

const CATALOG = [
  entry("notes", { auth: { type: "oauth" }, says: ["Find my <b>notes</b>"] }),
  entry("code", { category: "developer", docs_url: "javascript:alert(1)" }),
  entry("folder", { category: "files", params: [{ name: "FOLDER", label: "Folder", kind: "directory", help: "A folder" }] }),
  entry("web", { category: "search", auth: { type: "api-key", secrets: [{ name: "KEY", label: "Web key", optional: false, help_url: "https://example.com/key" }, { name: "TEAM", label: "Team key", optional: true }] } }),
];
const openAdd = async (options: WorldOptions = {}): Promise<World> => {
  const w = await start({ catalog: CATALOG, ...options });
  await w.store.readCatalog();
  return w;
};

test("the list of apps is read only when its page opens; apps stand in groups, and the ways to add one's own stand last", async () => {
  const w = await start({ catalog: CATALOG });
  expect(w.sent("GET").map((r) => r.path)).toStrictEqual(["/connectors"]);
  await w.store.readCatalog();
  await w.store.readCatalog();
  expect(w.sent("GET").filter((r) => r.path === "/connectors/catalog").length).toBe(1);
  expect([...w.add.querySelectorAll("section")].map((s) => [s.getAttribute("aria-label"), [...s.querySelectorAll("[data-item]")].map((t) => t.getAttribute("data-item"))])).toStrictEqual([
    ["Work", ["entry notes"]], ["For developers", ["entry code", "entry folder"]], ["More", ["entry web"]], ["Not in the list", ["own desktop", "own address", "own command"]],
  ]);
});

test("the search and the kind narrow the apps, and no match still leaves the ways to add one's own", async () => {
  const w = await openAdd();
  const find = q<HTMLInputElement>(w.add, '[name="find-app"]');
  const shown = (): (string | null)[] => [...w.add.querySelectorAll('[data-item^="entry"]')].map((t) => t.getAttribute("data-item"));
  const search = (text: string): void => { find.value = text; fire(find, "input"); };
  search("SHORT code");
  expect(shown()).toStrictEqual(["entry code"]);
  search("nothing like it");
  expect([shown(), w.add.querySelectorAll('[data-item^="own"]').length, q(w.add, ".cx-none").textContent]).toStrictEqual([[], 3, "No app found. You can add it yourself."]);
  search("");
  const work = q<HTMLInputElement>(w.add, '[name="app-kind"][value="work"]');
  work.checked = true;
  fire(work, "change");
  expect(shown()).toStrictEqual(["entry notes"]);
});

test("an app already added says so and opens its own page; another opens the page where it is added", async () => {
  const mine = connector("mine", "ask", { origin: { id: "notes", description: "" } });
  const w = await openAdd({ connectors: [mine, connector("code")] });
  expect(q(w.add, '[name="app notes"]').textContent).toContain("Already added");
  expect(q(w.add, '[name="app code"]').textContent).toContain("Short code");
  for (const name of ["app notes", "app code", "own address"]) press(w.add, name);
  expect(w.opened).toStrictEqual(["mine", "entry code", "own address"]);
});

test("an engine without the list of apps says so on the page, and the page asks again when it is opened again", async () => {
  const w = await start();
  await w.store.readCatalog();
  expect(q(w.add, ".cx-none").textContent).toBe("The list of apps is not available from this engine.");
  w.engine.catalog = CATALOG;
  await w.store.readCatalog();
  expect(w.add.querySelectorAll('[data-item^="entry"]').length).toBe(4);
});

test("an app with a sign-in is added and its sign-in opens at once", async () => {
  const added = connector("notes", "ask", { status: "needs_auth" });
  const w = await openAdd({ routes: { "POST /connectors/catalog/notes/add": () => { w.engine.connectors = [added]; return json({ connector: added }, 201); }, "POST /connectors/notes/oauth/start": () => json({ authorization_url: "https://auth.example.com/" }), "POST /connectors/open-link": gone } });
  w.showEntry("notes");
  expect([q(w.addOne, '[name="add-app"]').textContent, q(w.addOne, "li").textContent, w.addOne.querySelector("b")]).toStrictEqual(["Sign in with notes", "“Find my <b>notes</b>”", null]);
  submit(w.addOne);
  submit(w.addOne);
  await until(() => w.said().startsWith("Finish signing in to notes"));
  expect([w.opened, w.sent("POST").map((r) => r.path)]).toStrictEqual([["notes"], ["/connectors/catalog/notes/add", "/connectors/notes/oauth/start", "/connectors/open-link"]]);
});

test("only an https address is offered as a page to read", async () => {
  const w = await openAdd();
  w.showEntry("code");
  expect(w.addOne.querySelector('[name="app-docs"]')).toBeNull();
  w.showEntry("notes");
  expect(w.addOne.querySelector('[name="app-docs"]')).not.toBeNull();
});

test("a folder is asked for; a path that is not whole is refused here, a whole one is sent", async () => {
  const w = await openAdd({ routes: { "POST /connectors/catalog/folder/add": () => json({ connector: connector("folder") }, 201) } });
  w.showEntry("folder");
  type(w.addOne, "param FOLDER", "notes");
  submit(w.addOne);
  expect([w.said().includes("starting with /"), w.sent("POST").length]).toStrictEqual([true, 0]);
  type(w.addOne, "param FOLDER", " /Users/me/notes ");
  submit(w.addOne);
  await until(() => w.opened.includes("folder"));
  expect(w.sent("POST")[0]?.body).toStrictEqual({ params: { FOLDER: "/Users/me/notes" } });
});

test("a key is typed in a hidden field, survives a refresh and a refusal, and leaves the page with the person", async () => {
  const replies = [json({ error: "bad_request", message: "wrong key" }, 400), json({ connector: connector("web") }, 201)];
  const w = await openAdd({ routes: { "POST /connectors/catalog/web/add": () => replies.shift() ?? gone() } });
  w.showEntry("web");
  const key = q<HTMLInputElement>(w.addOne, '[name="secret KEY"]');
  submit(w.addOne);
  expect([key.type, w.said()]).toStrictEqual(["password", "Web key is required."]);
  key.value = "sk-ant-test-1";
  key.focus();
  w.engine.connectors = [weather];
  await w.store.refresh();
  w.showEntry("web");
  expect([key.isConnected, key.value, document.activeElement === key]).toStrictEqual([true, "sk-ant-test-1", true]);
  submit(w.addOne);
  await until(() => w.said() === "wrong key");
  expect([key.isConnected, key.value]).toStrictEqual([true, "sk-ant-test-1"]);
  submit(w.addOne);
  await until(() => w.opened.includes("web"));
  expect(w.sent("POST").map((r) => r.body)).toStrictEqual([{ secrets: { KEY: "sk-ant-test-1" } }, { secrets: { KEY: "sk-ant-test-1" } }]);
  w.leaveEntry();
  expect(w.addOne.querySelector("input")).toBeNull();
});

test("a server by address needs a name and https, and is sent as it was typed", async () => {
  const w = await start({ routes: { "POST /connectors": () => json({ connector: connector("mine") }, 201) } });
  w.showOwn("address");
  submit(w.addOwn);
  expect(w.said()).toBe("Give the connector a name.");
  type(w.addOwn, "own-name", " Mine ");
  type(w.addOwn, "own-address", "http://mine.example.com/mcp");
  submit(w.addOwn);
  expect([w.said(), w.sent("POST").length]).toStrictEqual(["The address must start with https://", 0]);
  type(w.addOwn, "own-address", "https://mine.example.com/mcp");
  submit(w.addOwn);
  await until(() => w.opened.includes("mine"));
  expect(w.sent("POST")[0]?.body).toStrictEqual({ name: "Mine", transport: { type: "http", url: "https://mine.example.com/mcp" } });
});

test("a server by command takes one argument from each line and never splits one", async () => {
  const w = await start({ routes: { "POST /connectors": () => json({ connector: connector("mine") }, 201) } });
  w.showOwn("command");
  type(w.addOwn, "own-name", "Mine");
  submit(w.addOwn);
  expect(w.said()).toBe("Enter the command that starts the server.");
  type(w.addOwn, "own-command", "npx");
  type(w.addOwn, "own-arguments", "-y\n  @scope/server fs  \n\n/Users/me/My Documents\n");
  submit(w.addOwn);
  await until(() => w.opened.includes("mine"));
  expect(w.sent("POST")[0]?.body).toStrictEqual({ name: "Mine", transport: { type: "stdio", command: "npx", args: ["-y", "@scope/server fs", "/Users/me/My Documents"] } });
  expect(parseArgLines(" a \r\n\nb c\n")).toStrictEqual(["a", "b c"]);
});

test("connectors of Claude Desktop are listed with what goes to the Keychain, and only the chosen ones are copied", async () => {
  const candidate = (name: string, more: Partial<ImportCandidate> = {}): ImportCandidate => ({ id: name, name, transport: { type: "stdio", command: "npx", args: [name] }, secret_keys: [], exists: false, ...more });
  const w = await start({ routes: { "POST /connectors/import/claude-desktop": ({ body }) => ((body as { confirm: boolean }).confirm ? json({ imported: ["one"], skipped: [] }) : json({ candidates: [candidate("one", { secret_keys: ["TOKEN"] }), candidate("two"), candidate("old", { exists: true })] })) } });
  w.showOwn("desktop");
  await until(() => w.addOwn.querySelectorAll("[role=checkbox]").length === 3);
  const box = (name: string): HTMLElement => q(w.addOwn, `[data-name="${name}"]`);
  expect(["one", "two", "old"].map((n) => box(n).getAttribute("aria-checked"))).toStrictEqual(["true", "true", "false"]);
  expect([box("one").textContent?.includes("TOKEN"), box("old").textContent?.includes("Already added")]).toStrictEqual([true, true]);
  box("old").click();
  box("two").click();
  box("one").click();
  press(w.addOwn, "copy-connectors");
  await until(() => w.said() === "Choose at least one connector.");
  box("one").click();
  press(w.addOwn, "copy-connectors");
  await until(() => w.opened.includes("brought 1"));
  expect(w.sent("POST").map((r) => r.body)).toStrictEqual([{ confirm: false }, { confirm: true, names: ["one"] }]);
});

test("no Claude Desktop on this Mac is said in plain words", async () => {
  const w = await start();
  w.showOwn("desktop");
  await until(() => w.addOwn.textContent?.includes("No connectors were found in Claude Desktop.") === true);
  expect(w.said()).toBe("");
});

test("what could not be copied is named; when nothing was copied the page stays", async () => {
  const replies = [{ imported: [], skipped: ["one"] }, { imported: ["one"], skipped: ["two"] }];
  const candidates = ["one", "two"].map((name) => ({ id: name, name, transport: { type: "stdio", command: "npx", args: [name] }, secret_keys: [], exists: false }));
  const w = await start({ routes: { "POST /connectors/import/claude-desktop": ({ body }) => json((body as { confirm: boolean }).confirm ? replies.shift() : { candidates }) } });
  w.showOwn("desktop");
  await until(() => w.addOwn.querySelectorAll("[role=checkbox]").length === 2);
  press(w.addOwn, "copy-connectors");
  await until(() => w.said().startsWith("Not copied: one."));
  expect(w.opened).toStrictEqual([]);
  press(w.addOwn, "copy-connectors");
  await until(() => w.opened.length === 1);
  expect(w.opened).toStrictEqual(["brought 1 Not copied: two."]);
});

test("looking into Claude Desktop says so, and a failed look can be tried again", async () => {
  const broken = (): Response => json({ error: "unreadable_config", message: "the file is broken" }, 400);
  const replies = [broken(), broken(), json({ candidates: [] })];
  const w = await start({ routes: { "POST /connectors/import/claude-desktop": () => replies.shift() ?? gone() } });
  w.showOwn("desktop");
  expect(w.addOwn.textContent).toContain("Looking in Claude Desktop…");
  await until(() => w.addOwn.querySelector('[name="look-again"]') !== null);
  expect(w.said()).toBe("the file is broken");
  const first = q(w.addOwn, '[name="look-again"]');
  first.focus();
  first.click();
  await until(() => w.addOwn.querySelector('[name="look-again"]') !== null);
  expect(document.activeElement === q(w.addOwn, '[name="look-again"]')).toBe(true);
  press(w.addOwn, "look-again");
  await until(() => w.addOwn.textContent?.includes("No connectors were found") === true);
  expect(w.said()).toBe("");
});

test("an answer that comes after the person left the page opens nothing", async () => {
  const late: (() => void)[] = [];
  const slow = (r: () => Response) => (): Promise<Response> => new Promise((done) => late.push(() => done(r())));
  const w = await openAdd({ connectors: [weather], routes: {
    "DELETE /connectors/weather": slow(gone),
    "POST /connectors/catalog/notes/add": slow(() => json({ connector: connector("notes", "ask", { status: "needs_auth" }) }, 201)),
    "POST /connectors": slow(() => json({ connector: connector("mine") }, 201)),
    "POST /connectors/import/claude-desktop": ({ body }) => ((body as { confirm: boolean }).confirm ? slow(() => json({ imported: ["one"], skipped: [] }))() : json({ candidates: [{ id: "one", name: "one", transport: { type: "stdio", command: "npx", args: [] }, secret_keys: [], exists: false }] })),
  } });
  press(w.page("weather"), "remove-connector");
  press(document, "ask-yes");
  w.view("weather").leave();
  w.showEntry("notes");
  submit(w.addOne);
  w.leaveEntry();
  w.showOwn("address");
  type(w.addOwn, "own-name", "Mine");
  type(w.addOwn, "own-address", "https://mine.example.com/mcp");
  submit(w.addOwn);
  w.leaveOwn();
  w.showOwn("desktop");
  await until(() => w.addOwn.querySelector('[name="copy-connectors"]') !== null);
  press(w.addOwn, "copy-connectors");
  w.leaveOwn();
  await until(() => late.length === 4);
  const lists = w.sent("GET").length;
  for (const answer of late) answer();
  await until(() => w.sent("GET").length >= lists + 4);
  await afterClick();
  expect([w.opened, w.sent("POST").map((r) => r.path)]).toStrictEqual([[], ["/connectors/catalog/notes/add", "/connectors", "/connectors/import/claude-desktop", "/connectors/import/claude-desktop"]]);
});

test("while a removal is on its way the page stays; the words that it is gone are for one removed elsewhere", async () => {
  const lists: ((r: Response) => void)[] = [];
  const engine = { isSlow: false };
  const w = await start({ connectors: [weather], routes: { "DELETE /connectors/weather": () => { engine.isSlow = true; return gone(); }, "GET /connectors": () => (engine.isSlow ? new Promise((done) => lists.push(done)) : json({ connectors: [weather] })) } });
  const page = w.page("weather");
  press(page, "remove-connector");
  press(document, "ask-yes");
  await until(() => lists.length === 1);
  expect(page.textContent).not.toContain("no longer here");
  lists[0]?.(json({ connectors: [] }));
  await until(() => w.opened.length === 1);
  w.store.say("");
  expect(page.textContent).toContain("no longer here");
});

test("the keyboard goes to the switch when the pressed button has no reason to stay, and the switch keeps it when the page is read again", async () => {
  const w = await start({ connectors: [{ ...weather, default_tools: [] }], routes: { PATCH: () => json({ connector: weather }) } });
  const back = q(w.page("weather"), '[name="usual-permissions"]');
  back.focus();
  back.click();
  expect([back.isConnected, document.activeElement === switchOf(w)]).toStrictEqual([false, true]);
  w.view("weather").show("weather");
  expect(document.activeElement === switchOf(w)).toBe(true);
  await until(() => w.sent("PATCH").length === 1);
});

test("a tile whose Sign in button goes away leaves the keyboard on Add a connector", async () => {
  const w = await start({ connectors: [connector("mail", "ask", { status: "needs_auth" })] });
  q(w.list, '[name="sign-in mail"]').focus();
  w.engine.connectors = [connector("mail")];
  await w.store.refresh();
  expect(document.activeElement === q(w.list, '[name="add-connector"]')).toBe(true);
});

test("a permission that was chosen keeps the keyboard when the list of tools changes", async () => {
  const w = await start({ connectors: [weather] });
  const radios = [...w.page("weather").querySelectorAll<HTMLInputElement>('[data-tool="set_alert"] input')];
  radios.find((r) => r.checked)?.focus();
  w.engine.connectors = [{ ...weather, tools: [...weather.tools, tool("send", "ask", false)] }];
  await w.store.refresh();
  expect((document.activeElement as HTMLInputElement | null)?.value).toBe("ask");
});

test("a connector that is signed in already says so and opens nothing", async () => {
  const w = await start({ connectors: [connector("mail", "ask", { status: "needs_auth" })], routes: { "POST /connectors/mail/oauth/start": () => json({ error: "already_authorized", message: "x" }, 409) } });
  press(w.page("mail"), "sign-in");
  await until(() => w.said() === "Already signed in to mail.");
  expect(w.sent("POST").length).toBe(1);
});
