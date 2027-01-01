import { expect, test } from "bun:test";
import type { SpeechModel, SpeechState } from "@agentic/contracts";
import { answersNow, mountAnswersNow, type AnswersNow } from "./answers-now.js";
import { A, DEFAULT, routerView } from "./my-models.test-util.js";
import type { KeyState, SettingsView } from "./types.js";

const chosen = (key: KeyState = "present"): SettingsView => routerView({ models: { brain: A, fast: null, memory: null }, myModels: [{ ref: A, name: "Model A" }] }, key);
const say = (v: SettingsView, trouble?: "key_refused" | "no_credit"): Partial<AnswersNow> => {
  const said = answersNow(v, undefined, (provider) => (provider === "compat:router" ? trouble : undefined));
  delete said.service;
  return said;
};

test("a model whose key is missing, refused or out of reach does not answer, and the band says what to press", () => {
  expect(say(chosen())).toEqual({ ok: true, title: "Model A" });
  expect(say(chosen("missing"))).toEqual({ ok: false, title: "Model A", problem: "No key. Connect its service again first", fix: "add-key", at: "compat:router" });
  expect(say(chosen("denied"))).toMatchObject({ ok: false, fix: "check" });
  expect(say(chosen("unavailable"))).toMatchObject({ ok: false, fix: "check" });
  const gone = chosen();
  delete gone.settings.endpoints["router"];
  expect(say(gone)).toMatchObject({ ok: false, problem: "Not connected. Connect its service again first", fix: "connect" });
});

test("a key its service refuses, or one without credit, is named in the band, with the way to the place that fixes it", () => {
  expect(say(chosen(), "key_refused")).toEqual({ ok: false, title: "Model A", problem: "Router did not accept the key", fix: "change-key", at: "compat:router" });
  expect(say(chosen(), "no_credit")).toEqual({ ok: false, title: "Model A", problem: "Router says this key has no credit left", fix: "add-credit", at: "compat:router" });
});

test("what Engine itself reports wins: an invalid model, a restart, the test agent, a variable of this Mac", () => {
  const broken = chosen();
  broken.status.running.brain = { ref: null, error: "the model name is invalid" };
  expect(say(broken)).toEqual({ ok: false, title: "Model A", problem: "the model name is invalid" });
  const waiting = chosen();
  waiting.status.restartRequired = true;
  expect(say(waiting)).toMatchObject({ ok: false, problem: "Engine could not switch yet: quit it from the menu bar icon and open it again." });
  const testing = chosen();
  testing.settings.agent = "mock";
  expect(say(testing)).toMatchObject({ ok: false, title: "Offline test agent" });
  const mocked = chosen();
  mocked.status.overriddenByEnv = ["LLM_PROVIDER"];
  expect(say(mocked)).toMatchObject({ ok: false, title: "Offline test agent", problem: "LLM_PROVIDER is set on this Mac, so no model answers you" });
  const forced = chosen();
  forced.status.overriddenByEnv = ["AGENTIC_MODEL_BRAIN"];
  forced.status.running.brain = { ref: DEFAULT, error: null };
  expect(say(forced)).toEqual({ ok: false, title: DEFAULT.slice(DEFAULT.indexOf(":") + 1), problem: "AGENTIC_MODEL_BRAIN is set on this Mac, so it decides which model answers." });
});

function band(serviceOf = ({ via }: SpeechModel) => (via === undefined ? { name: "On this Mac", local: true as const } : { name: via })) {
  const el = document.createElement("section");
  document.body.replaceChildren(el);
  const pressed: unknown[] = [];
  const { show, hear, give } = mountAnswersNow(el, { onPress: (job) => pressed.push(job), onFix: (fix, at) => pressed.push([fix, at]), serviceOf });
  const rowOf = (job: string): HTMLElement => el.querySelector<HTMLElement>(`[data-job="${job}"]`)!;
  const words = (job: string): (string | null)[] => [...rowOf(job).querySelectorAll(".ds-job-label, .ds-job-name, .ds-status, .ds-btn")].map((n) => n.textContent);
  return { el, pressed, show, hear, give, rowOf, words };
}

test("four rows from the start, each leading to its place; a problem brings a button that passes on which service it is about", () => {
  const { el, pressed, show, rowOf, words } = band();
  expect([...el.children].map((r) => (r as HTMLElement).dataset["job"])).toEqual(["thinks", "listens", "speaks", "tasks"]);
  expect(words("thinks")).toEqual(["Thinks", "Checking…"]);
  show(answersNow(chosen()));
  expect([words("thinks"), rowOf("thinks").matches("button")]).toEqual([["Thinks", "Model A", "Router"], true]);
  for (const job of ["thinks", "listens", "speaks"]) rowOf(job).click();
  show(answersNow(chosen("missing")));
  expect([words("thinks"), rowOf("thinks").dataset["ok"]]).toEqual([["Thinks", "Model A", "No key. Connect its service again first", "Add a key"], "false"]);
  rowOf("thinks").querySelector("button")!.click();
  expect(pressed).toEqual(["thinks", "listens", "speaks", ["add-key", "compat:router"]]);
});

test("news about one row leaves the others alone and keeps the focus where it was", () => {
  const { show, hear, rowOf } = band();
  show(answersNow(chosen()));
  rowOf("listens").focus();
  const speaks = rowOf("speaks");
  hear({ hears: { name: "Ears" }, hearsAgain: [], speaks: [] });
  expect(document.activeElement).toBe(rowOf("listens"));
  hear({ hears: { name: "Other ears" }, hearsAgain: [], speaks: [] });
  expect(document.activeElement).toBe(rowOf("listens"));
  expect(rowOf("speaks")).not.toBe(speaks);
  const kept = rowOf("speaks");
  hear({ hears: { name: "Ears" }, hearsAgain: [], speaks: [] });
  expect(rowOf("speaks")).toBe(kept);
});

const spoken = (speech?: SpeechState): (string | null)[][] => {
  const b = band();
  b.hear(speech);
  return ["listens", "speaks"].map(b.words);
};

test("the band names what listens and what speaks, and says so when the voice is off, fails or has no model", () => {
  expect(spoken()).toEqual([["Listens", "Checking…"], ["Speaks", "Checking…"]]);
  expect(spoken("off")).toEqual([["Listens", "Voice is off"], ["Speaks", "Voice is off"]]);
  expect(spoken("failed")).toEqual([["Listens", "Not working now", "Voice did not start"], ["Speaks", "Not working now", "Voice did not start"]]);
  expect(spoken({ hears: { name: "Ears" }, hearsAgain: [], speaks: [{ langs: ["en", "uk"], model: { name: "Mouth (one voice, 21 languages)" } }] })).toEqual([["Listens", "Ears", "On this Mac"], ["Speaks", "Mouth", "On this Mac"]]);
  expect(spoken({ hearsAgain: [], speaks: [{ langs: ["en"] }] })).toEqual([["Listens", "No model right now", "Engine can't hear you"], ["Speaks", "No model right now", "Engine can't speak"]]);
});

test("several models per language are all named, once each; a mix of cloud and Mac says which is where", () => {
  const cloud = { name: "scribe", via: "Service" };
  expect(spoken({ hears: { name: "Ears" }, hearsAgain: [{ lang: "uk", model: { name: "Second" } }, { lang: "pl", model: { name: "Ears" } }], speaks: [{ langs: ["en"], model: cloud }, { langs: ["uk"], model: { name: "Mouth" } }] })).toEqual([
    ["Listens", "Ears, Second", "On this Mac"],
    ["Speaks", "scribe with Service, Mouth on this Mac"],
  ]);
  expect(spoken({ hears: cloud, hearsAgain: [], speaks: [{ langs: ["en"], model: cloud }] })).toEqual([["Listens", "scribe", "Service"], ["Speaks", "scribe", "Service"]]);
});

test("two models whose names differ only in the brackets keep the brackets; one alone goes without", () => {
  const [a, b] = [{ name: "Ears (many)" }, { name: "Ears (tuned)" }];
  const speaks = [{ langs: ["en"], model: { name: "Mouth" } }];
  expect(spoken({ hears: a, hearsAgain: [{ lang: "uk", model: b! }], speaks })[0]).toEqual(["Listens", "Ears (many), Ears (tuned)", "On this Mac"]);
  expect(spoken({ hears: a, hearsAgain: [], speaks })[0]).toEqual(["Listens", "Ears", "On this Mac"]);
});

test("the row Tasks says which models take tasks and what works now, and opens its page", () => {
  const { pressed, give, rowOf, words } = band();
  give({ name: "2 models", place: "1 working now" });
  expect(words("tasks")).toEqual(["Tasks", "2 models", "1 working now"]);
  rowOf("tasks").click();
  expect(pressed).toEqual(["tasks"]);
});
