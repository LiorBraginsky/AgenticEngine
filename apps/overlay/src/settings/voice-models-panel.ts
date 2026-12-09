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
import { loadVoiceModels, requestVoiceDownload, type SettingsApiDeps, type VoiceModelsResult } from "./api.js";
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

  const root = h("div", { className: "vm-panel" });
  el.replaceChildren(root);

  function stateCell(id: string, row: Row, s: ModelState | undefined, canDownload: boolean): HTMLElement {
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
      case "installed":
        cell.append(h("span", { className: "vm-ok", text: "✓ Installed" }));
        break;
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
        cell.append(download("Download"));
        break;
      default:
        cell.append(h("span", { className: "hint", text: "Unknown" }));
    }
    return cell;
  }

  function rowEl(row: Row, v: VoiceModelsView): HTMLElement {
    const badges: HTMLElement[] = [];
    if (v.inUse.includes(row.id)) badges.push(h("span", { className: "badge", text: "In use" }));
    else if (row.isDefault) badges.push(h("span", { className: "badge vm-muted-badge", text: "Default" }));
    return h("li", { className: "vm-row", attrs: { "data-model": row.id } }, [
      h("div", { className: "vm-main" }, [
        h("div", { className: "vm-title" }, [h("span", { className: "vm-label", text: row.label }), ...badges]),
        h("span", { className: "hint", text: row.meta }),
        row.note ? h("span", { className: "hint", text: row.note }) : null,
      ]),
      stateCell(row.id, row, v.states[row.id], v.canDownload),
    ]);
  }

  function group(title: string, rows: Row[], v: VoiceModelsView): HTMLElement {
    return h("div", { className: "vm-group" }, [h("h3", { text: title }), h("ul", { className: "vm-list" }, rows.map((r) => rowEl(r, v)))]);
  }

  function render(): void {
    const children: (Node | null)[] = [h("h2", { text: "Voice models" })];
    children.push(h("p", { className: "hint", text: "Voice runs on this Mac. Download the models you want; choose which one is used in Voice above." }));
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
      children.push(
        group("Speech recognition", v.models.filter((m) => m.stage === "stt").map(asRow), v),
        group("Voices", v.models.filter((m) => m.stage === "tts").map(asRow), v),
        group(
          "Always needed",
          v.helpers.map((x) => ({ id: x.id, label: x.label, meta: `${sizeText(x.sizeMb)} · licence ${x.license}`, sizeMb: x.sizeMb, isDefault: false })),
          v,
        ),
      );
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
