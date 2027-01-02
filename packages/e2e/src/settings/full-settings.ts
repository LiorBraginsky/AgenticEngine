import type { ConnectorView, ConversationReply, EngineModelsView, EngineSettings, FactsReply, NowReply, ProactiveStatus, ProviderEntry, SettingsView, TurnsView, UsageDayRow, UsageDaysReply, UsageRow, VoiceLanguage, VoiceModelsView } from "@agentic/contracts";
import { monthName } from "@agentic/contracts";
import type { Page, Route } from "playwright-core";
import { Engine } from "../harness.js";
import { engineApi } from "../verify/instances.js";

interface Names {
  paid: ProviderEntry;
  local: ProviderEntry;
  house: string;
  ears: string;
  voices: { en: string; uk: string };
  unused: string;
}

const CONNECTORS: ConnectorView[] = [
  {
    id: "notes", name: "Notes", enabled: true, source: "manual", status: "ready", transport: { type: "http", url: "https://notes.invalid/mcp" },
    tools: [
      { name: "find", title: "Find a note", policy: "auto", read_only: true, has_app: false },
      { name: "write", title: "Write a note", policy: "ask", read_only: false, has_app: false },
    ],
  },
  { id: "calendar", name: "Calendar", enabled: true, source: "manual", status: "needs_auth", transport: { type: "http", url: "https://calendar.invalid/mcp" }, tools: [] },
];

const line = (n: number, section: NowReply["lines"][number]["section"], text: string): NowReply["lines"][number] => ({ id: `00000000-0000-4000-8000-00000000000${n}`, section, text, day: "2026-12-24" });
const NOW: NowReply = { on: true, lines: [line(1, "topic", "Choosing a train to Lviv"), line(2, "decided", "Leave in the morning"), line(3, "open", "Which seats are left?")] };

const FACTS: FactsReply = {
  facts: ["Works as a designer.", "Sister's birthday is on 4 March.", "Prefers trains to planes.", "Drinks coffee without sugar."].map((fact, i) => ({
    id: `10000000-0000-4000-8000-00000000000${i}`, fact, provenance: "chat", scope: "global", expiry: null, confidence: 1, authored_by: i === 2 ? "human" : "machine",
  })),
};

const said = (n: number, role: "user" | "assistant", content: string): ConversationReply["messages"][number] => ({ id: `20000000-0000-4000-8000-00000000000${n}`, role, content, created_at: Date.UTC(2026, 11, 24, 9, 40 + n) });
const HISTORY: ConversationReply = {
  messages: [
    { ...said(4, "assistant", "The first carriage has the most left."), actions: [{ kind: "recalled", text: "Prefers trains to planes.", fact_id: "10000000-0000-4000-8000-000000000002" }] },
    said(3, "user", "Which seats are still free?"), said(2, "assistant", "The morning one is cheaper by 12 euros."), said(1, "user", "Compare the two train tickets"),
  ],
  next_before: null,
};

const PROACTIVE: ProactiveStatus = {
  level: "once",
  mutedUntil: "2099-01-01T00:00:00.000Z",
  silenced: [{ key: "reminder:plants", label: "Water the plants", why: "never" }],
  checks: [
    { id: "level", state: "clear", label: "Speaking first is allowed" },
    { id: "quiet_hours", state: "clear", label: "Outside quiet hours" },
    { id: "muted_today", state: "blocked", label: "Not muted for today" },
    { id: "private_audio", state: "unknown", label: "Headphones on, or this place is marked private" },
  ],
};

const at = (minute: number): string => new Date(2026, 11, 24, 9, minute, 12).toISOString();
const turns = ({ house, ears, voices }: Names): TurnsView => ({
  whoAnswers: { agent: "llm", brain: house },
  voice: { enabled: true, stt: ears, tts: voices },
  recentTurns: [
    { at: at(41), kind: "heard", stt: ears, lang: "en" },
    { at: at(41), kind: "answered", agent: "llm", model: house, ok: true, ms: 1240 },
    { at: at(42), kind: "spoke", tts: voices.en, lang: "en" },
  ],
});

function everyDay(row: UsageRow, now: Date): UsageDayRow[] {
  const days = now.getDate();
  const share = (n: number | null, i: number): number => Math.floor(((n ?? 0) * (i + 1)) / days) - Math.floor(((n ?? 0) * i) / days);
  return Array.from({ length: days }, (_, i) => ({
    ...row,
    day: `${monthName(now)}-${String(i + 1).padStart(2, "0")}`,
    calls: share(row.calls, i),
    tokens: { input: share(row.tokens.input, i), output: share(row.tokens.output, i), cacheRead: share(row.tokens.cacheRead, i), cacheWrite: share(row.tokens.cacheWrite, i), unknownCalls: 0 },
    cost: { usd: (row.cost.usd ?? 0) / days, unknownCalls: 0 },
  })).filter((r) => r.calls > 0 || r.cost.usd > 0);
}

const usage = ({ paid, local }: Names, now: Date): UsageDaysReply => {
  const [big = "", small = big] = paid.suggestedModels;
  const row = (model: string, provider: string, activity: UsageRow["activity"], calls: number, [input, output, cacheRead]: [number, number, number], usd: number): UsageRow => ({
    model, provider, activity, billing: usd === 0 ? "local" : "metered", calls, endpoint: usd === 0 ? "house" : null,
    tokens: { input, output, cacheRead, cacheWrite: 0, unknownCalls: 0 }, cost: { usd, unknownCalls: 0 },
  });
  return {
    since: Date.UTC(2026, 11, 1, 12),
    rows: [
      row(big, paid.vendor, "task", 61, [412880, 58214, 1904112], 1.84),
      row(big, paid.vendor, "conversation", 96, [188240, 21930, 640220], 0.79),
      row(small, paid.vendor, "memory", 104, [331904, 40118, 0], 0.05),
      row("house-mini", local.vendor, "conversation", 12, [38120, 4410, 0], 0),
    ].flatMap((r) => everyDay(r, now)),
  };
};

async function fromEngine<T>(e: Engine, method: string, path: string, json?: unknown): Promise<T> {
  const { status, body } = await engineApi<T>(e, method, path, json);
  if (status !== 200) throw new Error(`${method} ${path} answered ${status}`);
  return body;
}

function namesFrom({ providers, voiceModels }: SettingsView["catalog"]): Names {
  const paid = providers.find((p) => p.connection === "api-key" && p.suggestedModels.length > 1);
  const local = providers.find((p) => p.connection === "local");
  const ears = voiceModels.find((m) => m.stage === "stt" && m.isDefault);
  const speaks = (lang: VoiceLanguage): string | undefined => voiceModels.find((m) => m.stage === "tts" && m.sizeMb > 0 && m.languages.includes(lang))?.id;
  const [en, uk] = [speaks("en"), speaks("uk")];
  const unused = voiceModels.find((m) => m.stage === "stt" && m.sizeMb > 0 && !m.isDefault);
  if (!unused || !paid || !local || !ears || en === undefined || uk === undefined) throw new Error("the catalogue has no model for the full settings");
  return { paid, local, house: `${local.vendor}:house-model@studio`, ears: ears.id, voices: { en, uk }, unused: unused.id };
}

async function fillIn(e: Engine): Promise<Names> {
  const { settings, catalog } = await fromEngine<SettingsView>(e, "GET", "/settings");
  const names = namesFrom(catalog);
  const { paid, house, voices } = names;
  const full: EngineSettings = {
    ...settings,
    models: { brain: house, fast: null, memory: null },
    endpoints: { studio: { baseUrl: "https://models.invalid/v1", profile: "generic" } },
    myModels: [{ ref: house, name: "House model" }, ...paid.suggestedModels.slice(0, 2).map((m) => ({ ref: `${paid.vendor}:${m}`, name: paid.modelNames?.[m] ?? m }))],
    voice: { ...settings.voice, enabled: true, tts: { ...settings.voice.tts, languages: voices } },
    memory: { facts: "on", summaries: "off", since: null },
  };
  await fromEngine(e, "PUT", "/settings", full);
  return names;
}

const withKeys = (view: SettingsView, { paid }: Names): SettingsView => ({
  ...view,
  keyEntry: true,
  status: { ...view.status, runningAgent: "llm", overriddenByEnv: [], keys: view.status.keys.map((k) => ([paid.keyProvider, "compat:studio"].includes(k.provider) ? { ...k, state: "present" } : k)) },
});

export async function openInner(s: Page, id: string): Promise<void> {
  if (id === "connector") await s.locator('[name="connector notes"]').click();
  else if (id === "add-connector") await s.locator('[name="add-connector"]').click();
  else if (id === "new-connector" || id === "own-connector") {
    await openInner(s, "add-connector");
    await s.locator(`[name="${id === "own-connector" ? "own command" : "app brave-search"}"]`).click();
  } else if (id === "connect") await s.locator("[data-action=connect]").click();
  else if (["service", "service-key", "service-data"].includes(id)) await s.locator("[data-service]:visible").first().click();
  else if (id === "model-tasks" || id === "add-for-tasks") await s.locator('[data-job="tasks"] .ds-job-name').first().click();
  else if (id === "thinks" || id === "get-models") await s.locator('[data-job="thinks"] .ds-job-name').first().click();
  else if (!["listens", "speaks", "get-voice"].includes(id)) await s.locator(`button[data-setting="${id}"], [data-setting="${id}"] button`).click();
  if (id === "listens" || id === "speaks" || id === "get-voice") {
    const job = id === "listens" ? "listens" : "speaks";
    await s.locator(`[data-job="${job}"] .ds-job-name:visible, [name="open ${job}"]:visible`).click();
  }
  if (id === "get-voice") await s.locator('[name="get-voice"]:visible').click();
  if (id === "add-for-tasks") await s.locator("[data-action=add-task-model]").click();
  if (id === "get-models") await s.locator('[name="get-models"]').click();
  if (id === "service-data") await s.locator('[name^="sent "]:visible').click();
  if (id === "service-key") await s.locator("[data-action=change-key]").click();
}

export async function startFull(settings: Record<string, unknown> = {}): Promise<Engine> {
  const e = await Engine.start({ settings: { version: 1, ...settings } });
  try {
    const now = new Date();
    await e.context.clock.setFixedTime(now);
    const names = await fillIn(e);
    const voice = await fromEngine<VoiceModelsView>(e, "GET", "/settings/voice-models");
    const own = await fromEngine<EngineModelsView>(e, "GET", "/settings/engine-models");
    const local = own.models.find((m) => m.recommended) ?? own.models[0];
    const answers: Record<string, unknown> = {
      "/connectors": { connectors: CONNECTORS },
      "/memory/now": NOW,
      "/memory/facts": FACTS,
      "/memory/conversation": HISTORY,
      "/proactive/status": PROACTIVE,
      "/settings/rules": { text: "- Always include prices.\n- Answer in two sentences unless I ask for more.\n", unused: 0, notices: [] },
      "/settings/turns": turns(names),
      "/settings/usage": usage(names, now),
      "/settings/voice-models": { ...voice, canDownload: true, inUse: [names.voices.en], states: { ...voice.states, [names.voices.en]: { state: "installed", bytes: 330_000_000 }, [names.voices.uk]: { state: "installed", bytes: 80_000_000 }, [names.unused]: { state: "installed", bytes: 90_000_000 } } },
      "/settings/engine-models": { ...own, canDownload: true, usedBytes: local?.bytes ?? 0, states: { ...own.states, ...(local === undefined ? {} : { [local.id]: { state: "installed", bytes: local.bytes } }) } },
      "/settings/local-models": { reachable: true, models: ["house-mini"] },
      "/tasks": { mode: "manual", tasks: [] },
    };
    await e.context.route((u) => u.pathname in answers, async (route: Route) => {
      const { pathname } = new URL(route.request().url());
      return route.request().method() === "GET" ? route.fulfill({ json: answers[pathname] }) : route.fallback();
    });
    await e.context.route((u) => u.pathname === "/settings", async (route) => {
      try {
        const res = await route.fetch({ url: `http://127.0.0.1:${e.port}/settings` });
        return await route.fulfill({ response: res, ...(res.ok() ? { json: withKeys((await res.json()) as SettingsView, names) } : {}) });
      } catch (err) {
        if (!/disposed|closed/.test(String(err))) throw err;
      }
    });
    return e;
  } catch (err) {
    await e.stop();
    throw err;
  }
}
