import { afterEach, expect, test } from "bun:test";
import type { VoiceServiceView } from "@agentic/contracts";
import { pointsIn } from "../ui/tooltip/tooltip.test-util.js";
import { revisioned } from "./fixtures.test-util.js";
import { movesOf, pressJob } from "./job-switch.js";
import { consentFor, offerFor, PARTS } from "./one-key.js";
import { EARS_ONLY, LARK, modelsView, NORTH, service, viewWith } from "./one-key.test-util.js";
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
      const k = m.oneKey.known(view);
      const offer = offerFor(k, NORTH)!;
      const chosen = PARTS.filter((part, i) => offer.can.has(part) && (bits & (1 << i)) !== 0);
      const { facts, terms } = consentFor(k, offer, chosen);
      const moves = chosen.flatMap((part) => {
        const next = structuredClone(view.settings);
        pressJob(next, k, NORTH, { part, on: true }, { earlier: {}, last: undefined, troubleOf: () => undefined });
        return movesOf(k, next).facts;
      });
      const said = everythingSaid();
      for (const fact of ["goes to your key", ...(enabled ? [] : ["Voice is off now. Listening and speaking start when Voice is on."])]) expect(said).toContain(fact);
      for (const text of [...facts.filter((f) => f.title !== "Before you press").map((f) => f.text), ...terms.map((t) => `${t.text} ${t.label} data terms`), ...moves.map((f) => f.text)]) {
        seen.add(text);
        expect(said).toContain(text.replace(/\.$/, ""));
      }
      closeAll();
    }
  }
  const all = [...seen].join(" ");
  for (const fact of [
    "With your messages go your rules, what Engine remembers about you and your past days, and what it reads to answer, even with Remembers off.",
    "Rituals use the model that thinks, and tasks can too, so what they read goes there.", "People may read them.",
    ...(enabled ? ["While Engine listens, words it hears from other people or a TV can go there as text too."] : []),
  ]) expect(all).toContain(fact);
});

test("a part another service does is named with that service before the press, and the way back names it too", async () => {
  const lark = { mode: "cloud" as const, cloud: { services: ["lark"], speak: { service: "lark", voice: "l1", name: "Lina" } } };
  await openNorth(viewWith(lark), [DEAF, OTHER]);
  const speaks = (): string => page().querySelector('[data-part="speaks"]')!.textContent;
  expect(speaks()).toContain("Northwind can't speak. Larkspur keeps doing this.");
  expect(named("one-key speaks")).toBeNull();
  closeAll();
  await openNorth(viewWith(lark), [WHOLE, OTHER]);
  expect(speaks()).toContain("Northwind instead of Larkspur.");
  press("one-key speaks");
  await tick();
  expect(page().querySelector('[data-part="speaks"] .sp-now')?.textContent).toBe("If off, Larkspur speaks");
});

test("under a name on the page of a service stand at most six words, and the whole sentence is in its tooltip", async () => {
  const on = { mode: "cloud" as const, cloud: { services: ["north"], hear: { service: "north" }, speak: { service: "north", voice: "v1", name: "Ada" } } };
  const seen: string[] = [];
  for (const [voice, services] of [[{}, [DEAF, OTHER]], [{}, [WHOLE]], [on, [WHOLE]]] as const) {
    await openNorth(viewWith(voice), [...services]);
    seen.push(...[...page().querySelectorAll(".field-text > .hint")].map((n) => n.textContent));
    expect(pointsIn(page().querySelector('[data-part="speaks"]'))[0]?.text).not.toBe("");
    closeAll();
  }
  expect(seen).toContain("Can't speak");
  expect(seen).toContain("Sends answers. Off downloads 497 MB");
  expect(seen.filter((l) => l.split(" ").length > 6)).toEqual([]);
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
