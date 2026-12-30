import { expect, test } from "bun:test";
import type { SpeechState } from "@agentic/contracts";
import { answersNow, mountAnswersNow, type AnswersNow } from "./answers-now.js";
import { A, DEFAULT, routerView } from "./my-models.test-util.js";
import type { KeyState, SettingsView } from "./types.js";

const chosen = (key: KeyState = "present"): SettingsView => routerView({ models: { brain: A, fast: null, memory: null }, myModels: [{ ref: A, name: "Model A" }] }, key);
const say = (v: SettingsView): Partial<AnswersNow> => {
  const said = answersNow(v);
  delete said.service;
  return said;
};

test("a model whose key is missing, refused or out of reach does not answer, and the band says what to press", () => {
  expect(say(chosen())).toEqual({ ok: true, title: "Model A", line: "Answers you now. Router, with your API key." });
  expect(say(chosen("missing"))).toEqual({ ok: false, title: "Model A", line: "No key. Connect its service again first.", fix: "add-key", key: "ROUTER" });
  expect(say(chosen("denied"))).toMatchObject({ ok: false, fix: "check" });
  expect(say(chosen("unavailable"))).toMatchObject({ ok: false, fix: "check" });
  const gone = chosen();
  delete gone.settings.endpoints["router"];
  expect(say(gone)).toMatchObject({ ok: false, line: "Not connected. Connect its service again first.", fix: "connect" });
});

test("what Engine itself reports wins: an invalid model, a restart, the test agent, a variable of this Mac", () => {
  const broken = chosen();
  broken.status.running.brain = { ref: null, error: "the model name is invalid" };
  expect(say(broken)).toEqual({ ok: false, title: "Model A", line: "the model name is invalid" });
  const waiting = chosen();
  waiting.status.restartRequired = true;
  expect(say(waiting)).toMatchObject({ ok: false, line: "Engine could not switch yet: quit it from the menu bar icon and open it again." });
  const testing = chosen();
  testing.settings.agent = "mock";
  expect(say(testing)).toMatchObject({ ok: false, title: "Offline test agent" });
  const mocked = chosen();
  mocked.status.overriddenByEnv = ["LLM_PROVIDER"];
  expect(say(mocked)).toMatchObject({ ok: false, title: "Offline test agent", line: "LLM_PROVIDER is set on this Mac, so no model answers you." });
  const forced = chosen();
  forced.status.overriddenByEnv = ["AGENTIC_MODEL_BRAIN"];
  forced.status.running.brain = { ref: DEFAULT, error: null };
  expect(say(forced)).toEqual({ ok: false, title: DEFAULT.slice(DEFAULT.indexOf(":") + 1), line: "AGENTIC_MODEL_BRAIN is set on this Mac, so it decides which model answers." });
});

test("the band shows a button only when there is something to press, and passes on which key is missing", () => {
  const el = document.createElement("section");
  const pressed: unknown[] = [];
  const show = mountAnswersNow(el, (fix, key) => pressed.push([fix, key]));
  expect(el.hidden).toBe(true);
  show(answersNow(chosen()));
  expect([el.hidden, el.querySelector("button")]).toEqual([false, null]);
  show(answersNow(chosen("missing")));
  el.querySelector("button")!.click();
  expect(pressed).toEqual([["add-key", "ROUTER"]]);
});

const spoken = (speech?: SpeechState): string[][] => {
  const el = document.createElement("section");
  mountAnswersNow(el, () => {})(answersNow(chosen()), speech);
  return [...el.querySelectorAll(".an-voice > div")].map((d) => [...d.querySelectorAll("p")].map((p) => p.textContent));
};

test("the band names what listens and what speaks, and nothing when the voice is off", () => {
  expect(spoken()).toEqual([]);
  expect(spoken("off")).toEqual([]);
  expect(spoken("failed")).toEqual([["Voice", "Not working now"]]);
  expect(spoken({ hears: { name: "Ears" }, hearsAgain: [], speaks: [{ langs: ["en", "uk"], model: { name: "Mouth (one voice, 21 languages)" } }] })).toEqual([["Listens on this Mac", "Ears"], ["Speaks on this Mac", "Mouth"]]);
  expect(spoken({ hearsAgain: [], speaks: [{ langs: ["en"] }] })).toEqual([["Listens", "No model right now"], ["Speaks", "No model right now"]]);
});

test("several models per language are all named, once each; a mix of cloud and Mac says which is where", () => {
  const cloud = { name: "scribe", via: "Service" };
  expect(spoken({ hears: { name: "Ears" }, hearsAgain: [{ lang: "uk", model: { name: "Second" } }, { lang: "pl", model: { name: "Ears" } }], speaks: [{ langs: ["en"], model: cloud }, { langs: ["uk"], model: { name: "Mouth" } }] })).toEqual([
    ["Listens on this Mac", "Ears, Second"],
    ["Speaks", "scribe with Service, Mouth on this Mac"],
  ]);
  expect(spoken({ hears: cloud, hearsAgain: [], speaks: [{ langs: ["en"], model: cloud }] })).toEqual([["Listens with Service", "scribe"], ["Speaks with Service", "scribe"]]);
});

test("two models whose names differ only in the brackets keep the brackets; one alone goes without", () => {
  const [a, b] = [{ name: "Ears (many)" }, { name: "Ears (tuned)" }];
  const speaks = [{ langs: ["en"], model: { name: "Mouth" } }];
  expect(spoken({ hears: a, hearsAgain: [{ lang: "uk", model: b! }], speaks })[0]).toEqual(["Listens on this Mac", "Ears (many), Ears (tuned)"]);
  expect(spoken({ hears: a, hearsAgain: [], speaks })[0]).toEqual(["Listens on this Mac", "Ears"]);
});
