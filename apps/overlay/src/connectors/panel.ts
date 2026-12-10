/**
 * Connectors panel (Phase 3a spec D6) — `mountConnectorsPanel(el, deps)`.
 *
 * Lists connectors (status with what to do about a failure, when it was last checked, "Check
 * again", enable toggle, per-tool policy, delete, sign-in for needs_auth),
 * offers the curated catalog (cards with an Add button, an inline form for folders / API keys,
 * Sign in for OAuth entries), imports from Claude Desktop (preview → pick → confirm), and adds
 * connectors by https URL or as a local command. The Settings window hosts it (settings.ts, below the settings form).
 *
 * All daemon data is untrusted text: DOM via createElement + textContent only, never innerHTML.
 * Add/delete/import are followed by a re-list; a PATCH (enable, policy) re-renders that one
 * connector from the daemon's reply. Either way the view shows the daemon's state.
 */
import {
  listConnectors, addConnector, updateConnector, deleteConnector, previewClaudeDesktopImport,
  confirmClaudeDesktopImport, startOAuth, openLink, checkConnector, describeFailure, isHttpUrl, listCatalog, addFromCatalog,
  type ApiResult, type CatalogAddRequest, type CatalogEntryView, type ConnectorPatch, type ConnectorsApiDeps,
  type ConnectorView, type ImportCandidate, type Policy, type TransportView,
} from "./connectors-api.js";

export interface ConnectorsPanelDeps {
  api: ConnectorsApiDeps;
  /** Clock for "checked … ago" (tests). */
  now?: () => number;
  /** Schedules the re-list while a connector is still connecting (tests); default setTimeout 1.5 s. Returns a cancel. */
  scheduleSettle?: (fn: () => void) => () => void;
}

/** What to do about each kind of failure (daemon ConnectorErrorKind). */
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

/** "checked just now" / "checked 5 min ago" / "checked 2 h ago" / "checked 3 d ago". */
export function describeChecked(checkedAt: number, now: number): string {
  const s = Math.max(0, Math.round((now - checkedAt) / 1000));
  if (s < 60) return "checked just now";
  const m = Math.round(s / 60);
  if (m < 60) return `checked ${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `checked ${h} h ago`;
  return `checked ${Math.round(h / 24)} d ago`;
}

/** One line over the list, e.g. "2 ready · 1 needs sign-in · 1 error". Empty when nothing is enabled. */
export function summarize(connectors: ConnectorView[]): string {
  const count = (st: ConnectorView["status"]) => connectors.filter((c) => c.status === st).length;
  const parts: string[] = [];
  const ready = count("ready");
  const connecting = count("connecting") + count("idle");
  const auth = count("needs_auth");
  const errors = count("error");
  if (ready > 0) parts.push(`${ready} ready`);
  if (connecting > 0) parts.push(`${connecting} connecting`);
  if (auth > 0) parts.push(`${auth} need${auth === 1 ? "s" : ""} sign-in`);
  if (errors > 0) parts.push(`${errors} not working`);
  return parts.join(" · ");
}

/** Re-list at most this many times in a row while something is still connecting. */
const MAX_SETTLE_RELISTS = 10;

export interface ConnectorsPanel {
  /** Re-list connectors from the daemon (e.g. on window focus). */
  refresh(): Promise<void>;
  /** Remove the panel's DOM. */
  destroy(): void;
}

const POLICY_LABELS: Record<Policy, string> = { auto: "Auto", ask: "Ask first", off: "Off" };
const STATUS_LABELS: Record<ConnectorView["status"], string> = {
  disabled: "Disabled", idle: "Idle", connecting: "Connecting…", ready: "Ready",
  error: "Error", needs_auth: "Needs sign-in",
};

export function transportSummary(t: TransportView): string {
  return t.type === "http" ? t.url : [t.command, ...t.args].join(" ");
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function labelled(labelText: string, control: HTMLElement): HTMLLabelElement {
  const label = h("label", "cx-field");
  label.appendChild(h("span", "cx-field-label", labelText));
  label.appendChild(control);
  return label;
}

export function mountConnectorsPanel(el: HTMLElement, deps: ConnectorsPanelDeps): ConnectorsPanel {
  const api = deps.api;
  const root = h("div", "cx-panel");
  const heading = h("h1", "cx-title", "Connectors");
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
  /** The connectors as last shown (the list, or a row re-rendered from a reply). */
  let shown: ConnectorView[] = [];

  // ── Catalog ────────────────────────────────────────────────────────────
  const catalogSection = h("section", "cx-section cx-catalog");
  catalogSection.appendChild(h("h2", undefined, "Catalog"));
  catalogSection.appendChild(h("p", "cx-note", "Popular MCP servers, checked by the Engine team. Adding one turns it on."));
  const catalogBtn = h("button", "cx-btn cx-catalog-open", "Browse catalog…");
  catalogBtn.type = "button";
  const catalogList = h("ul", "cx-catalog-list");
  catalogSection.append(catalogBtn, catalogList);

  // ── Import from Claude Desktop ─────────────────────────────────────────
  const importSection = h("section", "cx-section cx-import");
  importSection.appendChild(h("h2", undefined, "Import from Claude Desktop"));
  const previewBtn = h("button", "cx-btn cx-import-preview", "Import from Claude Desktop…");
  previewBtn.type = "button";
  const previewArea = h("div", "cx-import-area");
  importSection.append(previewBtn, previewArea);

  // ── Add by URL ─────────────────────────────────────────────────────────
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

  // ── Add local (command + args) ─────────────────────────────────────────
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

  // One "+ Add connector" (redesign v1, audit A-19): catalog, import, URL and local server stay
  // folded behind it, so the list of connectors is what the section shows first.
  const addArea = h("div", "cx-add");
  addArea.hidden = true;
  addArea.append(catalogSection, importSection, urlForm, localForm);
  const addBtn = h("button", "cx-btn cx-add-toggle", "+ Add connector");
  addBtn.type = "button";
  addBtn.setAttribute("aria-expanded", "false");
  addBtn.addEventListener("click", () => {
    addArea.hidden = !addArea.hidden;
    addBtn.setAttribute("aria-expanded", String(!addArea.hidden));
    addBtn.textContent = addArea.hidden ? "+ Add connector" : "Done adding";
  });
  const head = h("div", "cx-head");
  head.append(heading, addBtn);
  root.append(head, status, summary, list, addArea);
  el.appendChild(root);

  const say = (text: string, kind: "info" | "error" = "info") => {
    status.textContent = text;
    status.dataset.kind = kind;
  };

  let listSeq = 0;
  /** Re-list. Returns false (and reports) when the list could not be loaded. */
  async function reload(): Promise<boolean> {
    const seq = ++listSeq;
    const r = await listConnectors(api);
    if (seq !== listSeq) return true; // a newer reload superseded this one
    if (r.kind !== "ok") {
      list.replaceChildren();
      shown = [];
      summary.textContent = "";
      say(describeFailure(r), "error");
      return false;
    }
    renderList(r.data);
    if (catalogOpen) await reloadCatalog();
    return true;
  }

  async function refresh(): Promise<void> {
    settleCount = 0;
    if (await reload()) say(list.childElementCount === 0 ? "No connectors yet." : "");
  }

  /** Run a mutation, re-list, then report the mutation's outcome. */
  async function mutate<T>(op: () => Promise<ApiResult<T>>, okMessage?: (data: T) => string): Promise<ApiResult<T>> {
    const r = await op();
    settleCount = 0;
    const listed = await reload();
    if (r.kind !== "ok") say(describeFailure(r), "error");
    else if (listed) say(okMessage !== undefined ? okMessage(r.data) : "");
    return r;
  }

  /** PATCH one connector and re-render just its row from the reply (on failure, from `c` as it was). */
  async function patchConnector(c: ConnectorView, patch: ConnectorPatch): Promise<void> {
    const r = await updateConnector(api, c.id, patch);
    if (r.kind === "ok") say("");
    else say(describeFailure(r), "error");
    replaceRow(r.kind === "ok" ? r.data : latest(c));
  }

  /** The newest view of `c` the panel has (a re-list may have come in since its row was drawn). */
  function latest(c: ConnectorView): ConnectorView {
    return shown.find((x) => x.id === c.id) ?? c;
  }

  /** Re-render one connector's row from `v` and keep the summary and the settle loop in step. */
  function replaceRow(v: ConnectorView): void {
    if (destroyed) return;
    const row = [...list.children].find((li) => li instanceof HTMLElement && li.dataset.id === v.id);
    if (row === undefined) return; // not shown any more (a newer list without it, or a failed list)
    row.replaceWith(renderConnector(v));
    shown = shown.map((x) => (x.id === v.id ? v : x));
    settleCount = 0; // a user action: the settle budget starts again
    afterRender();
  }

  /** Sign in to an OAuth connector: the daemon returns the URL, the system browser opens it. */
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
    shown = connectors;
    list.replaceChildren(...connectors.map(renderConnector));
    afterRender();
  }

  function afterRender(): void {
    const connectors = shown;
    summary.textContent = summarize(connectors);
    // Something still connecting (just added, enabled or signed in): look again shortly, a bounded
    // number of times, so the row settles on ready / error without the user re-opening Settings.
    cancelSettle?.();
    cancelSettle = undefined;
    const pending = connectors.some((c) => c.enabled && (c.status === "connecting" || c.status === "idle"));
    if (pending && settleCount < MAX_SETTLE_RELISTS) {
      settleCount++;
      cancelSettle = scheduleSettle(() => { cancelSettle = undefined; void reload(); });
    } else if (!pending) {
      settleCount = 0;
    }
  }

  /** "Check again": reconnect now and show the fresh state of that one row. */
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

  function renderConnector(c: ConnectorView): HTMLLIElement {
    const li = h("li", "cx-connector");
    li.dataset.id = c.id;

    const head = h("div", "cx-connector-head");
    head.appendChild(h("strong", "cx-name", c.name));
    const badge = h("span", "cx-badge cx-state", STATUS_LABELS[c.status]);
    badge.dataset.status = c.status;
    head.appendChild(badge);
    if (c.source === "claude-desktop") head.appendChild(h("span", "cx-badge cx-source", "from Claude Desktop"));
    li.appendChild(head);

    li.appendChild(h("div", "cx-transport", transportSummary(c.transport)));
    if (c.error !== undefined && c.error.length > 0 && c.status !== "needs_auth") li.appendChild(h("div", "cx-error", c.error));
    const kind = c.error_kind ?? (c.status === "needs_auth" ? "auth" : "server");
    const hint = c.status === "error" || c.status === "needs_auth" ? (Object.hasOwn(ERROR_HINTS, kind) ? ERROR_HINTS[kind] : ERROR_HINTS["server"]) : undefined;
    if (hint !== undefined) li.appendChild(h("div", "cx-hint", hint));
    if (c.enabled && c.checked_at !== undefined) li.appendChild(h("div", "cx-checked", describeChecked(c.checked_at, now())));

    const controls = h("div", "cx-controls");
    const enable = h("input", "cx-enable");
    enable.type = "checkbox";
    enable.checked = c.enabled;
    enable.addEventListener("change", () => {
      enable.disabled = true;
      void patchConnector(c, { enabled: enable.checked });
    });
    const enableLabel = h("label", "cx-enable-label");
    enableLabel.append(enable, h("span", undefined, "Enabled"));
    controls.appendChild(enableLabel);

    if (c.status === "needs_auth") {
      const signIn = h("button", "cx-btn cx-signin", "Sign in");
      signIn.type = "button";
      signIn.addEventListener("click", () => { void startSignIn(c.id, c.name, signIn); });
      controls.appendChild(signIn);
    }

    if (c.enabled && c.status !== "connecting") {
      const checkBtn = h("button", "cx-btn cx-check", c.status === "ready" ? "Check" : "Check again");
      checkBtn.type = "button";
      checkBtn.addEventListener("click", () => { void checkAgain(c, checkBtn); });
      controls.appendChild(checkBtn);
    }

    const del = h("button", "cx-btn cx-delete", "Delete");
    del.type = "button";
    let armed = false;
    del.addEventListener("click", () => {
      if (!armed) {
        armed = true;
        del.textContent = "Confirm delete";
        del.classList.add("armed");
        return;
      }
      del.disabled = true;
      void mutate(() => deleteConnector(api, c.id), () => `Removed ${c.name}.`);
    });
    controls.appendChild(del);
    li.appendChild(controls);

    if (c.tools.length > 0) {
      const tools = h("ul", "cx-tools");
      for (const t of c.tools) {
        const row = h("li", "cx-tool");
        row.dataset.tool = t.name;
        const name = h("span", "cx-tool-name", t.title ?? t.name);
        if (t.description !== undefined) name.title = t.description;
        row.appendChild(name);
        if (t.read_only) row.appendChild(h("span", "cx-badge cx-readonly", "read-only"));
        if (t.has_app) row.appendChild(h("span", "cx-badge cx-hasapp", "app"));
        const select = h("select", "cx-policy");
        select.setAttribute("aria-label", `Permission for ${t.title ?? t.name}`);
        for (const p of ["auto", "ask", "off"] as const) {
          const opt = h("option", undefined, POLICY_LABELS[p]);
          opt.value = p;
          opt.selected = p === t.policy;
          select.appendChild(opt);
        }
        select.addEventListener("change", () => {
          const value = select.value;
          if (value !== "auto" && value !== "ask" && value !== "off") return;
          select.disabled = true;
          void patchConnector(c, { tools: { [t.name]: value } });
        });
        row.appendChild(select);
        tools.appendChild(row);
      }
      li.appendChild(tools);
    }
    return li;
  }

  // ── Catalog flow ───────────────────────────────────────────────────────
  let catalogOpen = false;
  let catalogSeq = 0;

  async function reloadCatalog(): Promise<void> {
    const seq = ++catalogSeq;
    const r = await listCatalog(api);
    if (seq !== catalogSeq) return;
    if (r.kind !== "ok") {
      catalogList.replaceChildren(h("li", "cx-empty", describeFailure(r, { not_found: "The catalog is not available from this engine." })));
      return;
    }
    catalogList.replaceChildren(...r.data.map(renderCatalogEntry));
  }

  catalogBtn.addEventListener("click", () => {
    catalogBtn.disabled = true;
    catalogOpen = true;
    void reloadCatalog().then(() => { catalogBtn.hidden = true; });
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
    li.appendChild(h("div", "cx-transport", transportSummary(e.transport)));

    const controls = h("div", "cx-controls");
    const form = h("form", "cx-catalog-form");
    form.hidden = true;
    if (e.added_id === null) {
      const add = h("button", "cx-btn cx-catalog-add", "Add");
      add.type = "button";
      const secrets = e.auth.type === "api-key" ? e.auth.secrets : [];
      const needsForm = e.params.length > 0 || secrets.length > 0;
      const submitAdd = (values: CatalogAddRequest, busy: HTMLButtonElement) => {
        busy.disabled = true;
        void mutate(() => addFromCatalog(api, e.id, values),
          (c) => e.auth.type === "oauth" ? `Added ${c.name}. Click Sign in to connect your account.` : `Added ${c.name}.`)
          .then((r) => { if (r.kind !== "ok") busy.disabled = false; });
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
            help.addEventListener("click", () => { void openLink(api, url); });
            form.appendChild(help);
          }
          return { s, input };
        });
        if (secretInputs.length > 0) form.appendChild(h("p", "cx-note", "Keys are stored in the macOS Keychain, not in a file."));
        const submit = h("button", "cx-btn cx-catalog-submit", "Add");
        submit.type = "submit";
        const cancel = h("button", "cx-btn cx-catalog-cancel", "Cancel");
        cancel.type = "button";
        cancel.addEventListener("click", () => { form.hidden = true; add.hidden = false; });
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
      signInBtn.addEventListener("click", () => { void startSignIn(addedId, e.name, signInBtn); });
      controls.appendChild(signInBtn);
    }
    if (isHttpUrl(e.docs_url, { httpsOnly: true })) {
      const docs = h("button", "cx-btn cx-catalog-docs", "Docs");
      docs.type = "button";
      docs.addEventListener("click", () => { void openLink(api, e.docs_url); });
      controls.appendChild(docs);
    }
    li.append(controls, form);
    return li;
  }

  // ── Import flow ────────────────────────────────────────────────────────
  previewBtn.addEventListener("click", () => {
    previewBtn.disabled = true;
    void (async () => {
      const r = await previewClaudeDesktopImport(api);
      previewBtn.disabled = false;
      if (r.kind === "not_found") { previewArea.replaceChildren(h("p", "cx-empty", "No Claude Desktop configuration was found.")); return; }
      if (r.kind !== "ok") { say(describeFailure(r), "error"); return; }
      renderPreview(r.data);
    })();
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
      void (async () => {
        const r = await mutate(() => confirmClaudeDesktopImport(api, names),
          (d) => `Imported ${d.imported.length}${d.skipped.length > 0 ? `, skipped ${d.skipped.length}` : ""}. Imported connectors start disabled — enable them below.`);
        if (r.kind === "ok") previewArea.replaceChildren();
        else confirm.disabled = false;
      })();
    });
    const note = h("p", "cx-note", "Imported connectors start disabled.");
    previewArea.replaceChildren(ul, note, confirm, cancel);
  }

  // ── Add forms ──────────────────────────────────────────────────────────
  urlForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = urlName.value.trim();
    const url = urlInput.value.trim();
    if (name.length === 0) { say("Give the connector a name.", "error"); return; }
    if (!isHttpUrl(url, { httpsOnly: true })) { say("The server URL must start with https://", "error"); return; }
    urlSubmit.disabled = true;
    void mutate(() => addConnector(api, { name, transport: { type: "http", url } }), (c) => `Added ${c.name}.`)
      .then((r) => {
        urlSubmit.disabled = false;
        if (r.kind === "ok") { urlName.value = ""; urlInput.value = ""; }
      });
  });

  localForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = localName.value.trim();
    const command = localCmd.value.trim();
    const args = parseArgLines(localArgs.value);
    if (name.length === 0) { say("Give the connector a name.", "error"); return; }
    if (command.length === 0) { say("Enter the command that starts the server.", "error"); return; }
    localSubmit.disabled = true;
    void mutate(() => addConnector(api, { name, transport: { type: "stdio", command, args } }), (c) => `Added ${c.name}.`)
      .then((r) => {
        localSubmit.disabled = false;
        if (r.kind === "ok") { localName.value = ""; localCmd.value = ""; localArgs.value = ""; }
      });
  });

  void refresh();

  return {
    refresh,
    destroy: () => { destroyed = true; cancelSettle?.(); cancelSettle = undefined; root.remove(); },
  };
}

/** One argument per line; surrounding whitespace trimmed, blank lines dropped. No shell parsing. */
export function parseArgLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
}
