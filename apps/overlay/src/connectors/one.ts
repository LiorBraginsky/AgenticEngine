import { ask, boxLine, button, lineGroup, segments, toggle, type Segment, type Segments } from "../ui/index.js";
import { background } from "../lifecycle/background.js";
import { block, field, h, keeper, refill, setting } from "../settings/dom.js";
import type { ConnectorView, Policy } from "./connectors-api.js";
import { drawn, saidLine } from "./drawn.js";
import type { View } from "./list.js";
import type { ConnectorStore } from "./store.js";
import { addressText, checkedText, hintFor, reasonFor, toolText } from "./words.js";

const CHOICES: readonly Segment<Policy>[] = [{ value: "auto", label: "Always" }, { value: "ask", label: "Ask" }, { value: "off", label: "Off" }];
const FORGETS = "Engine forgets this app and its sign-in";
const PLACE = "connectors/one";

export interface OneDeps {
  store: ConnectorStore;
  head: HTMLElement;
  onRemoved(name: string): void;
  now?: () => number;
}

export interface OneView extends View {
  show(id: string): void;
  leave(): void;
}

type Tools = ConnectorView["tools"];

export function mountConnectorPage(host: HTMLElement, { store, head, onRemoved, now = Date.now }: OneDeps): OneView {
  const said = saidLine(store);
  const body = setting("connectors", h("div", { className: "cx-one" }));
  host.append(said.el, body);
  let id: string | undefined;
  let removing: string | undefined;
  let keep = keeper();
  let picks = new Map<string, Segments<Policy | "">>();
  const power = setting("connectors", toggle({ checked: false, onChange: (enabled) => { if (id !== undefined) store.save(id, { enabled }); } }));
  power.name = "connector-on";
  power.classList.add("cx-power");

  function pick(key: string, label: string, names: readonly string[]): HTMLElement {
    const one = segments<Policy | "">(label, CHOICES, (policy) => {
      if (id !== undefined && policy !== "") store.save(id, { tools: Object.fromEntries(names.map((name) => [name, policy])) });
    }, `policy ${id ?? ""} ${key}`);
    picks.set(key, one);
    return one.el;
  }

  function tools(key: string, title: string, sub: string, some: Tools): HTMLElement | null {
    if (some.length === 0) return null;
    const group = keep(key, some.map((t) => [t.name, t.title]), () => lineGroup(
      { title, sub, ...(some.length > 1 ? { control: pick(`all ${key}`, title, some.map((t) => t.name)) } : {}) },
      some.map((t) => boxLine(toolText(t), pick(`tool ${t.name}`, toolText(t), [t.name]), { "data-tool": t.name })),
    ));
    const [first] = some;
    picks.get(`all ${key}`)?.show(first !== undefined && some.every((t) => t.policy === first.policy) ? first.policy : "");
    for (const t of some) picks.get(`tool ${t.name}`)?.show(t.policy);
    return group;
  }

  const checkButton = (c: ConnectorView, label: string): HTMLElement =>
    button(store.isChecking(c.id) ? "Checking…" : label, { attrs: { name: "check-connector" }, onClick: () => background(store.check(c.id), PLACE) });

  function problem(c: ConnectorView): HTMLElement | null {
    if (c.status === "connecting" || c.status === "idle") return keep("problem", "wait", () => h("p", { className: "cx-none", text: "Connecting…" }));
    if (c.status !== "error" && c.status !== "needs_auth") return null;
    const [reason, hint] = [reasonFor(c), hintFor(c)];
    return keep("problem", [c.status, reason, hint, store.isChecking(c.id)], () => h("section", { attrs: { "aria-label": c.status === "error" ? "Not working" : "Needs your sign-in" } }, [
      c.status === "needs_auth"
        ? field("Needs your sign-in", button("Sign in", { kind: "connect", attrs: { name: "sign-in" }, onClick: () => background(store.signIn(c.id), PLACE) }), hint)
        : field("Not working", checkButton(c, "Check again"), hint),
      reason === "" ? null : h("p", { className: "cx-reason", text: reason }),
    ]));
  }

  function server(c: ConnectorView): HTMLElement | null {
    if (c.origin !== undefined) {
      const { place } = c.origin;
      return place === undefined ? null : keep("server", place, () => block("On this Mac", [field("Folder", h("span", { className: "cx-address", text: place }), "The only place it can reach")]));
    }
    const [address, checked, canCheck] = [addressText(c.transport), checkedText(c, now()), c.enabled && c.status === "ready"];
    return keep("server", [address, checked, canCheck, store.isChecking(c.id)], () => block("Server", [
      field(c.transport.type === "http" ? "Address" : "Command", h("span", { className: "cx-address", text: address }), c.transport.type === "http" ? "Where Engine finds it" : "What Engine starts on this Mac"),
      canCheck ? field("Connection", checkButton(c, "Check"), checked) : null,
    ]));
  }

  function usual(c: ConnectorView): HTMLElement | null {
    const chosen = c.tools.filter((t) => c.default_tools?.includes(t.name) === false).map((t) => t.name);
    if (chosen.length === 0) return null;
    return keep("usual", chosen, () => field("Usual permissions", button("Put back", { attrs: { name: "usual-permissions" }, onClick: () => store.save(c.id, { default_tools: chosen }) }), "Reads alone, asks before changes"));
  }

  const remove = (c: ConnectorView): HTMLElement => keep("remove", c.name, () => field("Remove", button("Remove", {
    kind: "danger", attrs: { name: "remove-connector" },
    onClick: () => ask({ title: `Remove ${c.name}?`, text: `${FORGETS}. You can add it again.`, yes: "Remove", onYes: () => background(removed(c), PLACE) }),
  }), FORGETS));

  async function removed(c: ConnectorView): Promise<void> {
    removing = c.id;
    const isGone = await store.remove(c.id).finally(() => { removing = undefined; });
    if (isGone && id === c.id) onRemoved(c.name);
  }

  const draw = (): void => {
    if (id === undefined) return;
    const c = store.find(id);
    said.show();
    if (c === undefined && removing === id) return;
    power.hidden = c === undefined;
    if (c === undefined) {
      refill(body, store.list() === undefined ? [] : [h("p", { className: "cx-none", text: "This connector is no longer here." })]);
      return;
    }
    power.checked = c.enabled;
    power.setAttribute("aria-label", `Use ${c.name}`);
    const parts = [
      problem(c),
      tools("read", "Can read", "Changes nothing in the app", c.tools.filter((t) => t.read_only)),
      tools("change", "Can change", "Ask means Engine shows you a card first", c.tools.filter((t) => !t.read_only)),
      server(c),
      keep("end", "", () => h("div", { className: "cx-end" })),
    ];
    const end = parts.at(-1);
    if (end !== undefined && end !== null) refill(end, [usual(c), remove(c)].filter((p) => p !== null));
    refill(body, parts.filter((p) => p !== null));
  };
  const view = drawn(store, host, draw, () => power);

  return {
    show(next) {
      if (next !== id) {
        keep = keeper();
        picks = new Map();
        body.replaceChildren();
      }
      id = next;
      if (power.parentElement !== head) head.append(power);
      view.now();
    },
    leave() {
      id = undefined;
      power.remove();
    },
    stop() {
      power.remove();
      view.stop();
    },
  };
}
