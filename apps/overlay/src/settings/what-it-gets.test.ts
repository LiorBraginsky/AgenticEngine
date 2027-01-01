import { afterEach, expect, test } from "bun:test";
import type { VoiceServiceView } from "@agentic/contracts";
import { pointsIn } from "../ui/tooltip/tooltip.test-util.js";
import { revisioned } from "./fixtures.test-util.js";
import { consentFor, FIRST_CHOICE, offerFor, PARTS, type Choice } from "./one-key.js";
import { EARS_ONLY, LARK, modelsView, NORTH, service, viewWith } from "./one-key.test-util.js";
import { movesOf } from "./service-offer.js";
import { openModels, tick, type ModelsHarness } from "./service-page.test-util.js";
import type { SettingsView } from "./types.js";

let m: ModelsHarness;
const opened = new Set<ModelsHarness>();
const closeAll = (): void => {
  for (const one of opened) one.close();
  opened.clear();
};
afterEach(closeAll);

const json = (body: unknown): Promise<Response> => Promise.resolve(new Response(JSON.stringify(body)));

async function openNorth(view: SettingsView, services: VoiceServiceView[]): Promise<void> {
  const engine = revisioned(view);
  const fetchFn = (url: string, init?: RequestInit): Promise<Response> => {
    const { pathname } = new URL(url);
    if (pathname === "/settings/voice-services") return json({ services });
    if (pathname.startsWith("/settings/voice-models")) return json(modelsView({ pokka: { state: "missing", bytes: 0 } }));
    return engine.fetchFn(url, init);
  };
  m = await openModels({ baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000, fetchFn });
  opened.add(m);
  m.open(NORTH);
  await tick();
}

const page = (): HTMLElement => m.card("service");
const named = (name: string): HTMLElement | null => page().querySelector<HTMLElement>(`[name="${name}"]`);
const press = (name: string): void => named(name)!.click();

function everythingSaid(): string {
  const here = page().textContent;
  press(`sent ${NORTH}`);
  const sent = m.card("service-data").textContent;
  m.open(NORTH);
  return `${here} ${sent}`;
}

const TERMS = { text: "Northwind keeps recordings for 9 days. People may read them.", at: "https://north.invalid/data", brief: { badge: "Kept 9 days", line: "People may read it", points: [{ title: "Who", text: "People at North." }] } };
const connected = { cloud: { services: ["lark"] } };
const WHOLE = service({ terms: TERMS });
const DEAF: VoiceServiceView = { ...EARS_ONLY, terms: TERMS };
const OTHER: VoiceServiceView = { ...LARK, connected: true, terms: { text: "Larkspur keeps nothing.", at: "https://lark.invalid/data" } };

test.each([["Voice on", true], ["Voice off", false]])("no fact of the consent is lost, %s: each stands on the page of the service, in a tooltip or on What is sent", async (_name, enabled) => {
  const seen = new Set<string>();
  for (const services of [[WHOLE, OTHER], [DEAF, OTHER]]) {
    for (let bits = 0; bits < 2 ** PARTS.length; bits++) {
      const view = viewWith({ enabled, ...connected });
      await openNorth(view, services);
      const on: Choice["on"] = {};
      for (const [i, part] of PARTS.entries()) {
        const flip = named(`one-key ${part}`) as HTMLInputElement | null;
        if (flip?.getAttribute("role") !== "switch") continue;
        const wanted = (bits & (1 << i)) !== 0;
        on[part] = wanted;
        if (flip.checked !== wanted) press(`one-key ${part}`);
      }
      const k = m.oneKey.known(view);
      const offer = offerFor(k, NORTH)!;
      const choice = { ...FIRST_CHOICE, on };
      const { sent, facts, terms } = consentFor(k, offer, choice);
      const said = everythingSaid();
      for (const text of [sent, ...facts.map((f) => f.text), ...terms.map((t) => `${t.text} ${t.label} data terms`), ...movesOf(k, NORTH, choice).map((f) => f.text)]) {
        seen.add(text);
        expect(said).toContain(text);
      }
      closeAll();
    }
  }
  const all = [...seen].join(" ");
  for (const fact of [
    "With your messages go your rules, what Engine remembers about you and your past days, and what it reads to answer, even with Remembers off.",
    "Tasks and rituals use the model that thinks, so what they read goes there too.", "Nothing changes until you press the button.", "paid with your key", "People may read them.",
    enabled ? "While Engine listens, words it hears from other people or a TV can go there as text too." : "Voice is off now. Listening and speaking start when Voice is on.",
  ]) expect(all).toContain(fact);
});

test("a service that takes over a part this one can't do is named with its data terms before the press", async () => {
  await openNorth(viewWith({ enabled: true, ...connected }), [DEAF, OTHER]);
  press("one-key speaks");
  [...document.querySelectorAll<HTMLElement>('.dd-panel[data-open] [role="option"]')].find((n) => n.textContent.includes("Larkspur"))!.click();
  await tick();
  expect(page().querySelector('[data-part="speaks"] .field-text > .hint')?.textContent).toBe("Can't speak. Larkspur gets Engine's answers");
  expect(page().querySelector('[data-note="sent"]')?.textContent).toEndWith("What Engine says aloud goes to Larkspur.");
  const said = everythingSaid();
  for (const label of ["Northwind", "Larkspur"]) expect(said).toContain(`${label} data terms`);
});

test("under a name on the page of a service stand at most six words, and the whole sentence is in its tooltip", async () => {
  await openNorth(viewWith({ enabled: true }), [DEAF, OTHER]);
  const lines = [...page().querySelectorAll(".field-text > .hint")].map((n) => n.textContent);
  expect(lines).toContain("Can't speak. 497 MB to download");
  expect(lines.filter((l) => l.split(" ").length > 6)).toEqual([]);
  expect(pointsIn(page().querySelector('[data-part="speaks"]'))[0]?.text).toBe("Northwind can't speak, so this does. 497 MB to download.");
});

test("the badge of a service: its short note, its terms, or not checked when Engine has neither", async () => {
  for (const [terms, badge] of [[TERMS, "Kept 9 days"], [{ text: TERMS.text, at: TERMS.at }, "Read its data terms"], [undefined, "Terms not checked"]] as const) {
    const north = service();
    if (terms === undefined) delete north.terms;
    else north.terms = terms;
    await openNorth(viewWith(), [north]);
    expect(page().querySelector("[data-terms] .ds-badge")?.textContent).toBe(badge);
    closeAll();
  }
});

test("what the key's account really keeps wins over the short note", async () => {
  const view = viewWith();
  const north = view.catalog.providers.find((p) => p.keyProvider === NORTH)!;
  north.dataCondition = { company: "North", setting: "Zero Storage", keptDays: 30, changeIn: "North Console", changeAt: "https://north.invalid/settings" };
  const { vendor } = north;
  const engine = revisioned(view);
  m = await openModels({
    baseUrl: "http://127.0.0.1:7777", token: "TOK", timeoutMs: 1000,
    fetchFn: (url, init) => {
      const { pathname, search } = new URL(url);
      if (pathname === "/settings/voice-services") return json({ services: [WHOLE] });
      if (pathname === "/settings/remote-models") return json({ reachable: true, models: [], ...(search.includes(vendor) ? { retention: "not_kept" } : {}) });
      return engine.fetchFn(url, init);
    },
  });
  opened.add(m);
  m.open(NORTH);
  await tick();
  expect(page().querySelector("[data-terms] .ds-badge")?.textContent).toBe("Not kept");
  expect(page().querySelector("[data-terms] .field-text > .hint")?.textContent).toBe("North doesn't save what you send");
});
