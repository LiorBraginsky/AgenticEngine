import { formatSize } from "../../onboarding/language.js";
import { background } from "../../lifecycle/background.js";
import { button, type ButtonOptions } from "../../ui/index.js";
import { h } from "../dom.js";
import type { VoiceModel } from "../types.js";
import type { Screen, VoiceUi } from "./live.js";
import { loadNote, loadOf, progressText, type Load, type LoadQuery } from "./load.js";

export const MAC_ONLY = "Downloads are available on macOS only.";

export interface LoadControl extends LoadQuery {
  key: string;
  look: "tile" | "row";
  what: string;
}

export interface LoadScreen extends Pick<Screen, "models" | "island"> {
  readonly ui: Pick<VoiceUi, "asking">;
  set(change: Pick<VoiceUi, "asking">, focus?: string): void;
}

export const loadFor = (s: Pick<Screen, "models">, q: LoadQuery): Load => loadOf(s.models.view(), q, s.models.asked());

export function modelNote(s: Pick<Screen, "models" | "island">, m: Pick<VoiceModel, "id" | "sizeMb">): HTMLElement {
  const read = (): string => loadNote(loadFor(s, { ids: [m.id] })) || (m.sizeMb > 0 ? formatSize(m.sizeMb) : "Built into macOS");
  return s.island(read, () => h("span", { text: read() }));
}

const run = (work: Promise<void>): void => background(work, "settings/voice/load-control");

interface Act {
  text: string;
  look: "main" | "quiet" | "danger";
  name: string;
  about: string;
  press(): void;
}

const LOOKS: Readonly<Record<LoadControl["look"], Readonly<Record<Act["look"], ButtonOptions>>>> = {
  row: { main: { kind: "primary" }, quiet: {}, danger: { kind: "danger" } },
  tile: { main: { kind: "link", size: "small" }, quiet: { kind: "link", size: "small" }, danger: { kind: "link", size: "small", tone: "danger" } },
};

function progress(s: LoadScreen, c: LoadControl): HTMLElement {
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

function parts(s: LoadScreen, c: LoadControl, load: Load): (Node | null)[] {
  const name = `load ${c.key}`;
  const word = (text: string, className = "v-state"): HTMLElement => h("span", { className, text });
  const act = ({ text, look, name, about, press }: Act): HTMLButtonElement => button(text, { ...LOOKS[c.look][look], onClick: press, attrs: { name, "aria-label": about } });
  const download = (text: string, ids: readonly string[], mb: number): HTMLElement => {
    const b = act({ text, look: "main", name, about: `${text} ${c.what}, ${formatSize(mb)}`, press: () => run(s.models.download(ids)) });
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
      return [progress(s, c), act({ text: "Stop", look: "quiet", name, about: `Stop downloading ${c.what}`, press: () => run(s.models.stop(load.ids)) })];
    case "here": {
      const ask = `ask ${c.key}`;
      if (s.ui.asking !== c.key) {
        return [word(loadNote(load)), act({ text: "Delete", look: "danger", name, about: `Delete ${c.what}`, press: () => s.set({ asking: c.key }, name) })];
      }
      return [
        h("span", { className: "v-state", text: `Free up ${formatSize(load.mb)}?`, attrs: { "data-question": "" } }),
        act({ text: "Delete", look: "danger", name: ask, about: `Delete ${c.what} from this Mac`, press: () => { s.set({ asking: null }, name); run(s.models.remove(load.ids)); } }),
        act({ text: "Keep", look: "quiet", name, about: `Keep ${c.what}`, press: () => s.set({ asking: null }, name) }),
      ];
    }
  }
}

export function loadControl(s: LoadScreen, c: LoadControl): HTMLElement {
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
