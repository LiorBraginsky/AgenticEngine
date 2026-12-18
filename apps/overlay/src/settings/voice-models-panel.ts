/**
 * Voice model library panel (like SuperWhisper's model picker): every voice model with what
 * it is, whether it is on this Mac, and a Download button; progress while it downloads.
 * Which model is USED is chosen in the Voice section of the settings form; this panel only
 * fetches files. Mounted once by settings.ts, outside the form that re-renders on each edit.
 *
 * Polls GET /settings/voice-models once a second while anything is queued or downloading,
 * and stops when nothing is, or after a few failed polls in a row (the engine went away; the
 * next focus refresh starts again). Replies are numbered, so a slow, older reply never
 * overwrites a newer one. DOM via createElement + textContent only.
 */
import { loadVoiceModels, removeVoiceModel, requestVoiceDownload, type SettingsApiDeps, type VoiceModelsResult } from "./api.js";
import { h } from "./dom.js";
import type { ModelState, VoiceModelsView } from "./types.js";

export interface VoiceModelsPanelDeps {
  api: SettingsApiDeps;
  pollMs?: number;
  /** Timer seams for tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface VoiceModelsPanel {
  refresh(): Promise<void>;
  destroy(): void;
}

interface Row {
  id: string;
  label: string;
  meta: string;
  sizeMb: number;
  isDefault: boolean;
  note?: string;
  /** Needed by every conversation: never removable. */
  helper?: boolean;
}

const MB = 1_000_000;
const MAX_FAILED_POLLS = 5;
const LANG_NAMES: Record<string, string> = { uk: "UK", en: "EN", ru: "RU" };

function mb(bytes: number): string {
  return `${Math.round(bytes / MB)} MB`;
}

function sizeText(sizeMb: number): string {
  return sizeMb > 0 ? `${sizeMb} MB` : "size unknown";
}

export function isBusy(view: VoiceModelsView): boolean {
  return Object.values(view.states).some((s) => s.state === "queued" || s.state === "downloading");
}

export function mountVoiceModelsPanel(el: HTMLElement, deps: VoiceModelsPanelDeps): VoiceModelsPanel {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const pollMs = deps.pollMs ?? 1000;
  let timer: unknown = null;
  let destroyed = false;
  let view: VoiceModelsView | null = null;
  let note = "";
  const pending = new Set<string>();
  let seq = 0;
  let applied = 0;
  let failures = 0;
  let otherOpen = false;
  /** The model whose Remove was clicked once (the next click deletes it). */
  let confirming: string | null = null;

  const root = h("div", { className: "vm-panel" });
  el.replaceChildren(root);

  function stateCell(id: string, row: Row, s: ModelState | undefined, canDownload: boolean, removable: boolean): HTMLElement {
    const cell = h("div", { className: "vm-state", attrs: { "data-state": s?.state ?? "unknown" } });
    const download = (label: string): HTMLButtonElement => {
      const b = h("button", { className: "secondary", text: label, attrs: { type: "button", "data-download": id } });
      b.disabled = !canDownload || pending.has(id);
      if (!canDownload) b.title = "Downloads are available on macOS only";
      b.addEventListener("click", () => void startDownload(id));
      return b;
    };
    switch (s?.state) {
      case "builtin":
        cell.append(h("span", { className: "vm-ok", text: "Built in" }));
        break;
      case "installed": {
        cell.append(h("span", { className: "vm-ok", text: `✓ On this Mac · ${mb(s.bytes)}` }));
        // Not in use: it only takes disk space (the owner's Mac had ~9 GB of these). Two clicks: the
        // first asks, the second deletes.
        if (removable) {
          const asking = confirming === id;
          const b = h("button", { className: asking ? "danger" : "secondary", text: asking ? `Remove ${mb(s.bytes)}?` : "Remove", attrs: { type: "button", "data-remove": id } });
          b.disabled = pending.has(id);
          b.addEventListener("click", () => {
            if (confirming !== id) {
              confirming = id;
              render();
            } else void startRemove(id);
          });
          cell.append(b);
        }
        break;
      }
      case "queued":
        cell.append(h("span", { className: "hint", text: "Queued" }));
        break;
      case "downloading": {
        const total = row.sizeMb * MB;
        if (total > 0) {
          const bar = h("progress", { attrs: { max: String(total) } });
          bar.value = Math.min(s.bytes, total);
          cell.append(bar);
        }
        cell.append(h("span", { className: "hint", text: total > 0 ? `Downloading… ${mb(Math.min(s.bytes, total))} of ${row.sizeMb} MB` : `Downloading… ${mb(s.bytes)}` }));
        break;
      }
      case "failed":
        cell.append(h("span", { className: "error", text: s.detail }), download("Retry"));
        break;
      case "missing":
        // "In use" but not on this Mac: say so, the badge alone read as "working" (2026-12-10).
        cell.append(download("Download"));
        break;
      default:
        cell.append(h("span", { className: "hint", text: "Unknown" }));
    }
    return cell;
  }

  function rowEl(row: Row, v: VoiceModelsView): HTMLElement {
    const badges: HTMLElement[] = [];
    const state = v.states[row.id]?.state;
    const onMac = state === "installed" || state === "builtin";
    if (v.inUse.includes(row.id)) badges.push(h("span", { className: onMac ? "badge" : "badge vm-warn-badge", text: onMac ? "In use" : "Chosen, not downloaded" }));
    else if (row.isDefault) badges.push(h("span", { className: "badge vm-muted-badge", text: "Default" }));
    return h("li", { className: "vm-row", attrs: { "data-model": row.id } }, [
      h("div", { className: "vm-main" }, [
        h("div", { className: "vm-title" }, [h("span", { className: "vm-label", text: row.label }), ...badges]),
        h("span", { className: "hint", text: row.meta }),
        row.note ? h("span", { className: "hint", text: row.note }) : null,
      ]),
      stateCell(row.id, row, v.states[row.id], v.canDownload, !row.helper && !v.inUse.includes(row.id)),
    ]);
  }

  function group(title: string, rows: Row[], v: VoiceModelsView): HTMLElement {
    return h("div", { className: "vm-group" }, [h("h3", { text: title }), h("ul", { className: "vm-list" }, rows.map((r) => rowEl(r, v)))]);
  }

  function render(): void {
    const children: (Node | null)[] = [h("h2", { text: "Voice models" })];
    children.push(h("p", { className: "hint", text: "Voice runs on this Mac. Engine uses the models under Used now, and fetches a model as soon as you pick it in Voice. Other models only take disk space: Remove deletes one from the Hugging Face cache on this Mac, which other apps can share." }));
    if (view && !view.canDownload) children.push(h("p", { className: "hint", text: "Downloads are available on macOS only." }));
    if (note) children.push(h("p", { className: "error", attrs: { role: "status" }, text: note }));
    if (view) {
      const v = view;
      const asRow = (m: VoiceModelsView["models"][number]): Row => ({
        id: m.id,
        label: m.label,
        meta: [m.languages.map((l) => LANG_NAMES[l] ?? l).join(" · "), m.source ? sizeText(m.sizeMb) : "no download", `licence ${m.license}`].join(" · "),
        sizeMb: m.sizeMb,
        isDefault: m.isDefault,
        ...(m.note ? { note: m.note } : {}),
      });
      // Owner, 2026-12-10 ("still confusing"): what Engine uses comes first; every other model is
      // folded under "Other models", with what they take on this Mac (Remove frees it).
      const used = [...v.models.filter((m) => m.stage === "stt"), ...v.models.filter((m) => m.stage === "tts")].filter((m) => v.inUse.includes(m.id));
      const helpers: Row[] = v.helpers.map((x) => ({ id: x.id, label: x.label, meta: `${sizeText(x.sizeMb)} · licence ${x.license}`, sizeMb: x.sizeMb, isDefault: false, helper: true }));
      const others = v.models.filter((m) => !v.inUse.includes(m.id));
      const onMacBytes = others.reduce((sum, m) => {
        const st = v.states[m.id];
        return st?.state === "installed" ? sum + st.bytes : sum;
      }, 0);
      const otherGroups = [
        others.filter((m) => m.stage === "stt").length > 0 ? group("Speech recognition", others.filter((m) => m.stage === "stt").map(asRow), v) : null,
        others.filter((m) => m.stage === "tts").length > 0 ? group("Voices", others.filter((m) => m.stage === "tts").map(asRow), v) : null,
      ].filter((g): g is HTMLElement => g !== null);
      const usedGroup = group("Used now", [...used.map(asRow), ...helpers], v);
      usedGroup.classList.add("vm-used");
      children.push(usedGroup);
      if (others.length > 0) {
        const summary = `Other models (${others.length}) · ${onMacBytes > 0 ? `${mb(onMacBytes)} on this Mac` : "none on this Mac"}`;
        const details = h("details", { className: "vm-other" }, [h("summary", { text: summary }), ...otherGroups]);
        // Re-renders (polls, clicks) keep it open once the user opened it.
        // A download running in there opens it, so its progress is never folded out of sight.
        const busyInside = others.some((m) => {
          const st = v.states[m.id]?.state;
          return st === "downloading" || st === "queued" || pending.has(m.id);
        });
        if (otherOpen || busyInside) details.setAttribute("open", "");
        details.addEventListener("toggle", () => { otherOpen = (details as HTMLDetailsElement).open; });
        children.push(details);
      }
    }
    root.replaceChildren(...children.filter((c): c is Node => c !== null));
  }

  /** Apply reply number `n`; false when a newer reply is already shown. */
  function apply(n: number, r: VoiceModelsResult): boolean {
    if (n < applied) return false;
    applied = n;
    failures = r.kind === "ok" || r.kind === "refused" ? 0 : failures + 1;
    if (r.kind === "ok") {
      view = r.view;
      note = "";
    } else if (r.kind === "refused") {
      note = r.detail;
    } else if (r.kind === "unauthorized") {
      note = "The engine did not accept this app's token.";
    } else {
      note = "Engine unreachable — is it running?";
    }
    return true;
  }

  function schedule(): void {
    if (destroyed || timer !== null || !view || !isBusy(view) || failures >= MAX_FAILED_POLLS) return;
    timer = setTimer(() => {
      timer = null;
      void refresh();
    }, pollMs);
  }

  async function refresh(): Promise<void> {
    if (destroyed) return;
    const n = ++seq;
    const r = await loadVoiceModels(deps.api);
    if (destroyed || !apply(n, r)) return;
    render();
    schedule();
  }

  async function startDownload(id: string): Promise<void> {
    pending.add(id);
    render();
    const n = ++seq;
    const r = await requestVoiceDownload(deps.api, id);
    pending.delete(id);
    if (destroyed) return;
    apply(n, r);
    render();
    schedule();
  }

  async function startRemove(id: string): Promise<void> {
    confirming = null;
    pending.add(id);
    render();
    const n = ++seq;
    const r = await removeVoiceModel(deps.api, id);
    pending.delete(id);
    if (destroyed) return;
    apply(n, r);
    render();
  }

  render();
  return {
    refresh,
    destroy() {
      destroyed = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      el.replaceChildren();
    },
  };
}
