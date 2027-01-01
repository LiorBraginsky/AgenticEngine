import { afterEach, expect, test } from "bun:test";
import { renderOnboarding, type OnboardingHandle, type OnboardingResult } from "./onboarding.js";
import { memoryUnanswered, parseMemoryAnswer, withMemoryAnswer } from "./memory-step.js";
import type { EngineSettings } from "../settings/types.js";
import { DEFAULT_PRESENCE } from "../presence/prefs.js";

const opened: OnboardingHandle[] = [];
afterEach(() => { for (const h of opened.splice(0)) h.destroy(); });

function open(only?: "memory") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  let done: OnboardingResult | undefined;
  const handle = renderOnboarding(host, { presence: DEFAULT_PRESENCE, ...(only ? { only } : {}) }, { onDone: (r) => { done = r; } });
  opened.push(handle);
  const click = (sel: string): void => host.querySelector<HTMLElement>(sel)!.click();
  const shown = (): boolean[] => [...host.querySelectorAll<HTMLInputElement>(".ds-switch")].map((s) => s.checked);
  const toMemory = (): void => { for (let i = 0; i < 5; i++) click(".ob-next"); };
  return { host, handle, click, shown, toMemory, answer: () => done?.memory, saved: (stored: EngineSettings["memory"]) => withMemoryAnswer(stored, done!.memory!) };
}

test("both switches start off, and Continue is a no to both", () => {
  const o = open();
  o.toMemory();
  expect(o.shown()).toStrictEqual([false, false]);
  o.click(".ob-next");
  o.click(".ob-next");
  expect(o.saved(undefined)).toStrictEqual({ facts: "off", summaries: "off", since: null });
});

test("one switch leaves the other alone, also after going back", () => {
  const o = open();
  o.toMemory();
  o.click('input[name="memory-facts"]');
  o.click(".ob-back");
  o.click(".ob-next");
  expect(o.shown()).toStrictEqual([true, false]);
  o.click(".ob-skip");
  expect(o.answer()).toStrictEqual({ facts: "on" });
});

test("Skip without touching a switch is no answer", () => {
  const o = open();
  o.toMemory();
  o.click(".ob-skip");
  expect(o.answer()).toBeUndefined();
});

test("answers the Engine already has are shown and kept by Continue", () => {
  const o = open();
  o.toMemory();
  o.handle.setSettings({ memory: { facts: null, summaries: "on" } });
  expect(o.shown()).toStrictEqual([false, true]);
  o.click(".ob-next");
  o.click(".ob-next");
  expect(o.saved({ facts: null, summaries: "on", since: 7 })).toStrictEqual({ facts: "off", summaries: "on", since: 7 });
});

test("asked on its own it is one step that ends with Done", () => {
  const o = open("memory");
  expect(o.host.querySelector(".ob-title")!.textContent).toBe("What should Engine remember?");
  expect(o.host.querySelectorAll(".ob-dot")).toHaveLength(0);
  expect(o.host.querySelector(".ob-next")!.textContent).toBe("Done");
  o.click('input[name="memory-summaries"]');
  o.click(".ob-next");
  expect(o.saved({ facts: null, summaries: null, since: null })).toStrictEqual({ facts: "off", summaries: "on", since: null });
});

test("an answer given in Settings while the card is open stays when the card did not touch it", () => {
  const o = open("memory");
  o.handle.setSettings({ memory: { facts: null, summaries: null } });
  o.click('input[name="memory-summaries"]');
  o.click(".ob-next");
  expect(o.saved({ facts: "on", summaries: null, since: null })).toStrictEqual({ facts: "on", summaries: "on", since: null });
});

test("only on and off are answers", () => {
  expect(parseMemoryAnswer({ facts: "on", summaries: "later", since: 5 })).toStrictEqual({ facts: "on" });
  for (const bad of [undefined, null, "on", {}, { facts: true }]) expect(parseMemoryAnswer(bad)).toBeUndefined();
});

test("a person who answered either question is not asked again", () => {
  expect(memoryUnanswered({ facts: null, summaries: null })).toBe(true);
  expect(memoryUnanswered({ facts: "off", summaries: null })).toBe(false);
  expect(memoryUnanswered(undefined)).toBe(false);
});

test("before the yes the page itself says who reads what, where it is kept and what turning off erases; nothing waits behind a sign", () => {
  const o = open("memory");
  const page = (): string => o.host.textContent;
  for (const fact of [
    "your provider may charge you",
    "Engine notices things like your name or your plans and uses them later.",
    "A long conversation keeps its thread, and you can ask “What did I do last Tuesday?”",
    "Your AI gets your conversations to write the summaries and a short page of what matters now, and reads that page with every message.",
    "Both are saved on this Mac. If you turn this off, the page is erased.",
    "With both off, your conversation is still kept, but Engine saves no facts, even if you ask.",
  ]) expect(page()).toContain(fact);
  expect(o.host.querySelector("[role=tooltip]")).toBeNull();
});

test("under each name stands one short line, and it changes with the switch", () => {
  const o = open("memory");
  const lines = (): string[] => [...o.host.querySelectorAll(".ds-row-sub")].map((n) => n.textContent);
  expect(lines()).toStrictEqual(["Like your name or your plans", "Your AI reads your conversations"]);
  o.click('input[name="memory-summaries"]');
  expect(lines()).toStrictEqual(["Like your name or your plans", "Turning off erases the current page"]);
  o.click('input[name="memory-summaries"]');
  expect(lines()[1]).toBe("Your AI reads your conversations");
});
