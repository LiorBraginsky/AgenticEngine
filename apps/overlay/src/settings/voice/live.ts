import { background } from "../../lifecycle/background.js";
import type { SettingsApiDeps } from "../api.js";
import { controlOf } from "../../ui/index.js";
import { h } from "../dom.js";
import type { EngineSettings, SettingsView } from "../types.js";
import type { Callbacks } from "../ui-types.js";
import type { VoiceSettings } from "./choices.js";
import { createVoiceModels, type VoiceModelsStore } from "./models-store.js";
import { createPlayer, type Player } from "./player.js";
import { createServices, type ServicesStore } from "./services-store.js";
import type { StageOrb } from "./stage-orb.js";

export interface ConnectForm {
  service: string;
  key: string;
  baseUrl: string;
  hearModel: string;
  speakModel: string;
  voice: string;
  note: string;
  saving: boolean;
}

export interface VoiceUi {
  open: string | null;
  asking: string | null;
  adding: string | null;
  connecting: ConnectForm | null;
  library: "stt" | "tts";
}

export interface Screen {
  readonly view: SettingsView;
  readonly draft: EngineSettings;
  readonly voice: VoiceSettings;
  readonly ui: VoiceUi;
  readonly api: SettingsApiDeps;
  readonly models: VoiceModelsStore;
  readonly services: ServicesStore;
  readonly player: Player;
  readonly fallbacks: (lang: string) => HTMLElement;
  readonly orb: StageOrb;
  edit(change: (voice: VoiceSettings) => void, focus?: string): void;
  set(change: Partial<VoiceUi>, focus?: string): void;
  island(key: () => string, draw: () => HTMLElement): HTMLElement;
  fetch(ids: readonly string[]): void;
  flush(): Promise<boolean>;
  openLibrary(): void;
}

export type VoicePart = "main" | "library";
export type DrawVoice = (screen: Screen) => (Node | null)[];

export interface VoiceLiveDeps {
  api: SettingsApiDeps;
  draw: Readonly<Record<VoicePart, DrawVoice>>;
  fallbacks: { slot(lang: string): HTMLElement; update(view: NonNullable<ReturnType<VoiceModelsStore["view"]>>): void };
  orb: StageOrb;
  openLibrary(): void;
  flush(): Promise<boolean>;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface VoiceLive {
  show(part: VoicePart, view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement;
  refresh(): void;
  retry(model: string): void;
  hush(): void;
  destroy(): void;
}

const POPOVER = "[data-popover]";
type Named = HTMLElement & Partial<HTMLInputElement>;

const byName = (host: HTMLElement, name: string): Named | undefined =>
  [...host.querySelectorAll<Named>("[name]")].find((n) => n.getAttribute("name") === name && (n.type !== "radio" || n.checked === true));

function keepingFocus(host: HTMLElement, redraw: () => void): void {
  const holder = document.activeElement;
  const active = controlOf(holder) as Named | null;
  const name = active !== null && host.contains(active) ? active.getAttribute("name") : null;
  const caret = typeof active?.selectionStart === "number" ? active.selectionStart : null;
  const scroll = host.querySelector(`${POPOVER} [data-scroll]`)?.scrollTop ?? 0;
  redraw();
  const list = host.querySelector(`${POPOVER} [data-scroll]`);
  if (list !== null) list.scrollTop = scroll;
  if (name === null || document.activeElement === holder || document.activeElement?.getAttribute("name") === name) return;
  const again = byName(host, name);
  again?.focus({ preventScroll: true });
  if (caret !== null && again?.matches("input:not([type=radio], [type=checkbox])")) again.setSelectionRange?.(caret, caret);
}

interface Island {
  el: HTMLElement;
  key: string;
  read(): string;
  draw(): HTMLElement;
}

export function createVoiceLive(deps: VoiceLiveDeps): VoiceLive {
  const hosts: Record<VoicePart, HTMLElement> = { main: h("div", { className: "v-page" }), library: h("div", { className: "v-page" }) };
  const islands: Record<VoicePart, Island[]> = { main: [], library: [] };
  let drawing: VoicePart = "main";
  let last: { view: SettingsView; draft: EngineSettings; cb: Callbacks } | null = null;
  let ui: VoiceUi = { open: null, asking: null, adding: null, connecting: null, library: "stt" };

  const timers = { ...(deps.setTimer ? { setTimer: deps.setTimer } : {}), ...(deps.clearTimer ? { clearTimer: deps.clearTimer } : {}) };
  const models = createVoiceModels({ api: deps.api, onChange: () => { onModels(); }, ...timers });
  const services = createServices({ api: deps.api, onChange: onServices, ...timers });
  const player = createPlayer({ api: deps.api, onChange: () => { update(); } });

  function island(read: () => string, draw: () => HTMLElement): HTMLElement {
    const mine = islands[drawing];
    const one: Island = { read, draw, key: read(), el: draw() };
    mine.push(one);
    return one.el;
  }

  function updatePart(part: VoicePart): void {
    const host = hosts[part];
    drawing = part;
    if (host.isConnected) islands[part] = islands[part].filter((i) => i.el.isConnected);
    for (const one of [...islands[part]]) {
      if (!host.contains(one.el)) continue;
      const now = one.read();
      if (now === one.key) continue;
      const next = one.draw();
      one.key = now;
      one.el.replaceWith(next);
      one.el = next;
    }
  }

  function update(): void {
    if (last === null) return;
    for (const part of ["main", "library"] as const) keepingFocus(hosts[part], () => updatePart(part));
  }

  function onServices(): void {
    if (services.list().length > 0 || last?.draft.voice.mode === "cloud") paint();
  }

  function onModels(): void {
    const view = models.view();
    if (view !== null) deps.fallbacks.update(view);
    update();
  }

  function screen(now: NonNullable<typeof last>): Screen {
    return {
      ...now, voice: now.draft.voice, ui, api: deps.api, models, services, player, orb: deps.orb, island,
      fallbacks: (lang) => deps.fallbacks.slot(lang),
      openLibrary: deps.openLibrary,
      flush: deps.flush,
      fetch(ids) {
        const view = models.view();
        if (view?.canDownload !== true) return;
        const missing = ids.filter((id) => ["missing", "failed"].includes(view.states[id]?.state ?? ""));
        if (missing.length > 0) background(models.download(missing), "settings/voice");
      },
      edit(change, focus) {
        ui = { ...ui, open: null, asking: null, adding: null };
        now.cb.edit((d) => change(d.voice));
        focusOn(focus);
      },
      set(change, focus) {
        ui = { ...ui, ...change };
        paint();
        focusOn(focus);
      },
    };
  }

  function focusOn(name: string | undefined): void {
    if (name === undefined) return;
    for (const host of Object.values(hosts)) byName(host, name)?.focus();
  }

  function fill(part: VoicePart): void {
    if (last === null) return;
    drawing = part;
    islands[part] = [];
    const now = screen(last);
    hosts[part].replaceChildren(...deps.draw[part](now).filter((n): n is Node => n !== null));
  }

  function paint(): void {
    for (const part of ["main", "library"] as const) keepingFocus(hosts[part], () => fill(part));
  }

  function closeMenu(e: Event): void {
    const target = e.target;
    if (ui.open === null || !(target instanceof Node)) return;
    if ([...document.querySelectorAll("[data-menu]")].some((menu) => menu.contains(target))) return;
    ui = { ...ui, open: null };
    for (const host of Object.values(hosts)) {
      for (const pop of host.querySelectorAll(POPOVER)) pop.remove();
      for (const b of host.querySelectorAll("[data-menu] > [aria-expanded=true]")) b.setAttribute("aria-expanded", "false");
    }
  }
  document.addEventListener("pointerdown", closeMenu);

  function hush(): void {
    player.stop();
    update();
  }
  const hidden = (): void => { if (document.hidden) hush(); };
  document.addEventListener("visibilitychange", hidden);

  return {
    show(part, view, draft, cb) {
      last = { view, draft, cb };
      fill(part);
      return hosts[part];
    },
    refresh() {
      player.forget();
      background(models.refresh(), "settings/voice");
      background(services.refresh(), "settings/voice");
    },
    retry: (model) => background(models.download([model]), "settings/voice"),
    hush,
    destroy() {
      models.destroy();
      services.destroy();
      player.stop();
      document.removeEventListener("pointerdown", closeMenu);
      document.removeEventListener("visibilitychange", hidden);
    },
  };
}
