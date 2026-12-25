import type { ConnectorPatch, ConnectorView, Policy, TransportView } from "./connectors-api.js";
import { field, setting } from "../settings/dom.js";
import { openButton } from "../settings/open-button.js";

export const ERROR_HINTS: Record<string, string> = {
  not_installed: "The command could not be started. Install it (for npx: Node.js, for uvx: uv) and check again.",
  missing_secret: "A key or token for this connector is missing. Remove it and add it again with the key.",
  auth: "Sign in to connect your account.",
  key_rejected: "The server refused the key or token. Remove this connector and add it again with a new token.",
  timeout: "The server did not answer in time. Check again; if it keeps happening, the server may be down.",
  network: "The server could not be reached. Check your internet connection and the server address.",
  closed: "The server stopped after connecting. Check again to restart it.",
  server: "The server reported an error. Check again, or remove and re-add it.",
};

export function describeChecked(checkedAt: number, now: number): string {
  const s = Math.max(0, Math.round((now - checkedAt) / 1000));
  if (s < 60) return "checked just now";
  const m = Math.round(s / 60);
  if (m < 60) return `checked ${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `checked ${h} h ago`;
  return `checked ${Math.round(h / 24)} d ago`;
}

const CHOICE_LABELS: Record<Policy | "default", string> = { default: "Default", auto: "Auto", ask: "Ask first", off: "Off" };
const PLAIN_SIGN_IN = "sign-in required";
const STATUS_LABELS: Record<ConnectorView["status"], string> = {
  disabled: "Disabled", idle: "Idle", connecting: "Connecting…", ready: "Ready",
  error: "Not working", needs_auth: "Needs sign-in",
};

export function transportSummary(t: TransportView): string {
  return t.type === "http" ? t.url : [t.command, ...t.args].join(" ");
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function toolsText(tools: readonly { policy: Policy }[]): string {
  if (tools.length === 0) return "";
  const usable = tools.filter((t) => t.policy !== "off").length;
  const alone = tools.filter((t) => t.policy === "auto").length;
  const count = `${tools.length} ${tools.length === 1 ? "tool" : "tools"}`;
  if (usable === 0) return `${count}, all off`;
  if (alone === 0) return `${count}, asks first`;
  return `${count}, ${alone === tools.length ? "always allowed" : `${alone} always allowed`}`;
}

export interface ConnectorRowDeps {
  now: number;
  open: boolean;
  importedFrom?: string;
  onOpen(open: boolean): void;
  patch(patch: ConnectorPatch): void;
  signIn(button: HTMLButtonElement): void;
  check(button: HTMLButtonElement): void;
  remove(): void;
}

function control<T extends HTMLElement>(key: string, el: T): T {
  el.dataset["key"] = key;
  return el;
}

function action(key: string, className: string, text: string, onClick: (button: HTMLButtonElement) => void): HTMLButtonElement {
  const b = control(key, h("button", `cx-btn ${className}`, text));
  b.type = "button";
  b.addEventListener("click", () => onClick(b));
  return b;
}

function about(c: ConnectorView): HTMLElement {
  const text = h("div", "cx-about");
  text.append(h("strong", "cx-name", c.name));
  if (c.error !== undefined && c.error.length > 0 && !(c.status === "needs_auth" && c.error === PLAIN_SIGN_IN)) text.append(h("div", "cx-error", c.error));
  if (c.status === "error" || c.status === "needs_auth") {
    const kind = c.error_kind ?? (c.status === "needs_auth" ? "auth" : "server");
    text.append(h("div", "cx-hint", Object.hasOwn(ERROR_HINTS, kind) ? ERROR_HINTS[kind] : ERROR_HINTS["server"]));
  } else if (c.tools.length > 0) {
    text.append(h("div", "cx-note", toolsText(c.tools)));
  }
  return text;
}

function toolRow(c: ConnectorView, t: ConnectorView["tools"][number], patch: ConnectorRowDeps["patch"]): HTMLLIElement {
  const row = h("li", "cx-tool");
  row.dataset["tool"] = t.name;
  const name = h("span", "cx-tool-name", t.title ?? t.name);
  if (t.description !== undefined) name.title = t.description;
  row.append(name);
  if (t.read_only) row.append(h("span", "cx-badge cx-readonly", "read-only"));
  if (t.has_app) row.append(h("span", "cx-badge cx-hasapp", "app"));
  const select = control(`tool ${t.name}`, h("select", "cx-policy"));
  select.setAttribute("aria-label", `Permission for ${t.title ?? t.name}`);
  for (const p of ["default", "auto", "ask", "off"] as const) {
    const opt = h("option", undefined, CHOICE_LABELS[p]);
    opt.value = p;
    select.append(opt);
  }
  select.value = c.default_tools?.includes(t.name) ? "default" : t.policy;
  select.addEventListener("change", () => {
    const value = select.value;
    if (value !== "default" && value !== "auto" && value !== "ask" && value !== "off") return;
    select.disabled = true;
    patch(value === "default" ? { default_tools: [t.name] } : { tools: { [t.name]: value } });
  });
  row.append(select);
  return row;
}

function enabledRow(c: ConnectorView, patch: ConnectorRowDeps["patch"]): HTMLElement {
  const enable = control("enable", h("input", "cx-enable ds-switch"));
  enable.type = "checkbox";
  enable.setAttribute("role", "switch");
  enable.setAttribute("aria-label", `Enabled: ${c.name}`);
  enable.checked = c.enabled;
  enable.addEventListener("change", () => {
    enable.disabled = true;
    patch({ enabled: enable.checked });
  });
  return field("Enabled", enable);
}

function server(c: ConnectorView, deps: ConnectorRowDeps): HTMLElement {
  const text = h("div", "cx-about");
  text.append(h("div", "cx-transport", transportSummary(c.transport)));
  if (deps.importedFrom !== undefined) text.append(h("div", "cx-note cx-source", `from ${deps.importedFrom}`));
  if (c.enabled && c.checked_at !== undefined) text.append(h("div", "cx-checked", describeChecked(c.checked_at, deps.now)));
  const row = h("div", "cx-server");
  row.append(text);
  if (c.enabled && c.status !== "connecting") row.append(action("check", "cx-check", c.status === "ready" ? "Check" : "Check again", deps.check));
  let armed = false;
  row.append(action("delete", "cx-delete", "Delete", (del) => {
    if (!armed) {
      armed = true;
      del.textContent = "Confirm delete";
      del.classList.add("armed");
      return;
    }
    del.disabled = true;
    deps.remove();
  }));
  return row;
}

export function connectorRow(c: ConnectorView, deps: ConnectorRowDeps): HTMLLIElement {
  const li = h("li", "cx-connector");
  li.dataset["id"] = c.id;
  const more = h("div", "cx-more");
  more.id = `cx-more-${c.id}`;
  more.append(enabledRow(c, deps.patch));
  if (c.tools.length > 0) {
    const tools = setting("connector-tools", h("ul", "cx-tools"));
    tools.append(...c.tools.map((t) => toolRow(c, t, deps.patch)));
    more.append(tools);
  }
  more.append(server(c, deps));

  const open = control("open", openButton("", () => {
    const on = more.hidden === true;
    deps.onOpen(on);
    show(on);
  }));
  const label = h("span");
  open.prepend(label);
  open.setAttribute("aria-controls", more.id);
  if (c.tools.length > 0) setting("connector-tools", open);
  const show = (on: boolean): void => {
    more.hidden = !on;
    label.textContent = on ? "Close" : "Open";
    open.setAttribute("aria-expanded", String(on));
    open.setAttribute("aria-label", `${on ? "Close" : "Open"} ${c.name}`);
  };
  show(deps.open);

  const head = h("div", "cx-connector-head");
  head.append(about(c));
  if (c.status === "needs_auth") head.append(action("signin", "cx-signin", "Sign in", deps.signIn));
  else {
    const state = h("span", "cx-state", STATUS_LABELS[c.status]);
    state.dataset["status"] = c.status;
    head.append(state);
  }
  head.append(open);
  li.append(head, more);
  return li;
}
