import type { VoiceServiceView } from "@agentic/contracts";
import { background } from "../../lifecycle/background.js";
import type { SettingsApiDeps } from "../api.js";
import { controlOf, pickList, type PickList, type PickListOptions } from "../../ui/index.js";
import { knownBadge } from "../data-line.js";
import { dataConditionOf } from "../data-notice.js";
import { h } from "../dom.js";
import { formatSize } from "../../onboarding/language.js";
import { serviceAt, type Service } from "../model-service.js";
import { hasChat, pageIdOf } from "../service-offer.js";
import { NOTHING_KNOWN, type ServiceState } from "../remote-models.js";
import type { EngineSettings, SettingsView } from "../types.js";
import type { Callbacks, Told } from "../ui-types.js";
import { toldAfter } from "./both-jobs.js";
import type { VoiceSettings } from "./choices.js";
import { loadOf } from "./load.js";
import { createVoiceModels, type VoiceModelsStore } from "./models-store.js";
import { searchableServices } from "./pick.js";
import { createPlayer, type Player } from "./player.js";
import { createServices, type ServicesStore } from "./services-store.js";
import type { StageOrb } from "./stage-orb.js";
import { isInUse, whatStops } from "./what-stops.js";

export interface VoiceUi {
  library: "stt" | "tts";
  find: string;
  mine: boolean;
  findVoice: string;
}

export type ServiceName = Pick<VoiceServiceView, "id" | "label">;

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
  list(options: PickListOptions): HTMLElement;
  fetch(ids: readonly string[]): void;
  open(page: VoiceDoor): void;
  openLibrary(kind?: VoiceUi["library"], from?: string): void;
  openService(service: ServiceName): void;
  openConnect(): void;
  openVoice(): void;
  openSent(provider: string): void;
  stateOf(provider: string): ServiceState;
  stops(ids: readonly string[]): string;
  isInUse(id: string): boolean;
}

export type VoiceDoor = "languages" | "listens" | "speaks";

const PARTS = ["main", "languages", "listens", "speaks", "library"] as const;
export type VoicePart = (typeof PARTS)[number];
export type DrawVoice = (screen: Screen) => (Node | null)[];

export interface VoiceLiveDeps {
  api: SettingsApiDeps;
  draw: Readonly<Record<VoicePart, DrawVoice>>;
  fallbacks: { slot(lang: string): HTMLElement; update(view: NonNullable<ReturnType<VoiceModelsStore["view"]>>): void };
  orb: StageOrb;
  open?(page: VoiceDoor): void;
  openLibrary(from: string): void;
  openConnect?(): void;
  openVoice?(): void;
  openService?(page: string, service: Service): void;
  openSent?(view: SettingsView, provider: string): void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface VoiceLive {
  show(part: VoicePart, view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement;
  browse(kind: VoiceUi["library"], from?: string): void;
  redraw(): void;
  opened(part: VoicePart): void;
  left(): void;
  saved(settings: EngineSettings): void;
  told(before: EngineSettings, after: EngineSettings): Told | undefined;
  refresh(): void;
  recheck(): void;
  retry(model: string): void;
  hush(): void;
  destroy(): void;
}

export const GET_VOICE = "get-voice";
const NO_FILTER = { find: "", mine: false, findVoice: "" } as const satisfies Partial<VoiceUi>;
const each = <T>(make: () => T): Record<VoicePart, T> => ({ main: make(), languages: make(), listens: make(), speaks: make(), library: make() });

type Named = HTMLElement & Partial<HTMLInputElement>;

const byName = (host: HTMLElement, name: string): Named | undefined =>
  [...host.querySelectorAll<Named>("[name]")].find((n) => n.getAttribute("name") === name && (n.type !== "radio" || n.checked === true));

function keepingFocus(host: HTMLElement, redraw: () => void): void {
  const holder = document.activeElement;
  const active = controlOf(holder) as Named | null;
  const name = active !== null && host.contains(active) ? active.getAttribute("name") : null;
  const caret = typeof active?.selectionStart === "number" ? active.selectionStart : null;
  redraw();
  if (name === null || document.activeElement === holder || document.activeElement?.getAttribute("name") === name) return;
  const again = byName(host, name);
  again?.focus({ preventScroll: true });
  if (caret !== null && again?.matches("input:not([type=radio], [type=checkbox])")) again.setSelectionRange?.(caret, caret);
}

function closeAll(lists: Iterable<PickList>): void {
  for (const one of lists) one.close();
}

interface Island {
  el: HTMLElement;
  key: string;
  read(): string;
  draw(): HTMLElement;
}

export function createVoiceLive(deps: VoiceLiveDeps): VoiceLive {
  const hosts: Record<VoicePart, HTMLElement> = each(() => h("div", { className: "v-page" }));
  const islands: Record<VoicePart, Island[]> = each(() => []);
  const lists: Record<VoicePart, Map<string, PickList>> = each(() => new Map());
  let last: { view: SettingsView; draft: EngineSettings; cb: Callbacks } | null = null;
  let ui: VoiceUi = { library: "stt", ...NO_FILTER };
  let shown: VoicePart | undefined;

  const timers = { ...(deps.setTimer ? { setTimer: deps.setTimer } : {}), ...(deps.clearTimer ? { clearTimer: deps.clearTimer } : {}) };
  const models = createVoiceModels({ api: deps.api, onChange: () => { onModels(); }, ...timers });
  const services = createServices({ api: deps.api, onChange: onServices, onVoices: () => { update(); }, ...timers });
  const player = createPlayer({ api: deps.api, onChange: () => { update(); } });

  function island(part: VoicePart, read: () => string, draw: () => HTMLElement): HTMLElement {
    const one: Island = { read, draw, key: read(), el: draw() };
    islands[part].push(one);
    return one.el;
  }

  function list(part: VoicePart, before: ReadonlyMap<string, PickList>, options: PickListOptions): HTMLElement {
    const had = lists[part].get(options.name) ?? before.get(options.name);
    had?.update(options);
    const one = had ?? pickList(options);
    lists[part].set(options.name, one);
    return one.el;
  }

  function updatePart(part: VoicePart): void {
    const host = hosts[part];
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
    for (const part of PARTS) keepingFocus(hosts[part], () => updatePart(part));
  }

  function onServices(): void {
    if (services.list().length > 0 || last?.draft.voice.mode === "cloud") paint();
    if (shown === "speaks") askVoices();
  }

  function askVoices(): void {
    if (last === null) return;
    const lists = searchableServices(last.draft.voice, services.list());
    if (lists.length === 0) return;
    services.search(lists, ui.findVoice);
    update();
  }

  function onModels(): void {
    const view = models.view();
    if (view !== null) deps.fallbacks.update(view);
    update();
  }

  function fetch(ids: readonly string[]): void {
    const view = models.view();
    if (view?.canDownload !== true) return;
    const missing = ids.filter((id) => ["missing", "failed"].includes(loadOf(view, { ids: [id] }).at));
    if (missing.length > 0) background(models.download(missing), "settings/voice");
  }

  function told(before: EngineSettings, after: EngineSettings): Told | undefined {
    if (shown !== "listens" && shown !== "speaks") return undefined;
    const helpers = models.view()?.helpers.map((x) => x.id) ?? [];
    const load = loadOf(models.view(), { ids: [], helpers });
    const badgeOf = (x: VoiceServiceView): string => {
      if (x.custom === true || last === null) return "";
      const { keyProvider = "" } = x;
      return knownBadge({ label: x.label, terms: x.terms, condition: dataConditionOf(last.view, keyProvider), state: last.cb.models?.stateOf?.(keyProvider) ?? NOTHING_KNOWN });
    };
    const said = toldAfter({ before, after, badgeOf, page: shown, services: services.list(), earDownload: load.at === "missing" || load.at === "failed" ? formatSize(load.mb) : undefined });
    const more = said?.more;
    if (said === undefined || more === undefined || shown === "listens") return said;
    return { ...said, more: { ...more, press: (next) => { more.press(next); fetch(helpers); } } };
  }

  function screen(now: NonNullable<typeof last>, part: VoicePart, before: ReadonlyMap<string, PickList>): Screen {
    return {
      ...now, voice: now.draft.voice, ui, api: deps.api, models, services, player, orb: deps.orb,
      island: (read, draw) => island(part, read, draw),
      list: (options) => list(part, before, options),
      fallbacks: (lang) => deps.fallbacks.slot(lang),
      open: (page) => deps.open?.(page),
      openLibrary: (kind = ui.library, from) => browse(kind, from),
      openConnect: () => deps.openConnect?.(),
      openVoice: () => deps.openVoice?.(),
      openService: ({ id, label }) => {
        const service = services.list().find((x) => x.id === id);
        const page = pageIdOf(now.view, service ?? { id });
        deps.openService?.(page, service !== undefined && hasChat(now.view, service) ? serviceAt(now.view, page) : { name: label, mark: service?.custom === true ? "plug" : "wave" });
      },
      openSent: (provider) => deps.openSent?.(now.view, provider),
      stateOf: (provider) => now.cb.models?.stateOf?.(provider) ?? NOTHING_KNOWN,
      stops: (ids) => whatStops(now.draft.voice, ids),
      isInUse: (id) => isInUse(now.draft.voice, models.view(), id),
      fetch,
      edit(change, focus) {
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
    for (const host of Object.values(hosts)) byName(host, name)?.focus({ preventScroll: true });
  }

  function fill(part: VoicePart): void {
    if (last === null) return;
    const before = lists[part];
    lists[part] = new Map();
    islands[part] = [];
    const now = screen(last, part, before);
    hosts[part].replaceChildren(...deps.draw[part](now).filter((n): n is Node => n !== null));
    closeAll([...before].filter(([name]) => !lists[part].has(name)).map(([, one]) => one));
  }

  function paint(): void {
    for (const part of PARTS) keepingFocus(hosts[part], () => fill(part));
  }

  function browse(kind: VoiceUi["library"], from = GET_VOICE): void {
    ui = { ...ui, library: kind };
    paint();
    deps.openLibrary(from);
  }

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
    browse,
    told,
    redraw: update,
    opened(part) {
      if (shown !== part && part === "speaks") askVoices();
      shown = part;
    },
    saved(settings) {
      if (last === null) return;
      last = { ...last, view: { ...last.view, settings } };
      for (const part of ["listens", "speaks"] as const) keepingFocus(hosts[part], () => fill(part));
    },
    left() {
      shown = undefined;
      ui = { ...ui, ...NO_FILTER };
      paint();
      hush();
    },
    refresh() {
      player.forget();
      background(models.refresh(), "settings/voice");
      background(services.refresh(), "settings/voice");
    },
    recheck: () => background(models.refresh(), "settings/voice"),
    retry: (model) => background(models.download([model]), "settings/voice"),
    hush,
    destroy() {
      models.destroy();
      services.destroy();
      player.stop();
      for (const part of Object.values(lists)) closeAll(part.values());
      document.removeEventListener("visibilitychange", hidden);
    },
  };
}
