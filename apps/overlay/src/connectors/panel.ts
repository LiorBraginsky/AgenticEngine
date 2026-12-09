/**
 * Connectors panel (Phase 3a spec D6) — `mountConnectorsPanel(el, deps)`.
 *
 * Lists connectors (status, enable toggle, per-tool policy, delete, sign-in for needs_auth),
 * imports from Claude Desktop (preview → pick → confirm), and adds connectors by https URL or as a
 * local command. A settings screen can host it later; until then connectors.html mounts it in its
 * own window (tray → "Connectors…").
 *
 * All daemon data is untrusted text: DOM via createElement + textContent only, never innerHTML.
 * Every mutation is followed by a re-list, so the view always shows the daemon's state.
 */
import {
  listConnectors, addConnector, updateConnector, deleteConnector, previewClaudeDesktopImport,
  confirmClaudeDesktopImport, startOAuth, openLink,
  type ApiResult, type ConnectorsApiDeps, type ConnectorView, type ImportCandidate, type Policy,
  type TransportView,
} from "./connectors-api.js";

export interface ConnectorsPanelDeps {
  api: ConnectorsApiDeps;
}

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

/** A short, honest message for a failed call (never the raw response). */
export function describeFailure(r: Exclude<ApiResult<unknown>, { kind: "ok" }>): string {
  switch (r.kind) {
    case "unauthorized": return "The engine rejected this app's token.";
    case "unreachable": return "Engine unreachable — is it running?";
    case "not_found": return "Not found — it may have been removed.";
    case "rejected": return r.message ?? `The engine refused the request${r.error !== undefined ? ` (${r.error})` : ""}.`;
    case "failed": return r.message ?? "The engine could not complete the request.";
    case "bad_response": return "The engine sent an unexpected response.";
  }
}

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
  const list = h("ul", "cx-list");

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

  root.append(heading, status, list, importSection, urlForm, localForm);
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
      say(describeFailure(r), "error");
      return false;
    }
    renderList(r.data);
    return true;
  }

  async function refresh(): Promise<void> {
    if (await reload()) say(list.childElementCount === 0 ? "No connectors yet." : "");
  }

  /** Run a mutation, re-list, then report the mutation's outcome. */
  async function mutate<T>(op: () => Promise<ApiResult<T>>, okMessage?: (data: T) => string): Promise<ApiResult<T>> {
    const r = await op();
    const listed = await reload();
    if (r.kind !== "ok") say(describeFailure(r), "error");
    else if (listed) say(okMessage !== undefined ? okMessage(r.data) : "");
    return r;
  }

  function renderList(connectors: ConnectorView[]): void {
    list.replaceChildren(...connectors.map(renderConnector));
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
    if (c.error !== undefined && c.error.length > 0) li.appendChild(h("div", "cx-error", c.error));

    const controls = h("div", "cx-controls");
    const enable = h("input", "cx-enable");
    enable.type = "checkbox";
    enable.checked = c.enabled;
    enable.addEventListener("change", () => {
      enable.disabled = true;
      void mutate(() => updateConnector(api, c.id, { enabled: enable.checked }));
    });
    const enableLabel = h("label", "cx-enable-label");
    enableLabel.append(enable, h("span", undefined, "Enabled"));
    controls.appendChild(enableLabel);

    if (c.status === "needs_auth") {
      const signIn = h("button", "cx-btn cx-signin", "Sign in");
      signIn.type = "button";
      signIn.addEventListener("click", () => {
        signIn.disabled = true;
        void (async () => {
          const r = await startOAuth(api, c.id);
          if (r.kind !== "ok") { say(describeFailure(r), "error"); signIn.disabled = false; return; }
          const opened = await openLink(api, r.data);
          if (opened.kind !== "ok") { say(describeFailure(opened), "error"); signIn.disabled = false; return; }
          say(`Finish signing in to ${c.name} in your browser, then come back here.`);
        })();
      });
      controls.appendChild(signIn);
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
          void mutate(() => updateConnector(api, c.id, { tools: { [t.name]: value } }));
        });
        row.appendChild(select);
        tools.appendChild(row);
      }
      li.appendChild(tools);
    }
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
    if (!isHttpsUrl(url)) { say("The server URL must start with https://", "error"); return; }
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
    destroy: () => { root.remove(); },
  };
}

/** One argument per line; surrounding whitespace trimmed, blank lines dropped. No shell parsing. */
export function parseArgLines(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
}

export function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
