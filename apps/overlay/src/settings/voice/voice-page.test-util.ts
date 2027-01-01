import { DEFAULT_STT, recommendedVoice, VOICE_MODELS, type VoiceServiceView, type VoiceServiceVoicesReply } from "@agentic/contracts";
import { pressKey } from "../../ui/dropdown/dropdown.test-util.js";
import { createFallbackSlots } from "../../voice/fallback.js";
import type { SettingsApiDeps } from "../api.js";
import { createSettingsController } from "../controller.js";
import { revisioned, sampleView } from "../fixtures.test-util.js";
import type { ModelState, SettingsView, VoiceModel, VoiceModelsView } from "../types.js";
import type { VoiceSettings } from "./choices.js";
import { createVoiceLive, type VoiceLive } from "./live.js";
import { VOICE_PARTS } from "./page.js";

export const HELPER = { id: "ear-helper", label: "Ear helper", sizeMb: 10, license: "MIT" };

export function voiceLive(api: SettingsApiDeps, extra: { open?: (page: string) => void; openLibrary?: () => void; openVoice?: () => void; openConnect?: () => void; openService?: (page: string) => void; setTimer?: (fn: () => void) => unknown; clearTimer?: () => void } = {}): VoiceLive {
  const live: VoiceLive = createVoiceLive({
    api,
    draw: VOICE_PARTS,
    fallbacks: createFallbackSlots((model) => live.retry(model)),
    orb: { el: document.createElement("div"), wake: () => undefined },
    openLibrary: () => undefined,
    ...extra,
  });
  return live;
}

export interface OpenOptions {
  voice?: Partial<VoiceSettings>;
  models?: readonly VoiceModel[];
  states?: Record<string, ModelState>;
  view?: Partial<VoiceModelsView>;
  services?: VoiceServiceView[];
  voices?: VoiceServiceVoicesReply;
  sample?: unknown;
  isDown?: boolean;
  refuseSave?: (voice: VoiceSettings) => boolean;
  answer?: (path: string, body: unknown) => Response | undefined;
  clock?: boolean;
}

export const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });

const pages = new Set<() => void>();
export function closePages(): void {
  for (const close of pages) close();
  pages.clear();
  document.querySelector("dialog")?.remove();
}

export async function openVoice(o: OpenOptions = {}) {
  const models = o.models ?? VOICE_MODELS;
  const start: SettingsView = sampleView();
  start.catalog.voiceModels = [...models];
  start.settings.voice = { ...start.settings.voice, enabled: true, stt: DEFAULT_STT, tts: { default: "macos-say", languages: { en: recommendedVoice("en") } }, ...o.voice };
  const engine = revisioned(start);
  let states = o.states ?? {};
  let up = o.isDown !== true;
  const posts: { path: string; body: unknown }[] = [];
  const gets: string[] = [];
  const modelsView = (): VoiceModelsView => ({
    canDownload: true,
    inUse: [],
    models: [...models],
    helpers: [HELPER],
    usedBytes: 0,
    ...o.view,
    states: {
      ...Object.fromEntries(models.map((m): [string, ModelState] => [m.id, m.sizeMb === 0 ? { state: "builtin" } : { state: "missing", bytes: 0 }])),
      [HELPER.id]: { state: "installed", bytes: 1 },
      ...states,
    },
  });
  const fetchFn: SettingsApiDeps["fetchFn"] = async (url, init) => {
    const { pathname, search } = new URL(url);
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as unknown;
      posts.push({ path: pathname, body });
      const own = o.answer?.(pathname, body);
      if (own !== undefined) return own;
      if (pathname === "/settings/key") return json(200, start);
      return json(pathname.endsWith("download") ? 202 : 200, modelsView());
    }
    if (pathname === "/settings" && init?.method === "PUT" && o.refuseSave?.((JSON.parse(String(init.body)) as SettingsView["settings"]).voice) === true) return json(400, { error: "invalid", issues: [{ path: "voice.cloud", message: "refused" }] });
    if (pathname === "/settings") {
      if (init?.method === "PUT") await slow;
      return engine.fetchFn(url, init);
    }
    gets.push(`${pathname}${search}`);
    if (!up) return json(500, {});
    if (pathname === "/settings/voice-models") return json(200, modelsView());
    if (pathname === "/settings/voice-services") return json(200, { services: o.services ?? [] });
    if (pathname === "/settings/voice-services/voices") return json(200, o.voices ?? { reachable: true, voices: [] });
    if (pathname === "/settings/voice-sample") return json(200, o.sample ?? { ok: false, reason: "unavailable" });
    return json(404, {});
  };
  const api: SettingsApiDeps = { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000 };
  const timers: (() => void)[] = [];
  let slow: Promise<void> | undefined;
  const clock = createClock();
  let opened = 0;
  let toVoice = 0;
  const fixed: string[] = [];
  const doors: string[] = [];
  const live = voiceLive(api, {
    openLibrary: () => { opened++; },
    open: (page) => { doors.push(page); },
    openVoice: () => { toVoice++; },
    openConnect: () => { fixed.push("connect"); },
    openService: (page) => { fixed.push(page); },
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => { timers.length = 0; },
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const c = createSettingsController({ api, root: host, voice: live, onSaved: (settings) => live.saved(settings), ...(o.clock === true ? { timers: clock } : {}) });
  pages.add(() => { live.destroy(); host.remove(); });
  live.refresh();
  await c.load();
  await settle();

  const main = (): HTMLElement => host.querySelector<HTMLElement>('.st-page[data-tab="voice"]')!;
  const at = (tab: string) => (): HTMLElement => host.querySelector<HTMLElement>(`.st-page[data-tab="${tab}"]`)!;
  const [library, languages, listens, speaks] = [at("get-voice"), at("languages"), at("listens"), at("speaks")];
  const named = (name: string): HTMLElement => {
    const found = [...host.querySelectorAll<HTMLElement>("[name]")].find((n) => n.getAttribute("name") === name);
    if (found === undefined) throw new Error(`no control named ${name}`);
    return found;
  };
  const openList = (): HTMLElement | null => host.querySelector<HTMLElement>(".dd-panel[data-open]");
  const pickRow = (id: string): HTMLElement => {
    const found = [...(openList()?.querySelectorAll<HTMLElement>("[data-pick]") ?? [])].find((n) => n.dataset["pick"] === id);
    if (found === undefined) throw new Error(`no row ${id} in an open list`);
    return found;
  };
  const click = async (name: string): Promise<void> => {
    (name.startsWith("pick ") ? pickRow(name.slice(5)) : named(name)).click();
    await settle();
  };
  return {
    host, main, library, languages, listens, speaks, named, click, openList, pickRow, posts, gets, timers, live, c,
    voice: () => engine.get().voice,
    saves: () => engine.puts.filter((x) => x.status === 200).length,
    hold: (until: Promise<void>) => { slow = until; },
    pass: (ms: number) => clock.pass(ms),
    elsewhere: (change: (settings: SettingsView["settings"]) => void) => {
      const next = structuredClone(engine.get());
      change(next);
      engine.set(next);
    },
    opened: () => opened,
    toVoice: () => toVoice,
    fixed: () => fixed,
    doors: () => doors,
    has: (name: string) => [...host.querySelectorAll("[name]")].some((n) => n.getAttribute("name") === name),
    load: (key: string) => host.querySelector<HTMLElement>(`[data-of="${key}"]`),
    set: (next: Record<string, ModelState>) => { states = next; },
    setUp: (on: boolean) => { up = on; },
    async pick(name: string, value: string) {
      const radio = [...host.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)].find((r) => r.value === value);
      if (radio === undefined) throw new Error(`no ${name} ${value}`);
      radio.checked = true;
      radio.dispatchEvent(new window.Event("change", { bubbles: true }));
      await settle();
      await c.flush();
    },
    async choose(menu: string, id: string) {
      await click(`menu ${menu}`);
      await click(`pick ${id}`);
      await c.flush();
      await settle();
    },
    async type(name: string, value: string) {
      const input = named(name) as HTMLInputElement;
      input.focus();
      input.value = value;
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
      await settle();
    },
    async find(value: string) {
      const input = openList()?.querySelector<HTMLInputElement>(".dd-input");
      if (!input || input.closest("[hidden]") !== null) throw new Error("no search in an open list");
      input.focus();
      input.value = value;
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
      await settle();
    },
    async key(key: string) {
      pressKey(key);
      await settle();
    },
    atKeyboard(): string | null | undefined {
      const id = document.activeElement?.getAttribute("aria-activedescendant");
      return id === null || id === undefined ? id : document.getElementById(id)?.textContent;
    },
    async tick() {
      timers.shift()?.();
      await settle();
    },
  };
}

function createClock() {
  let now = 0;
  const waiting = new Map<object, { at: number; run: () => void }>();
  return {
    set(run: () => void, ms: number): object {
      const id = {};
      if (ms === 0) queueMicrotask(() => { if (waiting.delete(id)) run(); });
      waiting.set(id, { at: now + ms, run });
      return id;
    },
    clear: (id: unknown) => { waiting.delete(id as object); },
    pass(ms: number) {
      now += ms;
      for (const [id, { at, run }] of [...waiting]) if (at <= now && waiting.delete(id)) run();
    },
  };
}

export type VoicePageUnderTest = Awaited<ReturnType<typeof openVoice>>;

export async function settle(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve();
}

export const picks = (p: VoicePageUnderTest): string[] => [...(p.openList()?.querySelectorAll<HTMLElement>("[data-pick]") ?? [])].map((n) => n.dataset["pick"] ?? "");
