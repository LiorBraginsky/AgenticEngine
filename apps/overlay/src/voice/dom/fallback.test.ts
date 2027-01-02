import { expect, test } from "bun:test";
import type { VoiceFallbackView, VoiceModelsView } from "@agentic/contracts";
import type { VoiceModelsResult } from "../../settings/api.js";
import { sampleView } from "../../settings/fixtures.test-util.js";
import { createFallbackCard, createFallbackSlots, fallbackText } from "../fallback.js";

const F: VoiceFallbackView = { lang: "en", model: "kokoro-en", fallback: "macos-say", why: "OSError", during: "loading", trying: false };
const view = (fallbacks: VoiceFallbackView[], state: "installed" | "missing" = "installed", loadedVoices: string[] = []): VoiceModelsView => ({
  loadedVoices,
  canDownload: true, inUse: [], helpers: [], models: sampleView().catalog.voiceModels,
  states: { "kokoro-en": { state, bytes: 1 } }, fallbacks,
});
const press = (root: HTMLElement): void => [...root.querySelectorAll("button")].find((b) => b.textContent === "Try again")!.click();
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

test("the reason names the model and what happened to it", () => {
  expect(fallbackText(view([F]), F)).toEqual({ stands: "macOS", reason: "Kokoro did not load (OSError)." });
  expect(fallbackText(view([F], "missing"), F).reason).toBe("Kokoro is not downloaded yet.");
  expect(fallbackText(view([F]), { ...F, during: "speaking" }).reason).toBe("Kokoro stopped while speaking (OSError).");
  expect(fallbackText(view([F]), { ...F, fallback: null }).stands).toBeNull();
});

test("a chosen voice Engine no longer offers says so, and has no Try again that could never work", async () => {
  const lost: VoiceFallbackView = { ...F, lang: "uk", model: "holos-uk", why: "not downloaded" };
  const now: VoiceModelsView = { ...view([lost]), states: { "holos-uk": { state: "missing", bytes: 0 } } };
  expect(fallbackText(now, lost).reason).toBe("Holos is no longer offered. Pick another voice in Settings.");
  const slots = createFallbackSlots(() => undefined);
  slots.update(now);
  expect(slots.slot("uk").querySelector("button")?.hidden).toBe(true);
  const load = (): Promise<VoiceModelsResult> => Promise.resolve({ kind: "ok", view: now });
  const shown = await createFallbackCard("holos-uk", { load, retry: load, leave: () => undefined, onChange: () => undefined, wait: () => new Promise(() => undefined) });
  expect([shown?.querySelector(".rule-note-head")?.textContent, shown?.querySelector(".rule-note-actions")]).toEqual(["macOS speaks for now", null]);
});

test("a service that stopped is named with its own trouble, and the card says who speaks now", async () => {
  const cloud: VoiceFallbackView = { ...F, model: "cloud", label: "Northwind", fallback: "kokoro-en", during: "speaking", why: "its limit or credit is used up" };
  const why = (text: string): string => fallbackText(view([cloud]), { ...cloud, why: text }).reason;
  expect([why(cloud.why), why("it did not accept the key"), why("not set up")]).toEqual(["Northwind's limit or credit is used up.", "Northwind did not accept the key.", "Northwind stopped while speaking (not set up)."]);
  const shown = (await createFallbackCard("cloud", { load: () => Promise.resolve(ok([cloud])), retry: () => Promise.resolve(ok([])), leave: () => undefined, onChange: () => undefined, wait: () => new Promise(() => undefined) }))!;
  expect([shown.querySelector(".rule-note-head")?.textContent, shown.querySelector(".rule-note-text")?.textContent]).toEqual(["Kokoro speaks for now", "Northwind's limit or credit is used up."]);
});

test("a Settings slot is hidden while the chosen voice speaks, and keeps the focus through Try again", () => {
  const tried: string[] = [];
  const slots = createFallbackSlots((m) => { tried.push(m); });
  const en = slots.slot("en");
  document.body.append(en, slots.slot("uk"));
  expect(en.hidden).toBe(true);
  slots.update(view([F]));
  expect(slots.slot("en")).toBe(en);
  expect(slots.slot("uk").hidden).toBe(true);
  expect(en.textContent).toBe("The macOS speaks insteadKokoro did not load (OSError).Try again");
  en.querySelector("button")!.focus();
  press(en);
  expect(tried).toEqual(["kokoro-en"]);
  slots.update(view([{ ...F, trying: true }]));
  expect(document.activeElement).toBe(en.querySelector("button"));
  en.querySelector("button")!.click();
  expect(tried).toHaveLength(1);
  slots.update(view([]));
  expect(en.hidden).toBe(true);
});

async function card(answers: VoiceModelsResult[]): Promise<{ el: HTMLElement; left: () => number; look: () => void }> {
  let left = 0;
  let look = (): void => {};
  const wait = (ms: number): Promise<void> => (ms === 5_000 ? new Promise((r) => { look = r; }) : Promise.resolve());
  const next = (): Promise<VoiceModelsResult> => Promise.resolve(answers.shift()!);
  const el = (await createFallbackCard("kokoro-en", { load: next, retry: next, leave: () => { left += 1; el?.remove(); }, onChange: () => {}, wait }))!;
  document.body.append(el);
  return { el, left: () => left, look: () => { look(); } };
}
const ok = (fallbacks: VoiceFallbackView[], loaded: string[] = []): VoiceModelsResult => ({ kind: "ok", view: view(fallbacks, "installed", loaded) });

test("the card tries again, waits for the outcome and leaves once the voice is back", async () => {
  const c = await card([ok([F]), ok([{ ...F, trying: true }]), ok([{ ...F, trying: true }]), ok([], ["kokoro-en"])]);
  expect(c.el.textContent).toContain("macOS speaks for now");
  press(c.el);
  await settle();
  expect(c.el.textContent).toContain("Kokoro speaks again.");
  expect(c.left()).toBe(1);
});

test("the card says when another try failed or nobody answered, and can be pressed again", async () => {
  const c = await card([ok([F]), ok([{ ...F, why: "MemoryError" }]), { kind: "unreachable" }]);
  press(c.el);
  await settle();
  expect(c.el.textContent).toContain("(MemoryError)");
  expect(c.el.textContent).toContain("It did not work this time.");
  press(c.el);
  await settle();
  expect(c.el.textContent).toContain("Engine did not answer. Try again.");
  expect(c.left()).toBe(0);
});

test("no card for a voice that is back already", async () => {
  expect(await createFallbackCard("kokoro-en", { load: () => Promise.resolve(ok([])), retry: () => Promise.resolve(ok([])), leave: () => {}, onChange: () => {} })).toBeNull();
});

test("a voice that is no longer reported but never loaded is not called back: the card just leaves", async () => {
  const c = await card([ok([F]), ok([{ ...F, trying: true }]), ok([])]);
  press(c.el);
  await settle();
  expect(c.el.textContent).not.toContain("speaks again");
  expect(c.left()).toBe(1);
});

test("an open card leaves by itself once the failure is over, and stays while it is not or Engine is silent", async () => {
  const c = await card([ok([F]), ok([F]), { kind: "unreachable" }, ok([], ["kokoro-en"])]);
  for (const left of [0, 0, 1]) {
    c.look();
    await settle();
    expect(c.left()).toBe(left);
  }
});
