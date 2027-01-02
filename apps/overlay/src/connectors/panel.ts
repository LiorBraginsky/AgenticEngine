import {
  listConnectors, addConnector, updateConnector, deleteConnector, previewClaudeDesktopImport,
  confirmClaudeDesktopImport, startOAuth, openLink, checkConnector, describeFailure, isHttpUrl, listCatalog, addFromCatalog,
  type ApiResult, type CatalogAddRequest, type CatalogEntryView, type ConnectorPatch, type ConnectorsApiDeps,
  type ConnectorView, type ImportCandidate, type TransportView,
} from "./connectors-api.js";
import { background } from "../lifecycle/background.js";
import { connectorRow, h, transportSummary } from "./connector-row.js";
import { heldDraw } from "./held-draw.js";
import { keepFocus } from "./keep-focus.js";
import { setting } from "../settings/dom.js";
import { nameOf } from "../settings/index-of-settings.js";
import { hasOpenList } from "../ui/index.js";

export interface ConnectorsPanelDeps {
  api: ConnectorsApiDeps;
  now?: () => number;
  scheduleSettle?: (fn: () => void) => () => void;
}

export function summarize(connectors: ConnectorView[]): string {
  const count = (st: ConnectorView["status"]) => connectors.filter((c) => c.status === st).length;
  const parts: string[] = [];
  const connecting = count("connecting") + count("idle");
  const auth = count("needs_auth");
  const errors = count("error");
  if (connecting > 0) parts.push(`${connecting} connecting`);
  if (auth > 0) parts.push(`${auth} need${auth === 1 ? "s" : ""} sign-in`);
  if (errors > 0) parts.push(`${errors} not working`);
  return parts.join(" · ");
}

const BUILT_IN = " (built in)";
const PARAM = /^\{\{\w+\}\}$/;

function chosenParts(entry: TransportView, mine: TransportView): string[] | undefined {
  if (entry.type === "http" || mine.type === "http") return entry.type === "http" && mine.type === "http" && entry.url === mine.url ? [] : undefined;
  if (entry.command.endsWith(BUILT_IN)) return [];
  const isSame = entry.command === mine.command && entry.args.length === mine.args.length && entry.args.every((arg, i) => PARAM.test(arg) || arg === mine.args[i]);
  return isSame ? mine.args.filter((_, i) => PARAM.test(entry.args[i] ?? "")) : undefined;
}

const isAsking = (el: Element): boolean => hasOpenList(el) || el.querySelector("[data-question]") !== null;

const MAX_SETTLE_RELISTS = 10;

export interface ConnectorsPanel {
  refresh(): Promise<void>;
  destroy(): void;
}

function labelled(labelText: string, control: HTMLElement): HTMLLabelElement {
  const label = h("label", "cx-field");
  label.appendChild(h("span", "cx-field-label", labelText));
  label.appendChild(control);
  return label;
}

export function mountConnectorsPanel(el: HTMLElement, deps: ConnectorsPanelDeps): ConnectorsPanel {
  const api = deps.api;
  const root = setting("connectors", h("div", "cx-panel"));
  const heading = h("h2", "cx-title", "Connected");
  const status = h("p", "cx-status");
  status.setAttribute("role", "status");
  const summary = h("p", "cx-summary");
  const list = h("ul", "cx-list");
  const now = deps.now ?? Date.now;
  const scheduleSettle = deps.scheduleSettle ?? ((fn: () => void) => {
    const t = setTimeout(fn, 1500);
    return () => clearTimeout(t);
  });
  let cancelSettle: (() => void) | undefined;
  let settleCount = 0;
  let destroyed = false;
  let shown: ConnectorView[] = [];
  const opened = new Set<string>();

  const catalogSection = h("section", "cx-section cx-catalog");
  catalogSection.appendChild(h("h2", undefined, "Catalog"));
  catalogSection.appendChild(h("p", "cx-note", "Popular MCP servers, checked by the Engine team. Adding one turns it on."));
  const catalogBtn = h("button", "cx-btn cx-catalog-open", "Browse catalog…");
  catalogBtn.type = "button";
  const catalogList = h("ul", "cx-catalog-list");
  catalogSection.append(catalogBtn, catalogList);

  const importSection = h("section", "cx-section cx-import");
  importSection.appendChild(h("h2", undefined, "Import from Claude Desktop"));
  const previewBtn = h("button", "cx-btn cx-import-preview", "Import from Claude Desktop…");
  previewBtn.type = "button";
  const previewArea = h("div", "cx-import-area");
  importSection.append(previewBtn, previewArea);

  const urlForm = h("form", "cx-section cx-add-url");
  urlForm.appendChild(h("h2", undefined, "Add by URL"));
  const urlName = h("input", "cx-input cx-url-name");
  urlName.type = "text";
  urlName.placeholder = "Name";
  const urlInput = h("input", "cx-input cx-url");
  urlInput.type = "url";
  urlInput.placeholder = "https://example.com/mcp";
  const urlSubmit = h("button", "cx-btn cx-url-submit", "Add");
  urlSubmit.type = "submit";
  urlForm.append(labelled("Name", urlName), labelled("Server URL (https)", urlInput), urlSubmit);

  const localForm = h("form", "cx-section cx-add-local");
  localForm.appendChild(h("h2", undefined, "Add local server"));
  const localName = h("input", "cx-input cx-local-name");
  localName.type = "text";
  localName.placeholder = "Name";
  const localCmd = h("input", "cx-input cx-local-command");
  localCmd.type = "text";
  localCmd.placeholder = "npx";
  const localArgs = h("textarea", "cx-input cx-local-args");
  localArgs.rows = 3;
  localArgs.placeholder = "-y\n@modelcontextprotocol/server-filesystem\n/Users/me/Documents";
  const localSubmit = h("button", "cx-btn cx-local-submit", "Add");
  localSubmit.type = "submit";
  localForm.append(
    labelled("Name", localName), labelled("Command", localCmd),
    labelled("Arguments (one per line)", localArgs), localSubmit,
  );

  const addArea = setting("add-connector", h("div", "cx-add"));
  addArea.hidden = true;
  addArea.append(catalogSection, importSection, urlForm, localForm);
  const addBtn = setting("add-connector", h("button", "cx-btn cx-add-toggle", nameOf("add-connector")));
  addBtn.type = "button";
  addBtn.setAttribute("aria-expanded", "false");
  addBtn.addEventListener("click", () => {
    addArea.hidden = !addArea.hidden;
    addBtn.setAttribute("aria-expanded", String(!addArea.hidden));
    addBtn.textContent = addArea.hidden ? nameOf("add-connector") : "Done";
  });
  const head = h("div", "cx-head");
  head.append(heading, addBtn);
  root.append(head, status, summary, list, addArea);
  el.appendChild(root);

  let told: "action" | "refused" | "away" = "action";
  let relistFailed = false;
  const say = (text: string, kind: "info" | "error" = "info") => {
    told = "action";
    status.textContent = text;
    status.dataset.kind = kind;
  };

  const sayRefused = (text: string) => {
    say(text, "error");
    told = "refused";
  };

  const sayAway = (text: string) => {
    if (told !== "away" && status.dataset.kind === "error") return;
    say(text, "error");
    told = "away";
  };

  const focus = keepFocus(list, addBtn);

  let listSeq = 0;
  let rowSeq = 0;
  let saving = 0;
  let unsaved = false;
  let saves: Promise<void> = Promise.resolve();
  const later = heldDraw(list, () => saving > 0 || isAsking(list), drawAll);
  async function reload(keepRows = false): Promise<"listed" | "failed" | "superseded"> {
    const seq = ++listSeq;
    const rowsThen = rowSeq;
    const r = await listConnectors(api);
    const superseded = seq !== listSeq;
    if (superseded) return "superseded";
    if (r.kind === "ok" && rowsThen !== rowSeq) return reload(keepRows);
    if (r.kind !== "ok" && keepRows) {
      if (destroyed) return "failed";
      sayAway(describeFailure(r));
      relistFailed = true;
      afterRender();
      return "failed";
    }
    if (r.kind !== "ok") {
      list.replaceChildren();
      shown = [];
      summary.textContent = "";
      sayAway(describeFailure(r));
      return "failed";
    }
    if (told === "away") say("");
    relistFailed = false;
    renderList(r.data);
    if (catalogOpen) await reloadCatalog();
    return "listed";
  }

  async function refresh(): Promise<void> {
    settleCount = 0;
    if ((await reload()) === "listed" && told !== "refused") say(shown.length === 0 ? "No connectors yet." : "");
  }

  async function mutate<T>(op: () => Promise<ApiResult<T>>, okMessage?: (data: T) => string): Promise<ApiResult<T>> {
    const r = await op();
    settleCount = 0;
    say("");
    const listed = (await reload()) !== "failed";
    if (r.kind !== "ok") say(describeFailure(r), "error");
    else if (listed) say(okMessage !== undefined ? okMessage(r.data) : "");
    return r;
  }

  function save(c: ConnectorView, patch: ConnectorPatch): void {
    if (saving === 0) unsaved = false;
    saving++;
    const mine = saves.then(() => patchConnector(c, patch)).finally(() => {
      later.release();
      if (saving === 0 && unsaved) background(reload(true), "connectors/panel");
    });
    saves = mine.catch(() => undefined);
    background(mine, "connectors/panel");
  }

  async function patchConnector(c: ConnectorView, patch: ConnectorPatch): Promise<void> {
    const r = await updateConnector(api, c.id, patch).finally(() => { saving--; });
    if (r.kind !== "ok") {
      unsaved = true;
      sayRefused(describeFailure(r));
    } else if (!unsaved) {
      if (relistFailed) told = "away";
      else say("");
    }
    replaceRow(r.kind === "ok" ? r.data : latest(c));
  }

  function latest(c: ConnectorView): ConnectorView {
    return shown.find((x) => x.id === c.id) ?? c;
  }

  function replaceRow(v: ConnectorView): void {
    if (destroyed) return;
    const row = [...list.children].find((li) => li instanceof HTMLElement && li.dataset.id === v.id);
    if (row === undefined) return;
    rowSeq++;
    shown = shown.map((x) => (x.id === v.id ? v : x));
    if (saving > 0 || later.pressed() || isAsking(row)) later.hold();
    else focus.redraw(() => row.replaceWith(renderConnector(v)));
    settleCount = 0;
    afterRender();
  }

  async function startSignIn(id: string, name: string, btn: HTMLButtonElement): Promise<void> {
    btn.disabled = true;
    const r = await startOAuth(api, id);
    if (r.kind === "rejected" && r.error === "already_authorized") { say(`Already signed in to ${name}.`); btn.disabled = false; return; }
    if (r.kind !== "ok") { say(describeFailure(r), "error"); btn.disabled = false; return; }
    const opened = await openLink(api, r.data);
    if (opened.kind !== "ok") { say(describeFailure(opened), "error"); btn.disabled = false; return; }
    say(`Finish signing in to ${name} in your browser, then come back here.`);
  }

  function renderList(connectors: ConnectorView[]): void {
    if (destroyed) return;
    const news = JSON.stringify(connectors) !== JSON.stringify(shown);
    shown = connectors;
    if (saving === 0 && !later.pressed() && !isAsking(list)) drawAll();
    else if (news) later.hold();
    afterRender();
  }

  function drawAll(): void {
    later.done();
    focus.redraw(() => list.replaceChildren(...shown.map(renderConnector)));
  }

  function afterRender(): void {
    const connectors = shown;
    summary.textContent = summarize(connectors);
    cancelSettle?.();
    cancelSettle = undefined;
    const pending = relistFailed || connectors.some((c) => c.enabled && (c.status === "connecting" || c.status === "idle"));
    if (pending && settleCount < MAX_SETTLE_RELISTS) {
      settleCount++;
      cancelSettle = scheduleSettle(() => { cancelSettle = undefined; background(reload(true), "connectors/panel"); });
    } else if (!pending) {
      settleCount = 0;
    }
  }

  async function checkAgain(c: ConnectorView, btn: HTMLButtonElement): Promise<void> {
    btn.disabled = true;
    btn.textContent = "Checking…";
    const r = await checkConnector(api, c.id);
    if (destroyed) return;
    if (r.kind !== "ok") {
      say(describeFailure(r), "error");
      replaceRow(latest(c));
      return;
    }
    replaceRow(r.data);
    const v = r.data;
    if (v.status === "ready") say(`${v.name} is working: ${v.tools.length} tool${v.tools.length === 1 ? "" : "s"}.`);
    else if (v.status === "needs_auth") say(`${v.name} needs you to sign in.`, "error");
    else if (v.status === "connecting") say(`${v.name} is still connecting…`);
    else say(`${v.name} is not working.`, "error");
  }

  let known: ReturnType<typeof listCatalog> | undefined;

  async function addressOf(c: ConnectorView): Promise<string> {
    const whole = transportSummary(c.transport);
    if (c.source !== "manual") return whole;
    known ??= listCatalog(api);
    const r = await known;
    if (r.kind !== "ok") {
      known = undefined;
      return whole;
    }
    const entry = r.data.find((e) => e.name === c.name);
    return (entry && chosenParts(entry.transport, c.transport)?.join(" ")) ?? whole;
  }

  function renderConnector(c: ConnectorView): HTMLLIElement {
    return connectorRow(c, {
      now: now(),
      open: opened.has(c.id),
      ...(c.source === "claude-desktop" ? { importedFrom: "Claude Desktop" } : {}),
      onOpen: (open) => { if (open) opened.add(c.id); else opened.delete(c.id); },
      onClosed: later.closed,
      addressOf: () => addressOf(c),
      patch: (patch) => save(c, patch),
      signIn: (btn) => background(startSignIn(c.id, c.name, btn), "connectors/panel"),
      check: (btn) => background(checkAgain(c, btn), "connectors/panel"),
      remove: () => background(mutate(() => deleteConnector(api, c.id), () => `Removed ${c.name}.`), "connectors/panel"),
    });
  }

  let catalogOpen = false;
  let catalogSeq = 0;
  let isCatalogLate = false;
  const catalogFocus = keepFocus(catalogList, addBtn);

  async function reloadCatalog(): Promise<void> {
    const seq = ++catalogSeq;
    const r = await listCatalog(api);
    if (seq !== catalogSeq) return;
    isCatalogLate = catalogList.querySelector(".cx-catalog-form:not([hidden])") !== null;
    if (isCatalogLate) return;
    if (r.kind !== "ok") {
      catalogList.replaceChildren(h("li", "cx-empty", describeFailure(r, { not_found: "The catalog is not available from this engine." })));
      return;
    }
    catalogFocus.redraw(() => catalogList.replaceChildren(...r.data.map(renderCatalogEntry)));
  }

  catalogBtn.addEventListener("click", () => {
    catalogBtn.disabled = true;
    catalogOpen = true;
    background(reloadCatalog().then(() => { catalogBtn.hidden = true; }), "connectors/panel");
  });

  function authLabel(e: CatalogEntryView): string {
    if (e.auth.type === "oauth") return "Sign in";
    if (e.auth.type === "none") return "No account needed";
    return e.auth.secrets.every((s) => s.optional) ? "API key (optional)" : "API key";
  }

  function renderCatalogEntry(e: CatalogEntryView): HTMLLIElement {
    const li = h("li", "cx-catalog-entry");
    li.dataset.id = e.id;
    const head = h("div", "cx-connector-head");
    head.appendChild(h("strong", "cx-name", e.name));
    const auth = h("span", "cx-badge cx-catalog-auth", authLabel(e));
    auth.dataset.auth = e.auth.type;
    head.appendChild(auth);
    if (e.added_id !== null) head.appendChild(h("span", "cx-badge cx-catalog-added", "Added"));
    li.appendChild(head);
    li.appendChild(h("div", "cx-catalog-desc", e.description));

    const controls = h("div", "cx-controls");
    const form = h("form", "cx-catalog-form");
    form.hidden = true;
    if (e.added_id === null) {
      const add = h("button", "cx-btn cx-catalog-add", "Add");
      add.type = "button";
      add.dataset.key = "add";
      const secrets = e.auth.type === "api-key" ? e.auth.secrets : [];
      const needsForm = e.params.length > 0 || secrets.length > 0;
      const submitAdd = (values: CatalogAddRequest, busy: HTMLButtonElement) => {
        busy.disabled = true;
        const send = async (): Promise<ApiResult<ConnectorView>> => {
          const r = await addFromCatalog(api, e.id, values);
          if (r.kind === "ok") form.hidden = true;
          return r;
        };
        background(mutate(send,
          (c) => e.auth.type === "oauth" ? `Added ${c.name}. Click Sign in to connect your account.` : `Added ${c.name}.`)
          .then((r) => { if (r.kind !== "ok") busy.disabled = false; }), "connectors/panel");
      };
      if (needsForm) {
        const paramInputs = e.params.map((p) => {
          const input = h("input", "cx-input cx-catalog-param");
          input.type = "text";
          input.dataset.name = p.name;
          input.placeholder = p.help ?? "/Users/you/folder";
          input.autocomplete = "off";
          form.appendChild(labelled(p.label, input));
          return { p, input };
        });
        const secretInputs = secrets.map((s) => {
          const input = h("input", "cx-input cx-catalog-secret");
          input.type = "password";
          input.dataset.name = s.name;
          input.autocomplete = "off";
          form.appendChild(labelled(s.label, input));
          if (s.help_url !== undefined && isHttpUrl(s.help_url, { httpsOnly: true })) {
            const help = h("button", "cx-btn cx-catalog-help", "Get a key");
            help.type = "button";
            const url = s.help_url;
            help.addEventListener("click", () => { background(openLink(api, url), "connectors/panel"); });
            form.appendChild(help);
          }
          return { s, input };
        });
        if (secretInputs.length > 0) form.appendChild(h("p", "cx-note", "Keys are stored in the macOS Keychain, not in a file."));
        const submit = h("button", "cx-btn cx-catalog-submit", "Add");
        submit.type = "submit";
        const cancel = h("button", "cx-btn cx-catalog-cancel", "Cancel");
        cancel.type = "button";
        cancel.addEventListener("click", () => {
          form.hidden = true;
          add.hidden = false;
          if (isCatalogLate) background(reloadCatalog(), "connectors/panel");
        });
        form.append(submit, cancel);
        form.addEventListener("submit", (ev) => {
          ev.preventDefault();
          const params: Record<string, string> = {};
          for (const { p, input } of paramInputs) {
            const v = input.value.trim();
            if (!v.startsWith("/")) { say(`${p.label}: enter the full path of a folder, starting with /`, "error"); return; }
            params[p.name] = v;
          }
          const values: Record<string, string> = {};
          for (const { s, input } of secretInputs) {
            const v = input.value.trim();
            if (v.length === 0 && !s.optional) { say(`${s.label} is required.`, "error"); return; }
            if (v.length > 0) values[s.name] = v;
          }
          submitAdd({ ...(paramInputs.length > 0 ? { params } : {}), ...(secretInputs.length > 0 ? { secrets: values } : {}) }, submit);
        });
        add.addEventListener("click", () => { form.hidden = false; add.hidden = true; });
      } else {
        add.addEventListener("click", () => submitAdd({}, add));
      }
      controls.appendChild(add);
    } else if (e.auth.type === "oauth") {
      const addedId = e.added_id;
      const signInBtn = h("button", "cx-btn cx-signin cx-catalog-signin", "Sign in");
      signInBtn.type = "button";
      signInBtn.dataset.key = "signin";
      signInBtn.addEventListener("click", () => { background(startSignIn(addedId, e.name, signInBtn), "connectors/panel"); });
      controls.appendChild(signInBtn);
    }
    if (isHttpUrl(e.docs_url, { httpsOnly: true })) {
      const docs = h("button", "cx-btn cx-catalog-docs", "Docs");
      docs.type = "button";
      docs.dataset.key = "docs";
      docs.addEventListener("click", () => { background(openLink(api, e.docs_url), "connectors/panel"); });
      controls.appendChild(docs);
    }
    li.append(controls, form);
    return li;
  }

  previewBtn.addEventListener("click", () => {
    previewBtn.disabled = true;
    background((async () => {
      const r = await previewClaudeDesktopImport(api);
      previewBtn.disabled = false;
      if (r.kind === "not_found") { previewArea.replaceChildren(h("p", "cx-empty", "No Claude Desktop configuration was found.")); return; }
      if (r.kind !== "ok") { say(describeFailure(r), "error"); return; }
      renderPreview(r.data);
    })(), "connectors/panel");
  });

  function renderPreview(candidates: ImportCandidate[]): void {
    if (candidates.length === 0) {
      previewArea.replaceChildren(h("p", "cx-empty", "Claude Desktop has no MCP servers configured."));
      return;
    }
    const ul = h("ul", "cx-candidates");
    const boxes: { box: HTMLInputElement; name: string }[] = [];
    for (const cand of candidates) {
      const li = h("li", "cx-candidate");
      li.dataset.name = cand.name;
      const box = h("input", "cx-candidate-check");
      box.type = "checkbox";
      box.checked = !cand.exists;
      box.disabled = cand.exists;
      const label = h("label");
      label.append(box, h("strong", undefined, cand.name));
      li.appendChild(label);
      li.appendChild(h("div", "cx-transport", transportSummary(cand.transport)));
      if (cand.exists) li.appendChild(h("div", "cx-note", "Already added."));
      if (cand.secret_keys.length > 0) {
        li.appendChild(h("div", "cx-note", `Secrets (${cand.secret_keys.join(", ")}) are stored in the macOS Keychain, not in a file.`));
      }
      boxes.push({ box, name: cand.name });
      ul.appendChild(li);
    }
    const confirm = h("button", "cx-btn cx-import-confirm", "Import selected");
    confirm.type = "button";
    const cancel = h("button", "cx-btn cx-import-cancel", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", () => previewArea.replaceChildren());
    confirm.addEventListener("click", () => {
      const names = boxes.filter((b) => b.box.checked && !b.box.disabled).map((b) => b.name);
      if (names.length === 0) { say("Select at least one server to import.", "error"); return; }
      confirm.disabled = true;
      background((async () => {
        const r = await mutate(() => confirmClaudeDesktopImport(api, names),
          (d) => `Imported ${d.imported.length}${d.skipped.length > 0 ? `, skipped ${d.skipped.length}` : ""}. Imported connectors start disabled — enable them below.`);
        if (r.kind === "ok") previewArea.replaceChildren();
        else confirm.disabled = false;
      })(), "connectors/panel");
    });
    const note = h("p", "cx-note", "Imported connectors start disabled.");
    previewArea.replaceChildren(ul, note, confirm, cancel);
  }

  urlForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = urlName.value.trim();
    const url = urlInput.value.trim();
    if (name.length === 0) { say("Give the connector a name.", "error"); return; }
    if (!isHttpUrl(url, { httpsOnly: true })) { say("The server URL must start with https://", "error"); return; }
    urlSubmit.disabled = true;
    background(mutate(() => addConnector(api, { name, transport: { type: "http", url } }), (c) => `Added ${c.name}.`)
      .then((r) => {
        urlSubmit.disabled = false;
        if (r.kind === "ok") { urlName.value = ""; urlInput.value = ""; }
      }), "connectors/panel");
  });

  localForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = localName.value.trim();
    const command = localCmd.value.trim();
    const args = parseArgLines(localArgs.value);
    if (name.length === 0) { say("Give the connector a name.", "error"); return; }
    if (command.length === 0) { say("Enter the command that starts the server.", "error"); return; }
    localSubmit.disabled = true;
    background(mutate(() => addConnector(api, { name, transport: { type: "stdio", command, args } }), (c) => `Added ${c.name}.`)
      .then((r) => {
        localSubmit.disabled = false;
        if (r.kind === "ok") { localName.value = ""; localCmd.value = ""; localArgs.value = ""; }
      }), "connectors/panel");
  });

  background(refresh(), "connectors/panel");

  return {
    refresh,
    destroy: () => { destroyed = true; focus.stop(); catalogFocus.stop();
      later.stop(); cancelSettle?.(); cancelSettle = undefined; root.remove(); },
  };
}

export function parseArgLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
}
