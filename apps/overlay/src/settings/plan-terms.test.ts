import { afterEach, expect, test } from "bun:test";
import type { VoiceServiceView } from "@agentic/contracts";
import { pointsIn } from "../ui/tooltip/tooltip.test-util.js";
import { revisioned } from "./fixtures.test-util.js";
import { NORTH, service, viewWith } from "./one-key.test-util.js";
import { openModels, tick, type ModelsHarness } from "./service-page.test-util.js";
import type { SettingsView } from "./types.js";

let m: ModelsHarness;
afterEach(() => m.close());

const json = (body: unknown, status = 200): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body), { status }));
const TERMS = { text: "OpenAI keeps no recordings and trains on none of this.", at: "https://open.invalid/data", brief: { badge: "Recordings not kept", line: "Messages kept up to 30 days", points: [{ title: "Training", text: "None of this is used." }] } };
const GPT = service({ id: "openai", label: "OpenAI", keyProvider: "openai", terms: TERMS });
const PLAN = "chatgpt:p-1";

function gptView({ hasKey, brain = PLAN, memory = null, hears = false }: { hasKey: boolean; brain?: string; memory?: string | null; hears?: boolean }): SettingsView {
  const view = viewWith(hears ? { mode: "cloud", cloud: { services: ["openai"], hear: { service: "openai" } } } : {}, { models: { brain, fast: brain, memory } });
  view.keyEntry = true;
  view.catalog.providers = [
    ...view.catalog.providers.filter((p) => p.vendor !== "chatgpt" && p.vendor !== "openai"),
    { vendor: "openai", label: "OpenAI", connection: "api-key", keyProvider: "openai", suggestedModels: ["o-1"], modelNames: { "o-1": "Model O" } },
    { vendor: "chatgpt", label: "ChatGPT", connection: "sign-in", suggestedModels: ["p-1"], modelNames: { "p-1": "Model P" } },
  ];
  view.status.keys = [...view.status.keys.filter((k) => k.provider !== "openai"), { name: "OPENAI", label: "OpenAI", provider: "openai", setCommand: "", state: hasKey ? "present" : "missing" }];
  return view;
}

async function openPage(id: string, view: SettingsView, services: VoiceServiceView[] | undefined): Promise<void> {
  const engine = revisioned(view);
  m = await openModels({
    baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000,
    fetchFn: (url, init) => {
      if (new URL(url).pathname === "/settings/voice-services") return services === undefined ? json({ error: "broken" }, 500) : json({ services });
      return engine.fetchFn(url, init);
    },
  });
  m.open(id);
  await tick();
}

const row = (): HTMLElement | null => m.card("service").querySelector<HTMLElement>("[data-terms]");
const badge = (): (string | undefined)[] => [row()?.querySelector(".ds-badge")?.textContent, row()?.querySelector(".field-text > .hint")?.textContent];
function sent(): Record<string, string> {
  row()!.querySelector<HTMLElement>('[name^="sent "]')!.click();
  return Object.fromEntries([...m.card("service-data").querySelectorAll(".field-text")].map((n) => [n.querySelector(".field-label")?.textContent ?? "", n.querySelector(".hint")?.textContent ?? ""]));
}

const NOT_READ = "Engine hasn't read the data terms of your ChatGPT plan, so it can't say what ChatGPT keeps or who reads it. Look in its own terms before you send anything personal.";

test("a plan without a key: the page says nothing of the key's terms, and that Engine hasn't read the plan's", async () => {
  await openPage("openai", gptView({ hasKey: false }), [GPT]);
  expect(badge()).toEqual(["Terms not checked", "Engine hasn't read your plan's terms"]);
  expect(pointsIn(row())).toEqual([{ title: "Your plan", text: NOT_READ }]);
  const said = sent();
  expect([said["Now"], said["Who pays"], said["Data terms of your plan"]]).toEqual(["Your messages, your rules and what Engine remembers.", "What ChatGPT does for you is paid by your plan.", NOT_READ]);
  expect(Object.keys(said).filter((t) => t.startsWith("When it listens") || t.startsWith("When it speaks"))).toEqual([]);
  expect(`${m.card("service").textContent} ${m.card("service-data").textContent}`).not.toMatch(/trains on none|Recordings not kept|30 days|paid with your key/);
});

test.each([["thinks", null, "When it thinks and remembers, your plan pays. For the rest, any cost goes to your key."], ["thinks, with its memory elsewhere", "anthropic:claude-sonnet-4-6", "When it thinks, your plan pays. For the rest, any cost goes to your key."]])("a plan that %s and a key that listens: each has its own terms and its own payer", async (_name, memory, pays) => {
  await openPage("openai", gptView({ hasKey: true, hears: true, memory }), [GPT]);
  expect(badge()).toEqual(["Plan terms not checked", "Your key has its own terms"]);
  expect(pointsIn(row())).toEqual([{ title: "Your plan", text: NOT_READ }, { title: "With your key: Training", text: "None of this is used." }]);
  const said = sent();
  expect([said["Now"], said["Who pays"], said["Data terms of your plan"]]).toEqual(["Your messages, your rules and what Engine remembers, and your voice.", pays, NOT_READ]);
  expect(said["Data terms of ChatGPT with your key"]).toContain("trains on none of this");
});

test("on the card with the switches the plan pays for what it does, and a move to the key is said before the press", async () => {
  await openPage("openai", gptView({ hasKey: true, hears: true, memory: "anthropic:claude-sonnet-4-6" }), [GPT]);
  const lines = [...m.card("service").querySelectorAll(".sp-before")].map((n) => n.textContent);
  expect(lines).toEqual(["Thinks moves from your plan to your key.", "When it thinks, your plan pays. For the rest, any cost goes to your key."]);
});

test("a key that thinks, with the plan not used: the key's terms and the key pays", async () => {
  await openPage("openai", gptView({ hasKey: true, brain: "openai:o-1" }), [GPT]);
  expect(badge()).toEqual(["Recordings not kept", "Messages kept up to 30 days"]);
  const said = sent();
  expect([said["Who pays"], said["Data terms of your plan"]]).toStrictEqual(["Any cost of what ChatGPT does for you goes to your key. Engine can't see if your key is on a free plan.", undefined]);
});

test("when the voice services can't be read, What is sent still opens from the page, and no badge claims anything", async () => {
  await openPage(NORTH, viewWith({}, { models: { brain: "north:big", fast: null, memory: null } }), undefined);
  expect([badge(), row()?.textContent]).toStrictEqual([[undefined, undefined], "What is sent"]);
  expect(sent()["Now"]).toBe("Your messages, your rules and what Engine remembers.");
});

test.each([["a key that only listens", "anthropic:claude-sonnet-4-6", ""], ["a plan that thinks and a key that listens", PLAN, "Your messages, your rules and what Engine remembers. "]])("when the voice services can't be read, %s: the page doesn't say that nothing is sent", async (_name, brain, thinks) => {
  await openPage("openai", gptView({ hasKey: true, hears: true, brain, memory: "anthropic:claude-sonnet-4-6" }), undefined);
  expect(sent()["Now"]).toBe(`${thinks}Engine can't read now which service gets your voice or speaks, so it may be this one.`);
});

test("right after a sign-in with a plan, the page offers only what the plan does not do, and a press leaves the plan thinking", async () => {
  await openPage("openai", gptView({ hasKey: true, brain: "north:big" }), [GPT]);
  const press = async (selector: string): Promise<void> => {
    m.card("service").querySelector<HTMLElement>(selector)!.click();
    await tick();
  };
  await press('[name="sign-in"]');
  await press('[data-action="use-chatgpt"]');
  const text = (selector: string): (string | null)[] => [...m.card("service").querySelectorAll(selector)].map((n) => n.textContent);
  expect(text("[data-set] .ds-press-title")).toEqual(["Everything", "Nothing for now"]);
  expect(text("[data-set] .ds-press-sub")).toEqual(["Sends voice and answers too", "Thinks and remembers, as now"]);
  expect(text(".sp-before")[0]).toBe("When it thinks and remembers, your plan pays. For the rest, any cost goes to your key.");
  await press('[name="set all"]');
  const { models, voice } = m.controller.draft()!;
  expect([models.brain, voice.cloud?.hear?.service, voice.cloud?.speak?.service]).toEqual([PLAN, "openai", "openai"]);
});
