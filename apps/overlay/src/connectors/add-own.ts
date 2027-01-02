import { background } from "../lifecycle/background.js";
import { field, h, setting } from "../settings/dom.js";
import { button, checkRow, textArea, textField } from "../ui/index.js";
import type { OwnWay } from "./add.js";
import { DESKTOP_APP, isHttpUrl, type ConnectorView, type ImportCandidate, type NewConnector } from "./connectors-api.js";
import { drawn, saidLine } from "./drawn.js";
import type { View } from "./list.js";
import type { ConnectorStore } from "./store.js";
import { addressText, parseArgLines } from "./words.js";

const PLACE = "connectors/add-own";

export interface AddOwnDeps {
  store: ConnectorStore;
  onAdded(c: ConnectorView): void;
  onBrought(count: number, left: string): void;
}

export interface AddOwnView extends View {
  show(way: OwnWay): void;
  leave(): void;
}

const plain = { autocomplete: "off", spellcheck: "false" } as const;

export function mountAddOwnPage(host: HTMLElement, { store, onAdded, onBrought }: AddOwnDeps): AddOwnView {
  const said = saidLine(store);
  const body = setting("add-connector", h("div", { className: "cx-one" }));
  host.append(said.el, body);
  let shown: OwnWay | undefined;

  function form(rows: readonly HTMLElement[], read: () => NewConnector | string): HTMLElement {
    const press = button("Add", { kind: "connect", attrs: { name: "add-own", type: "submit" } });
    const box = h("form", { className: "cx-form" }, [...rows, h("div", {}, [press])]);
    const add = async (given: NewConnector): Promise<void> => {
      const way = shown;
      press.disabled = true;
      const c = await store.add(given).finally(() => { press.disabled = false; });
      if (c !== undefined && shown === way) onAdded(c);
    };
    box.addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (press.disabled) return;
      const given = read();
      if (typeof given === "string") store.say(given, true);
      else background(add(given), PLACE);
    });
    return box;
  }

  function byAddress(): HTMLElement {
    const name = textField({ value: "", name: "own-name", attrs: plain });
    const url = textField({ value: "", name: "own-address", type: "url", placeholder: "https://example.com/mcp", attrs: plain });
    return form([field("Name", name, "How you will call it", true), field("Address", url, "Starts with https://", true)], () => {
      if (name.value.trim() === "") return "Give the connector a name.";
      if (!isHttpUrl(url.value.trim(), { httpsOnly: true })) return "The address must start with https://";
      return { name: name.value.trim(), transport: { type: "http", url: url.value.trim() } };
    });
  }

  function byCommand(): HTMLElement {
    const name = textField({ value: "", name: "own-name", attrs: plain });
    const command = textField({ value: "", name: "own-command", placeholder: "npx", attrs: plain });
    const args = textArea({ value: "", rows: 3 });
    args.name = "own-arguments";
    args.placeholder = "-y\n@modelcontextprotocol/server-filesystem\n/Users/you/Documents";
    return form([field("Name", name, "How you will call it", true), field("Command", command, "The program Engine starts", true), field("Arguments", args, "One on each line", true)], () => {
      if (name.value.trim() === "") return "Give the connector a name.";
      if (command.value.trim() === "") return "Enter the command that starts the server.";
      return { name: name.value.trim(), transport: { type: "stdio", command: command.value.trim(), args: parseArgLines(args.value) } };
    });
  }

  function found(candidates: readonly ImportCandidate[]): readonly HTMLElement[] {
    if (candidates.length === 0) return [h("p", { className: "cx-none", text: `No connectors were found in ${DESKTOP_APP}.` })];
    const chosen = new Set(candidates.filter((c) => !c.exists).map((c) => c.name));
    const rows = candidates.map((c) => {
      const keys = c.secret_keys.length === 0 ? "" : ` Its keys (${c.secret_keys.join(", ")}) go to the macOS Keychain, not to a file.`;
      return checkRow({
        title: c.name, sub: c.exists ? "Already added" : `${addressText(c.transport)}${keys === "" ? "" : `.${keys}`}`,
        checked: chosen.has(c.name), disabled: c.exists, attrs: { "data-name": c.name },
        onChange: (on) => void (on ? chosen.add(c.name) : chosen.delete(c.name)),
      });
    });
    const press = button("Copy", { kind: "connect", attrs: { name: "copy-connectors" }, onClick: () => background(bring([...chosen]), PLACE) });
    const bring = async (names: string[]): Promise<void> => {
      if (names.length === 0) return store.say("Choose at least one connector.", true);
      press.disabled = true;
      const done = await store.bring(names).finally(() => { press.disabled = false; });
      if (done === undefined || shown !== "desktop") return;
      const left = done.skipped.length === 0 ? "" : `Not copied: ${done.skipped.join(", ")}.`;
      if (done.imported.length > 0) onBrought(done.imported.length, left);
      else store.say(`${left} The name is taken, or the connector could not be added.`.trim(), true);
    };
    return [h("div", {}, rows), h("p", { className: "cx-none", text: "They come turned off. You turn on the ones you want." }), h("div", {}, [press])];
  }

  async function look(isAgain = false): Promise<void> {
    body.replaceChildren(h("p", { className: "cx-none", text: `Looking in ${DESKTOP_APP}…`, attrs: { role: "status" } }));
    const candidates = await store.preview();
    if (shown !== "desktop") return;
    body.replaceChildren(...(candidates === undefined ? [h("div", {}, [button("Look again", { attrs: { name: "look-again" }, onClick: () => { store.hush(); background(look(true), PLACE); } })])] : found(candidates)));
    if (isAgain && document.activeElement === document.body) body.querySelector("button")?.focus({ preventScroll: true });
  }

  const view = drawn(store, host, said.show);
  return {
    show(way) {
      if (way === shown) return;
      shown = way;
      body.replaceChildren(...(way === "address" ? [byAddress()] : way === "command" ? [byCommand()] : []));
      if (way === "desktop") background(look(), PLACE);
      view.now();
    },
    leave() {
      shown = undefined;
      body.replaceChildren();
    },
    stop: view.stop,
  };
}
