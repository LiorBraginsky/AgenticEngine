import { background } from "../lifecycle/background.js";
import { field, h, setting } from "../settings/dom.js";
import { button, sayList, textField } from "../ui/index.js";
import { isHttpUrl, type CatalogAddRequest, type CatalogEntryView, type ConnectorView } from "./connectors-api.js";
import { drawn, saidLine } from "./drawn.js";
import type { OneView } from "./one.js";
import type { ConnectorStore } from "./store.js";

const PLACE = "connectors/add-one";
const KEYCHAIN = "Keys are stored in the macOS Keychain, not in a file.";
const NO_PASSWORD = "Your browser opens. Engine never sees your password.";

export interface AddOneDeps {
  store: ConnectorStore;
  onAdded(c: ConnectorView): void;
}

interface Asked {
  rows: readonly HTMLElement[];
  values(): CatalogAddRequest | string;
}

function asked(e: CatalogEntryView, visit: (url: string) => void): Asked {
  const secrets = e.auth.type === "api-key" ? e.auth.secrets : [];
  const params = e.params.map((p) => ({ p, input: textField({ value: "", name: `param ${p.name}`, placeholder: "/Users/you/folder", attrs: { autocomplete: "off", spellcheck: "false" } }) }));
  const keys = secrets.map((s) => ({ s, input: textField({ value: "", name: `secret ${s.name}`, type: "password", attrs: { autocomplete: "off" } }) }));
  return {
    rows: [
      ...params.map(({ p, input }) => field(p.label, input, p.help, true)),
      ...keys.flatMap(({ s: { label, optional, help_url: help }, input }) => [
        field(optional ? `${label}, if you have one` : label, input, KEYCHAIN, true),
        ...(help !== undefined && isHttpUrl(help, { httpsOnly: true }) ? [h("div", {}, [button("Get a key", { kind: "link", attrs: { name: "get-key" }, onClick: () => visit(help) })])] : []),
      ]),
    ],
    values() {
      const folders = params.map(({ p, input }) => ({ ...p, value: input.value.trim() }));
      const typed = keys.map(({ s, input }) => ({ ...s, value: input.value.trim() }));
      const wrong = folders.find(({ value }) => !value.startsWith("/"));
      if (wrong !== undefined) return `${wrong.label}: enter the full path of a folder, starting with /`;
      const missing = typed.find(({ value, optional }) => value === "" && !optional);
      if (missing !== undefined) return `${missing.label} is required.`;
      return {
        ...(folders.length > 0 ? { params: Object.fromEntries(folders.map(({ name, value }) => [name, value])) } : {}),
        ...(typed.length > 0 ? { secrets: Object.fromEntries(typed.filter(({ value }) => value !== "").map(({ name, value }) => [name, value])) } : {}),
      };
    },
  };
}

export function mountAddOnePage(host: HTMLElement, { store, onAdded }: AddOneDeps): OneView {
  const said = saidLine(store);
  const body = setting("add-connector", h("div", { className: "cx-one" }));
  host.append(said.el, body);
  let id: string | undefined;
  let drawnFor: string | undefined;
  const visit = (url: string): void => background(store.visit(url), PLACE);

  function page(e: CatalogEntryView): readonly (HTMLElement | null)[] {
    const needs = asked(e, visit);
    const isSignIn = e.auth.type === "oauth";
    const press = button(isSignIn ? `Sign in with ${e.name}` : `Add ${e.name}`, { kind: "connect", attrs: { name: "add-app", type: "submit" } });
    const form = h("form", { className: "cx-form" }, [
      ...needs.rows, h("div", {}, [press]), isSignIn ? h("p", { className: "cx-none", text: NO_PASSWORD }) : null,
    ]);
    const add = async (values: CatalogAddRequest): Promise<void> => {
      press.disabled = true;
      const c = await store.addListed(e.id, values).finally(() => { press.disabled = false; });
      if (c === undefined) return;
      if (id === e.id) onAdded(c);
      if (isSignIn) await store.signIn(c.id);
    };
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (press.disabled) return;
      const values = needs.values();
      if (typeof values === "string") store.say(values, true);
      else background(add(values), PLACE);
    });
    return [
      form,
      e.says === undefined || e.says.length === 0 ? null : h("section", { className: "cx-kind", attrs: { "aria-label": "Then you can say" } }, [h("h2", { className: "card-title", text: "Then you can say" }), sayList(e.says)]),
      isHttpUrl(e.docs_url, { httpsOnly: true }) ? h("div", {}, [button("How it works", { kind: "link", tone: "quiet", attrs: { name: "app-docs" }, onClick: () => visit(e.docs_url) })]) : null,
    ];
  }

  const draw = (): void => {
    said.show();
    const entry = id === undefined ? undefined : store.catalog()?.find((e) => e.id === id);
    if (entry === undefined || drawnFor === entry.id) return;
    drawnFor = entry.id;
    body.replaceChildren(...page(entry).filter((p) => p !== null));
  };
  const view = drawn(store, host, draw);

  return {
    show(next) {
      id = next;
      view.now();
    },
    leave() {
      id = undefined;
      drawnFor = undefined;
      body.replaceChildren();
    },
    stop: view.stop,
  };
}
