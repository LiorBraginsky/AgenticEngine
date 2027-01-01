import type { ModelState, VoiceModelsView, VoiceSampleReply, VoiceServiceView, VoiceServiceVoicesReply } from "@agentic/contracts";
import type { Page } from "playwright-core";
import type { Engine } from "../harness.js";

const MB = 1_000_000;

export const CLOUD_SERVICES: VoiceServiceView[] = [
  { id: "northwind", label: "Northwind Voice", hears: true, speaks: true, listsVoices: true, keyPage: "https://northwind.invalid/keys", key: "present", connected: true },
  { id: "larkspur", label: "Larkspur", hears: true, speaks: false, listsVoices: false, note: "Needs an API key of its own.", keyPage: "http://larkspur.invalid/keys", key: "missing", connected: false },
  { id: "own", label: "Custom provider", hears: true, speaks: true, listsVoices: false, custom: true, note: "Any server with the common speech address.", key: "missing", connected: false },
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
}

export interface VoiceTraffic {
  posts: { path: string; body: unknown }[];
  set(states: Record<string, ModelState>): void;
}

export async function fakeVoice(e: Engine, { services = [], states = {} }: VoiceFixture = {}): Promise<VoiceTraffic> {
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
    try {
      return await route.fulfill({ headers: cors, status: new URL(route.request().url()).pathname.endsWith("download") ? 202 : 200, json: await models(route) });
    } catch (err) {
      if (!/disposed|closed/.test(String(err))) throw err;
    }
  });
  await e.context.route((u) => u.pathname === "/settings/voice-services", (route) => (route.request().method() === "GET" ? route.fulfill({ headers: cors, json: { services } }) : route.fallback()));
  await e.context.route((u) => u.pathname === "/settings/voice-services/voices", (route) => (route.request().method() === "GET" ? route.fulfill({ headers: cors, json: VOICES }) : route.fallback()));
  await e.context.route((u) => u.pathname === "/settings/voice-sample", (route) => (route.request().method() === "GET" ? route.fulfill({ headers: cors, json: SAMPLE }) : route.fallback()));
  return { posts, set: (next) => { now = next; } };
}

export const installed = (sizeMb: number): ModelState => ({ state: "installed", bytes: sizeMb * MB });

export async function openVoiceService(s: Page, id: string): Promise<void> {
  await s.locator('[name="connect-service"]').click();
  await s.locator(`[name="open speech:${id}"]`).click();
}

export async function backToVoice(s: Page): Promise<void> {
  await s.locator("#settings-back").click();
  await s.locator("#settings-title").getByText("Connect a service").waitFor();
  await s.locator("#settings-back").click();
  await s.locator("#settings-title").getByText("Voice and language").waitFor();
}
