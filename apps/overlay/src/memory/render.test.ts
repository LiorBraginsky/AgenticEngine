/**
 * DOM tests for the Facts renderer (happy-dom via test-setup/dom-preload): the expiry/confidence
 * "shown only when non-default" rule, the data-driven "yours" badge, the Edit and Forget controls.
 */
import { afterEach, test, expect } from "bun:test";
import { renderFacts, NO_FACTS } from "./render.js";
import type { DistilledFactView } from "./types.js";

const made: HTMLElement[] = [];
afterEach(() => { for (const e of made.splice(0)) e.remove(); });
function host(): HTMLElement { const d = document.createElement("div"); document.body.appendChild(d); made.push(d); return d; }
const baseFact: DistilledFactView = {
  id: "f1", fact: "likes blue", provenance: "thread:T1", scope: "cross-thread",
  expiry: null, confidence: 1, authored_by: "machine",
};

test("renderFacts: default expiry/confidence → NO expiry/confidence chrome", () => {
  const el = host();
  renderFacts(el, [baseFact]);
  expect(el.querySelector(".fact-expiry")).toBeNull();
  expect(el.querySelector(".fact-confidence")).toBeNull();
});

test("renderFacts: non-default expiry/confidence ARE shown", () => {
  const el = host();
  renderFacts(el, [{ ...baseFact, expiry: 1730000000000, confidence: 0.5 }]);
  expect(el.querySelector(".fact-expiry")).not.toBeNull();
  expect(el.querySelector(".fact-confidence")).not.toBeNull();
});

test("renderFacts: no provenance id on screen", () => {
  const el = host();
  renderFacts(el, [baseFact]);
  expect(el.textContent).toBe("likes blue");
});

test("renderFacts: onForget appends a forget control; arm→confirm passes the fact id", () => {
  const el = host();
  let forgot = "";
  renderFacts(el, [baseFact], { onForget: (id) => { forgot = id; } });
  const btn = el.querySelector<HTMLButtonElement>(".act-forget")!;
  btn.click();
  expect(forgot).toBe("");
  btn.click();
  expect(forgot).toBe("f1");
});

test("renderFacts: onEditFact attaches an Edit control that saves the fact id + new text", () => {
  const el = host();
  let saved: [string, string] | undefined;
  renderFacts(el, [baseFact], { onEditFact: (id, text) => { saved = [id, text]; } });
  el.querySelector<HTMLButtonElement>(".act-edit")!.click();
  el.querySelector("textarea")!.value = "likes green";
  el.querySelector<HTMLButtonElement>(".act-save")!.click();
  expect(saved).toEqual(["f1", "likes green"]);
});

test("renderFacts: persistent 'yours' badge iff authored_by==='human' (data-driven, not session)", () => {
  const el = host();
  renderFacts(el, [baseFact, { ...baseFact, id: "f2", authored_by: "human" }]);
  const rows = el.querySelectorAll(".fact-row");
  expect(rows[0]!.querySelector(".human-badge")).toBeNull();
  expect(rows[1]!.querySelector(".human-badge")?.textContent).toBe("yours");
});

test("renderFacts: none → the empty state; text is never parsed as HTML", () => {
  const el = host();
  renderFacts(el, []);
  expect(el.textContent).toBe(NO_FACTS);
  renderFacts(el, [{ ...baseFact, fact: "<img src=x>" }]);
  expect(el.querySelector("img")).toBeNull();
});
