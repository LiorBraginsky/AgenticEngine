import { formatSize } from "../../onboarding/language.js";
import { background } from "../../lifecycle/background.js";
import { h } from "../dom.js";
import type { Screen } from "./live.js";
import { loadNote, loadOf, progressText, type Load, type LoadQuery } from "./load.js";

export const MAC_ONLY = "Downloads are available on macOS only.";

export interface LoadControl extends LoadQuery {
  key: string;
  look: "tile" | "row";
  what: string;
}

export const loadFor = (s: Screen, q: LoadQuery): Load => loadOf(s.models.view(), q, s.models.asked());

const run = (work: Promise<void>): void => background(work, "settings/voice/load-control");

interface Act {
  text: string;
  className: string;
  name: string;
  about: string;
  press(): void;
}

function act({ text, className, name, about, press }: Act): HTMLButtonElement {
  const b = h("button", { className, text, attrs: { type: "button", name, "aria-label": about } });
  b.addEventListener("click", press);
  return b;
}

function progress(s: Screen, c: LoadControl): HTMLElement {
  const read = (): { have: number; total: number } => {
    const load = loadFor(s, c);
    return load.at === "going" ? load : { have: 0, total: 0 };
  };
  return s.island(
    () => {
      const { have, total } = read();
      return `${Math.round(have)} ${total}`;
    },
    () => {
      const { have, total } = read();
      const bar = h("progress", { attrs: { max: String(Math.max(total, 1)), "aria-label": `Downloading ${c.what}` } });
      bar.value = have;
      return h("span", { className: "v-progress" }, [bar, h("span", { className: "v-state", text: total > 0 ? progressText(have, total) : "Downloading" })]);
    },
  );
}

function parts(s: Screen, c: LoadControl, load: Load): (Node | null)[] {
  const name = `load ${c.key}`;
  const word = (text: string, className = "v-state"): HTMLElement => h("span", { className, text });
  const main = c.look === "row" ? "" : "v-link";
  const quiet = c.look === "row" ? "secondary" : "v-link";
  const download = (text: string, ids: readonly string[], mb: number): HTMLElement => {
    const b = act({ text, className: main, name, about: `${text} ${c.what}, ${formatSize(mb)}`, press: () => run(s.models.download(ids)) });
    b.disabled = s.models.view()?.canDownload !== true;
    if (b.disabled) b.title = MAC_ONLY;
    return b;
  };
  switch (load.at) {
    case "unknown":
      return [];
    case "builtin":
      return [word(loadNote(load))];
    case "missing":
      return [download(c.look === "row" ? "Download" : loadNote(load), load.ids, load.mb)];
    case "failed":
      return [word(load.detail, "v-state error"), download("Try again", load.ids, load.mb)];
    case "going":
      return [progress(s, c), act({ text: "Stop", className: quiet, name, about: `Stop downloading ${c.what}`, press: () => run(s.models.stop(load.ids)) })];
    case "here": {
      const ask = `ask ${c.key}`;
      if (s.ui.asking !== c.key) {
        return [word(loadNote(load)), act({ text: "Delete", className: `${quiet} v-danger`, name, about: `Delete ${c.what}`, press: () => s.set({ asking: c.key }, name) })];
      }
      return [
        word(`Free up ${formatSize(load.mb)}?`),
        act({ text: "Delete", className: `${quiet} v-danger`, name: ask, about: `Delete ${c.what} from this Mac`, press: () => { s.set({ asking: null }, name); run(s.models.remove(load.ids)); } }),
        act({ text: "Keep", className: quiet, name, about: `Keep ${c.what}`, press: () => s.set({ asking: null }, name) }),
      ];
    }
  }
}

export function loadControl(s: Screen, c: LoadControl): HTMLElement {
  return s.island(
    () => {
      const load = loadFor(s, c);
      return JSON.stringify([load.at, "ids" in load ? load.ids : [], "detail" in load ? load.detail : "", s.models.view()?.canDownload]);
    },
    () => {
      const load = loadFor(s, c);
      return h("span", { className: `v-load v-load-${c.look}`, attrs: { "data-load": load.at, "data-of": c.key } }, parts(s, c, load));
    },
  );
}
