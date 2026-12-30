import { button } from "../ui/index.js";
import type { SpeechState } from "@agentic/contracts";
import { h } from "./dom.js";
import { speechParts } from "./speech-now.js";
import { ENGINE_LOCAL_SERVER, fetchLocalModels, type LocalModels } from "./local-servers.js";
import type { SettingsApiDeps } from "./api.js";
import { connectedBy, serviceMark, serviceOf, type Service } from "./model-service.js";
import { BRAIN_VAR, keyOf, modelName, modelUnchosen, myModels, problemOf, switchNote, talkingRef } from "./my-models.js";
import { parseRef } from "./refs.js";
import type { SettingsView } from "./types.js";

export type Fix = "connect" | "add-key" | "check" | "mac-models";

export interface AnswersNow {
  ok: boolean;
  title: string;
  line: string;
  service?: Service;
  fix?: Fix;
  key?: string;
}

export interface LocalProblem {
  ref: string;
  line: string;
  fix: Fix;
}

const FIX_TEXT: Record<Fix, string> = { connect: "Connect a service", "add-key": "Add a key", check: "Check again", "mac-models": "Models on this Mac" };
const AGENT_VAR = "LLM_PROVIDER";

function testAgent(view: SettingsView): AnswersNow | undefined {
  const title = "Offline test agent";
  if (view.settings.agent === "mock") return { ok: false, title, line: "No model answers you. Pick one of yours." };
  const forced = view.status.runningAgent === "mock" && view.status.overriddenByEnv.includes(AGENT_VAR);
  return forced ? { ok: false, title, line: `${AGENT_VAR} is set on this Mac, so no model answers you.` } : undefined;
}

function whyNot(view: SettingsView, ref: string, local: LocalProblem | undefined): Pick<AnswersNow, "line" | "fix" | "key"> | undefined {
  const problem = problemOf(view, ref);
  const key = keyOf(view, ref);
  if (problem !== undefined) return { line: `${problem}. Connect its service again first.`, ...(key?.state === "missing" ? { fix: "add-key", key: key.name } : { fix: "connect" }) };
  if (key?.state === "denied") return { line: "Keychain denied access, so Engine can't read the key.", fix: "check" };
  if (key?.state === "unavailable") return { line: "Keychain unavailable, so Engine can't read the key.", fix: "check" };
  const note = switchNote(view);
  if (note !== undefined) return { line: note };
  return local?.ref === ref ? { line: local.line, fix: local.fix } : undefined;
}

export function answersNow(view: SettingsView, local?: LocalProblem): AnswersNow {
  const test = testAgent(view);
  if (test !== undefined) return test;
  const forced = view.status.overriddenByEnv.includes(BRAIN_VAR) ? view.status.running.brain.ref : null;
  const ref = forced ?? talkingRef(view);
  if (ref === null || (forced === null && myModels(view).length === 0)) return { ok: false, title: "No model yet", line: modelUnchosen(view) ? (switchNote(view) ?? "") : "Connect a service first.", fix: "connect" };
  const about = { title: myModels(view).find((m) => m.ref === ref)?.name ?? modelName(view, ref), service: serviceOf(view, ref) };
  const why = forced !== null ? { line: switchNote(view) ?? "" } : whyNot(view, ref, local);
  return why !== undefined ? { ok: false, ...about, ...why } : { ok: true, ...about, line: `Answers you now. ${connectedBy(view, ref)}.` };
}

const untagged = (id: string): string => id.replace(/:latest$/, "");

function localLine(server: string, label: string, model: string, found: LocalModels): Omit<LocalProblem, "ref"> | undefined {
  if (found.reachable) return found.models.map(untagged).includes(untagged(model)) ? undefined : { line: `${label} no longer has this model.`, fix: "mac-models" };
  if (found.reason !== "unreachable" && found.reason !== "bad_reply") return undefined;
  if (server === ENGINE_LOCAL_SERVER) return { line: "Engine's own models are not running yet. Wait a moment, then check again.", fix: "check" };
  return { line: `${label} is not running. Open it, then check again.`, fix: "check" };
}

export async function checkLocalModel(api: SettingsApiDeps, view: SettingsView): Promise<LocalProblem | undefined> {
  const ref = talkingRef(view);
  const parts = ref === null ? null : parseRef(ref);
  if (ref === null || !parts) return undefined;
  const service = serviceOf(view, ref);
  if (service.local !== true) return undefined;
  const problem = localLine(parts.endpoint, service.name, parts.model, await fetchLocalModels(api, parts.endpoint));
  return problem === undefined ? undefined : { ref, ...problem };
}

export interface AnswersBand {
  show(now: AnswersNow): void;
  hear(speech: SpeechState | undefined): void;
}

export function mountAnswersNow(el: HTMLElement, onFix: (fix: Fix, key?: string) => void): AnswersBand {
  const mark = h("div", { className: "an-mark", attrs: { "aria-hidden": "true" } });
  const said = h("div", { className: "an-text", attrs: { role: "status" } });
  const press = h("div", { className: "an-fix" });
  const voice = h("div", { className: "an-voice" });
  el.append(mark, said, press, voice);
  el.hidden = true;
  let shown = "";
  let heard = "";
  const hear = (speech: SpeechState | undefined): void => {
    const parts = speechParts(speech);
    const next = JSON.stringify(parts);
    if (next === heard) return;
    heard = next;
    voice.replaceChildren(...parts.map((p) => h("div", {}, [h("p", { className: "an-line", text: p.does }), h("p", { className: "an-model", text: p.name })])));
  };
  const show = (now: AnswersNow): void => {
    const next = JSON.stringify(now);
    if (next === shown) return;
    shown = next;
    el.hidden = false;
    el.dataset["ok"] = String(now.ok);
    mark.replaceChildren(serviceMark(now.service ?? { name: now.title }, 64));
    said.replaceChildren(h("p", { className: "an-title", text: now.title }), h("p", { className: "an-line", text: now.line }));
    const { fix } = now;
    if (fix === undefined) return press.replaceChildren();
    press.replaceChildren(button(FIX_TEXT[fix], { onClick: () => onFix(fix, now.key), attrs: { "data-fix": fix } }));
  };
  return { show, hear };
}
