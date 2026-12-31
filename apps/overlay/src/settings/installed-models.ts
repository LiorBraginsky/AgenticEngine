import type { VoiceModel } from "@agentic/contracts";
import { button } from "../ui/index.js";
import { loadSettings, type SettingsApiDeps } from "./api.js";
import { h, heading, refill } from "./dom.js";
import { mountEngineModelsPanel } from "./engine-models-panel.js";
import { ENGINE_LOCAL_SERVER, findLocalModels } from "./local-servers.js";
import { macUse, sizeOf, type MacUse } from "./mac-row.js";
import { modelRows } from "./model-service.js";
import { parseRef } from "./refs.js";
import type { EngineModelEntry, EngineModelsView, SettingsView } from "./types.js";
import type { VoiceSettings } from "./voice/choices.js";
import { IN_USE, loadControl, type LoadScreen } from "./voice/load-control.js";
import { languagesText } from "./voice/models-text.js";
import { isInUse, whatStops } from "./voice/what-stops.js";

export type MoreOf = "think" | VoiceModel["stage"];

export interface VoiceHere {
  loads: LoadScreen;
  voice: VoiceSettings;
}

export interface InstalledModelsDeps {
  api: SettingsApiDeps;
  schedule?: (run: () => void) => () => void;
  onUse?: (use: MacUse) => void;
  onMore?: (kind: MoreOf) => void;
  stops?: (model: EngineModelEntry) => string;
  voice?: () => VoiceHere | undefined;
}

export interface InstalledModels {
  refresh(): Promise<void>;
  recheck(): void;
  redraw(): void;
  view(): EngineModelsView | undefined;
  destroy(): void;
}

const EMPTY = "Nothing here yet.";
const TITLES: Readonly<Record<MoreOf, string>> = { think: "Thinking", stt: "Listening", tts: "Speaking" };

export function stopsThinking(view: SettingsView | undefined, { file }: EngineModelEntry): string {
  const own = view === undefined ? undefined : modelRows(view).find(({ ref }) => { const r = parseRef(ref); return r?.endpoint === ENGINE_LOCAL_SERVER && `${r.model}.gguf` === file; });
  return own === undefined ? "Nothing you chose uses it." : `${own.name} stays in your list, but it can't answer you until you download it again.`;
}

export const voiceHere = (loads: LoadScreen, { settings: { voice } }: SettingsView): VoiceHere => ({ loads: { ...loads, stops: (ids) => whatStops(voice, ids), isInUse: (id) => isInUse(voice, loads.models.view(), id) }, voice });

function voiceRow({ loads }: VoiceHere, { id, label, languages }: VoiceModel): HTMLElement {
  const state = loads.models.view()?.states[id];
  const failed = loads.models.failed(id);
  const here = state?.state === "installed" ? sizeOf(state.bytes) : "";
  return h("div", { className: "em-row", attrs: { "data-model": id, "data-item": `mac ${id}` } }, [
    h("span", { className: "em-name", text: label }),
    h("span", { className: "hint", text: `${loads.isInUse(id) ? `${IN_USE}. ` : ""}${languagesText(languages)}` }),
    h("div", { className: "row" }, [loadControl(loads, { key: `mac ${id}`, look: "row", what: label, ids: [id], here })]),
    failed === "" ? null : h("p", { className: "error", attrs: { role: "alert", "data-note": "failed" }, text: failed }),
  ]);
}

export function mountInstalledModels(el: HTMLElement, deps: InstalledModelsDeps): InstalledModels {
  let run = 0;
  let view: EngineModelsView | undefined;
  let shownVoice = "";
  const others = h("div", { className: "em-others", attrs: { "data-panel": "other-apps" } });
  const sum = h("p", { className: "st-lead", attrs: { "data-note": "disk" } });
  const thinkingNote = h("p", { className: "hint", attrs: { "data-note": "thinking" } });
  const lists = { stt: h("div"), tts: h("div") };
  const more = (kind: MoreOf): HTMLButtonElement => button("Get more", { kind: "link", className: "link", onClick: () => deps.onMore?.(kind), attrs: { name: `more ${kind}`, "data-item": `more ${kind}`, "aria-label": `Get more, ${TITLES[kind]}`, "data-action": `more-${kind}` } });
  const links = { think: more("think"), stt: more("stt"), tts: more("tts") };

  const block = (kind: MoreOf, children: HTMLElement[]): HTMLElement =>
    h("section", { className: "card", attrs: { "aria-label": TITLES[kind], "data-kind": kind } }, [heading(TITLES[kind], links[kind]), h("div", { className: "card-body" }, children)]);

  function sync(): void {
    const voice = deps.voice?.();
    const heard = voice?.loads.models.view() ?? null;
    const use = macUse(view, heard);
    sum.textContent = `Free and private.${use.bytes > 0 && !use.unfinished ? ` These models take ${sizeOf(use.bytes)}.` : ""}`;
    const own = macUse(view, null);
    const isEmpty = panel.count() === 0 && others.childElementCount === 0;
    thinkingNote.textContent = own.unfinished ? `An unfinished download takes ${sizeOf(own.bytes)}. Download that model again to replace it.` : isEmpty ? `${EMPTY} If yours are in another app, open that app.` : "";
    thinkingNote.hidden = thinkingNote.textContent === "";
    links.think.hidden = view?.canDownload !== true;
    links.stt.hidden = links.tts.hidden = heard?.canDownload !== true;
    deps.onUse?.(use);
  }

  function drawVoice(): void {
    const now = deps.voice?.();
    const heard = now?.loads.models.view();
    if (now === undefined || heard === null || heard === undefined) return;
    const next = JSON.stringify([heard.states, heard.canDownload, heard.inUse, heard.models.map((m) => now.loads.models.failed(m.id)), now.voice]);
    if (next === shownVoice) return;
    shownVoice = next;
    const here = heard.models.filter((m) => !["missing", "builtin"].includes(heard.states[m.id]?.state ?? "missing"));
    for (const stage of ["stt", "tts"] as const) {
      const rows = here.filter((m) => m.stage === stage).map((m) => voiceRow(now, m));
      refill(lists[stage], rows.length === 0 ? [h("p", { className: "hint", text: EMPTY })] : rows);
    }
  }

  const redraw = (): void => {
    drawVoice();
    sync();
  };

  const panel = mountEngineModelsPanel({
    api: deps.api,
    shows: "here",
    onInstalled: () => {},
    onResize: () => sync(),
    onView: (v) => { view = v; },
    ...(deps.stops ? { stops: deps.stops } : {}),
    ...(deps.schedule ? { schedule: deps.schedule } : {}),
  });
  el.replaceChildren(sum, block("think", [thinkingNote, panel.el, others]), block("stt", [lists.stt]), block("tts", [lists.tts]));
  redraw();

  async function listOthers(): Promise<void> {
    const mine = ++run;
    const settings = await loadSettings(deps.api);
    if (settings.kind !== "ok") return;
    const servers = (settings.view.catalog.localServers ?? []).filter((s) => s.name !== ENGINE_LOCAL_SERVER);
    const found = await findLocalModels(deps.api, servers);
    if (mine !== run) return;
    const rows = found.filter((f) => f.result.reachable && f.result.models.length > 0);
    others.replaceChildren(
      ...(rows.length === 0
        ? []
        : [
            h("p", { className: "hint", text: "In other apps. Engine can use them; delete them in that app." }),
            ...rows.map((f) =>
              h("div", { className: "em-row", attrs: { "data-server": f.server.name } }, [
                h("span", { className: "em-name", text: f.server.label }),
                h("span", { className: "hint", text: f.result.reachable ? f.result.models.join(", ") : "" }),
              ]),
            ),
          ]),
    );
    sync();
  }

  return {
    async refresh() {
      panel.refresh();
      await listOthers();
    },
    recheck: panel.refresh,
    redraw,
    view: () => view,
    destroy() {
      run++;
      panel.destroy();
      el.replaceChildren();
    },
  };
}
