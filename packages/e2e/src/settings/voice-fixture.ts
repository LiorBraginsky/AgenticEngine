import type { ModelState, SettingsView, VoiceModelsView, VoiceSampleReply, VoiceServiceView, VoiceServiceVoicesReply } from "@agentic/contracts";
import type { Engine } from "../harness.js";

const MB = 1_000_000;

export const CLOUD_SERVICES: VoiceServiceView[] = [
  { id: "northwind", label: "Northwind Voice", hears: true, speaks: true, listsVoices: true, keyPage: "https://northwind.invalid/keys", key: "present", connected: true },
  { id: "larkspur", label: "Larkspur", hears: true, speaks: false, listsVoices: false, keyPage: "http://larkspur.invalid/keys", key: "missing", connected: false },
  { id: "own", label: "Custom provider", hears: true, speaks: true, listsVoices: false, custom: true, key: "missing", connected: false },
];

const VOICES: VoiceServiceVoicesReply = {
  reachable: true,
  voices: [
    { id: "v1", name: "Ada", note: "warm, low", sample: true },
    { id: "v2", name: "Bruno", note: "calm, soft", sample: true },
    { id: "v3", name: "Clio", note: "bright, quick", sample: false },
  ],
};

const SAMPLE: VoiceSampleReply = { ok: false, reason: "unavailable" };

export interface VoiceFixture {
  services?: VoiceServiceView[];
  states?: Record<string, ModelState>;
  voicesOf?: string;
}

export interface VoiceTraffic {
  posts: { path: string; body: unknown }[];
  set(states: Record<string, ModelState>): void;
}

export function withVoices(view: SettingsView, model: string | undefined): SettingsView {
  if (model === undefined) return view;
  const voiceModels = view.catalog.voiceModels.map((m) => (m.id !== model ? m : {
    ...m,
    defaultVoice: "one",
    voices: [
      { id: "one", label: "Voice one", lang: "en" as const, gender: "neutral" as const, license: "CC0", credit: "Read by a volunteer, CC0." },
      { id: "two", label: "Voice two", lang: "uk" as const, gender: "neutral" as const, license: "CC0" },
    ],
  }));
  return { ...view, catalog: { ...view.catalog, voiceModels } };
}

export async function fakeVoice(e: Engine, { services = [], states = {}, voicesOf }: VoiceFixture = {}): Promise<VoiceTraffic> {
  const base = `http://127.0.0.1:${e.port}`;
  const cors = { "access-control-allow-origin": "*" };
  const posts: VoiceTraffic["posts"] = [];
  let now = states;
  const models = async (route: { fetch(o: { url: string; method: string; postData?: string }): Promise<{ json(): Promise<unknown> }> }): Promise<VoiceModelsView> => {
    const view = (await (await route.fetch({ url: `${base}/settings/voice-models`, method: "GET" })).json()) as VoiceModelsView;
    const all = { ...Object.fromEntries([...view.models, ...view.helpers].map((m): [string, ModelState] => [m.id, m.sizeMb === 0 ? { state: "builtin" } : { state: "missing", bytes: 0 }])), ...now };
    const usedBytes = Object.values(all).reduce((sum, s) => sum + (s.state === "installed" ? s.bytes : 0), 0);
    return { ...view, canDownload: true, states: all, usedBytes };
  };
  await e.context.route((u) => u.pathname.startsWith("/settings/voice-models"), async (route) => {
    const method = route.request().method();
    if (method === "OPTIONS") return route.fallback();
    if (method === "POST") posts.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() as unknown });
    return route.fulfill({ headers: cors, status: new URL(route.request().url()).pathname.endsWith("download") ? 202 : 200, json: await models(route) });
  });
  await e.context.route((u) => u.pathname === "/settings/voice-services", (route) => (route.request().method() === "GET" ? route.fulfill({ headers: cors, json: { services } }) : route.fallback()));
  await e.context.route((u) => u.pathname === "/settings/voice-services/voices", (route) => (route.request().method() === "GET" ? route.fulfill({ headers: cors, json: VOICES }) : route.fallback()));
  await e.context.route((u) => u.pathname === "/settings/voice-sample", (route) => (route.request().method() === "GET" ? route.fulfill({ headers: cors, json: SAMPLE }) : route.fallback()));
  if (voicesOf !== undefined) {
    await e.context.route((u) => u.pathname === "/settings", async (route) => {
      const res = await route.fetch({ url: `${base}/settings` });
      return route.fulfill({ response: res, ...(res.ok() && route.request().method() !== "OPTIONS" ? { json: withVoices((await res.json()) as SettingsView, voicesOf) } : {}) });
    });
  }
  return { posts, set: (next) => { now = next; } };
}

export const installed = (sizeMb: number): ModelState => ({ state: "installed", bytes: sizeMb * MB });
