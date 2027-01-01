import { afterEach, expect, test } from "bun:test";
import { NOTHING_HERE, type MacUse } from "./mac-row.js";
import { A, DEFAULT, LOCAL, routerView } from "./my-models.test-util.js";
import type { Known } from "./one-key.js";
import { LARK } from "./one-key.test-util.js";
import { NOTHING_KNOWN, type KeyTrouble } from "./remote-models.js";
import { whatItGets } from "./service-offer.js";
import { createConnectList, createServicesList, type ServicesList } from "./services-list.js";
import type { SettingsView } from "./types.js";

const host = document.createElement("div");
afterEach(() => host.remove());

let went: string[];
let mac: MacUse;
let troubles: Record<string, KeyTrouble["kind"]>;
const deps = {
  known: (view: SettingsView): Known => ({ view, services: [LARK], models: null }),
  hasServices: () => true,
  stateOf: () => NOTHING_KNOWN,
  open: (page: string, item?: { id: string; label: string }): void => { went.push([page, item?.id, item?.label].filter((t) => t !== undefined).join(" ")); },
};

const withChatKey = (view: SettingsView): SettingsView => {
  view.status.keys.push({ name: "OPENAI", label: "OpenAI", provider: "openai", setCommand: "", state: "missing" });
  return view;
};
const chosen = (): SettingsView => withChatKey(routerView({ models: { brain: A, fast: null, memory: null }, myModels: [{ ref: A, name: "A" }, { ref: LOCAL, name: "Local" }] }));

function show(view: SettingsView = chosen()): ServicesList {
  went = [];
  mac = NOTHING_HERE;
  troubles = {};
  const list = createServicesList({ ...deps, mac: () => mac, troubleOf: (provider) => troubles[provider] });
  document.body.append(host);
  host.replaceChildren(list.draw(view));
  return list;
}

const doors = (): HTMLButtonElement[] => [...host.querySelectorAll<HTMLButtonElement>("[data-item]")];
const said = (): (string | null | undefined)[][] => doors().map((d) => [d.querySelector(".ds-press-title")?.textContent, d.querySelector(".ds-press-sub")?.textContent]);
const warned = (): (string | undefined)[] => doors().filter((d) => d.querySelector('.ds-status[data-kind="warn"]') !== null).map((d) => d.dataset["service"]);

test("one list: every connected service once, with what it does now, and this Mac last; a press opens its own page", () => {
  show();
  expect(said()).toEqual([["Claude", "Connected, not used now"], ["Router", "Thinks"], ["On this Mac", "Free and private. No key needed"]]);
  expect(host.querySelectorAll("input, code").length).toBe(0);
  for (const door of doors()) door.click();
  expect(went).toEqual(["service anthropic Claude", "service compat:router Router", "service local On this Mac"]);
});

test("a service with something wrong says what in its row, as a warning; the others do not", () => {
  const view = chosen();
  const list = show(view);
  expect(warned()).toEqual([]);
  troubles = { anthropic: "key_refused" };
  list.refresh();
  expect([said()[0], warned()]).toEqual([["Claude", "Key refused"], ["Claude"]]);
  troubles = { anthropic: "no_credit" };
  list.refresh();
  expect(said()[0]).toEqual(["Claude", "No credit"]);
  view.status.keys[0]!.state = "denied";
  list.refresh();
  expect([said()[0], warned()]).toEqual([["Claude", "Keychain denied access"], ["Claude"]]);
});

test("this Mac says what its models take, also after they changed", () => {
  const list = show();
  mac = { ...NOTHING_HERE, bytes: 3.2e9 };
  list.refresh();
  expect(said().at(-1)).toEqual(["On this Mac", "Downloaded models take 3.2 GB"]);
  mac = { ...NOTHING_HERE, downloading: true };
  list.refresh();
  expect(said().at(-1)).toEqual(["On this Mac", "Downloading a model"]);
});

test("a repaint with nothing new leaves the rows as they are", () => {
  const list = show();
  const before = doors();
  before[1]!.focus();
  list.draw(chosen());
  list.refresh();
  expect(doors().every((d, i) => d === before[i])).toBe(true);
  expect(document.activeElement === before[1]).toBe(true);
});

test("Connect a service stays under the pointer when a row under it changes", () => {
  const list = show();
  const button = host.querySelector<HTMLButtonElement>('[data-action="connect"]')!;
  button.focus();
  mac = { ...NOTHING_HERE, bytes: 3.2e9 };
  list.refresh();
  expect(said().at(-1)?.[1]).toBe("Downloaded models take 3.2 GB");
  expect(host.querySelector('[data-action="connect"]') === button).toBe(true);
  expect(document.activeElement === button).toBe(true);
});

test("the services to connect are drawn again only when they changed", () => {
  const draw = createConnectList(deps);
  const [first] = draw(chosen());
  expect(draw(chosen())[0] === first).toBe(true);
  const signIn = chosen();
  signIn.catalog.providers = signIn.catalog.providers.map((p) => (p.connection === "sign-in" ? { ...p, comingSoon: false } : p));
  expect(draw(signIn)[0]?.textContent).toContain("Subscription or API key");
});

test("every server added by hand is listed and opens its page, also one on this Mac that nothing uses; a server of a service or of this Mac is not", () => {
  const view = routerView();
  view.settings.endpoints = { ...view.settings.endpoints, mine: { baseUrl: "http://127.0.0.1:9000/v1", profile: "generic" }, idle: { baseUrl: "http://127.0.0.1:9001/v1", profile: "generic" } };
  const own = A.replace("@router", "@mine");
  view.settings.models = { brain: own, fast: null, memory: null };
  view.settings.myModels = [{ ref: own, name: "Own" }];
  show(view);
  expect(said().slice(0, -1)).toEqual([["Claude", "Connected, not used now"], ["Router", "Connected, not used now"], ["mine", "Thinks"], ["idle", "Not used now"]]);
  for (const door of doors().slice(2, 4)) door.click();
  expect(went).toEqual(["service compat:mine mine", "service compat:idle idle"]);
});

test("a server by hand with the name of a service but another address has its own page, so it can be renamed", () => {
  const view = routerView();
  view.settings.endpoints = { router: { baseUrl: "http://127.0.0.1:9000/v1", profile: "generic" } };
  show(view);
  doors().find((d) => d.dataset["item"] === "server router")!.click();
  expect(went).toEqual(["service server router router"]);
});

test("Your own server is always the last row of Connect a service: the first one has its form, then another can be added", () => {
  const last = (view: SettingsView): (string | null | undefined)[] => {
    show();
    host.replaceChildren(...createConnectList(deps)(view));
    const row = host.querySelector<HTMLButtonElement>('[data-setting="servers"]')!;
    row.click();
    return [row.querySelector(".ds-press-sub")?.textContent, went[0]];
  };
  expect(last(chosen())).toEqual(["Any OpenAI-compatible server", "service custom Your own server"]);
  const view = chosen();
  view.settings.endpoints = { ...view.settings.endpoints, custom: { baseUrl: "http://127.0.0.1:9000/v1", profile: "generic" } };
  expect(last(view)).toEqual(["Add another one", "service new-server Add your own server"]);
});

test("Connect a service is a page: it lists only what is not connected, whatever it does, and says ChatGPT takes an API key while signing in does not work", () => {
  show();
  host.querySelector<HTMLButtonElement>('[data-action="connect"]')!.click();
  expect(went).toEqual(["connect"]);
  const groups = (view: SettingsView): (string | null | undefined)[][] => {
    host.replaceChildren(...createConnectList(deps)(view));
    return [...host.children].map((c) => [c.querySelector("h2")?.textContent, ...[...c.querySelectorAll("button")].map((b) => `${b.querySelector(".ds-press-title")?.textContent}: ${b.querySelector(".ds-press-sub")?.textContent}`)]);
  };
  expect(groups(chosen())).toStrictEqual([
    [undefined, "ChatGPT: API key", "Larkspur: Listens and speaks", "Your own server: Any OpenAI-compatible server"],
  ]);
  const signIn = chosen();
  signIn.catalog.providers = signIn.catalog.providers.map((p) => (p.connection === "sign-in" ? { ...p, comingSoon: false } : p));
  expect(groups(signIn)[0]?.[1]).toBe("ChatGPT: Subscription or API key");
});

test("each service to connect opens its page; the ones only for voice too", () => {
  show();
  host.replaceChildren(...createConnectList(deps)(withChatKey(routerView({}, "missing"))));
  for (const b of host.querySelectorAll("button")) b.click();
  expect(went).toEqual(["service openai ChatGPT", "service compat:router Router", "service speech:lark Larkspur", "service custom Your own server"]);
});

test("a service only for voice stands in the same lists: to connect until it is, then with what it does and its data badge", () => {
  const badge = (id: string): string | undefined => host.querySelector(`[data-item="${id}"] .ds-badge`)?.textContent;
  const brief = { badge: "Not private", line: "People may read it", points: [] };
  const own = { ...LARK, id: "custom", label: "My voices", custom: true as const };
  const known = (view: SettingsView): Known => ({ view, services: [{ ...LARK, terms: { ...LARK.terms!, brief } }, own], models: null });
  const view = chosen();
  const toConnect = (): string[] => {
    host.replaceChildren(...createConnectList({ ...deps, known })(view));
    return doors().map((d) => d.dataset["item"] ?? "");
  };
  show(view);
  expect([toConnect(), badge("speech:lark"), badge("speech:custom")]).toStrictEqual([["openai", "speech:lark", "speech:custom", "custom"], "Not private", undefined]);
  view.settings.voice = { ...view.settings.voice, enabled: true, mode: "cloud", cloud: { services: ["lark", "gone"], hear: { service: "lark" } } };
  expect(toConnect()).not.toContain("speech:lark");
  const list = createServicesList({ ...deps, known, mac: () => NOTHING_HERE, troubleOf: () => undefined });
  host.replaceChildren(list.draw(view));
  expect(said().slice(2)).toEqual([["Larkspur", "Listens"], ["gone", "Not in this Engine version"], ["On this Mac", "Free and private. No key needed"]]);
  expect([badge("speech:lark"), host.querySelectorAll("button button, .card-body button:not(.ds-press)").length]).toEqual(["Not private", 0]);
  for (const door of doors().slice(2, 4)) door.click();
  expect(went).toEqual(["service speech:lark Larkspur", "service speech:gone gone"]);
});

test("a service whose model only does tasks says so in its row and in What is sent; one that is off for tasks is not used", () => {
  const view = chosen();
  view.settings.myModels!.push({ ref: DEFAULT, name: "Sonnet" });
  show(view);
  expect(said()[0]).toEqual(["Claude", "Does tasks"]);
  const sent = (v: SettingsView): string[] => whatItGets(deps.known(v), "anthropic", () => undefined).facts.filter((f) => ["Now", "When it does tasks"].includes(f.title)).map((f) => f.text);
  expect(sent(view)).toEqual(["The background tasks it does, with all they read.", "The task and everything it reads go to Claude."]);
  view.settings.myModels!.at(-1)!.tasks = false;
  show(view);
  expect([said()[0]?.[1], sent(view)[0]]).toEqual(["Connected, not used now", "Nothing now. Engine does not use this service."]);
});
