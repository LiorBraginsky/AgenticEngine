import { background } from "../lifecycle/background.js";
import { button, segments, textField } from "../ui/index.js";
import type { SettingsApiDeps } from "./api.js";
import { field, h, setting } from "./dom.js";
import { isLoopbackUrl } from "./custom-server.js";
import { change } from "./my-models.js";
import { asServerName, serverNameProblem } from "./server-name.js";
import { SERVER_TYPES } from "./sections-models.js";
import type { EndpointProfile, SettingsView } from "./types.js";

const WHAT = "A server on this Mac needs no key and costs nothing. Any other server needs https:// and a key, which you paste next.";

export interface NewServerDeps {
  api: SettingsApiDeps;
  onAdded(name: string, view: SettingsView): void;
}

function addressProblem(baseUrl: string): string | undefined {
  if (!URL.canParse(baseUrl) || !/^https?:/.test(baseUrl)) return "Write the whole address, like http://127.0.0.1:1234/v1.";
  return isLoopbackUrl(baseUrl) || baseUrl.startsWith("https:") ? undefined : "A server that is not on this Mac needs an address with https://.";
}

export function newServerForm({ api, onAdded }: NewServerDeps): HTMLElement {
  const input = (name: string, placeholder: string): HTMLInputElement => textField({ name, value: "", placeholder, attrs: { autocomplete: "off", spellcheck: "false" } });
  const name = input("server-name", "A short name");
  const address = input("server-address", "https://… or http://127.0.0.1:1234/v1");
  let profile: EndpointProfile = "generic";
  const type = segments<EndpointProfile>("Server type", SERVER_TYPES, (v) => { profile = v; }, "server-type");
  type.show(profile);
  const add = button("Add", { kind: "primary", attrs: { name: "server-save" } });
  add.type = "submit";
  const note = h("p", { className: "error", attrs: { role: "status", "data-note": "server" } });
  note.hidden = true;
  const box = h("form", { className: "card sp-form", attrs: { "aria-label": "Add your own server" } }, [
    h("p", { className: "hint", text: WHAT }),
    field("Name", name, undefined, true), field("Server address", address, undefined, true), field("Server type", type.el), note, h("div", { className: "row" }, [add]),
  ]);
  const say = (text: string): void => { note.textContent = text; note.hidden = false; };

  async function run(): Promise<void> {
    const wanted = asServerName(name.value);
    const baseUrl = address.value.trim();
    const problem = serverNameProblem(wanted, {}, []) ?? addressProblem(baseUrl);
    if (problem !== undefined) return say(problem);
    add.disabled = true;
    note.hidden = true;
    const r = await change(api, (next, latest) => {
      const taken = serverNameProblem(wanted, next.endpoints, latest.catalog.providers);
      if (taken !== undefined) return taken;
      next.endpoints[wanted] = { baseUrl, profile };
      return undefined;
    }).finally(() => { add.disabled = false; });
    if (r.kind === "failed") return say(r.text);
    for (const i of [name, address]) i.defaultValue = i.value;
    onAdded(wanted, r.view);
  }
  box.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!add.disabled) background(run(), "settings/new-server-form");
  });
  return setting("services", box);
}
