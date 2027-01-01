import type { SpeechModel, SpeechState } from "@agentic/contracts";
import { icon, jobRow } from "../ui/index.js";
import type { SettingsApiDeps } from "./api.js";
import { ENGINE_LOCAL_SERVER, fetchLocalModels, type LocalModels } from "./local-servers.js";
import { brandOf, pageOf, serviceMark, serviceOf, type Service } from "./model-service.js";
import type { TasksNow } from "./model-state.js";
import { BRAIN_VAR, keyOf, modelName, modelUnchosen, myModels, problemOf, switchNote, talkingRef } from "./my-models.js";
import { parseRef } from "./refs.js";
import type { KeyTrouble } from "./remote-models.js";
import { speechJobs, type SpeechJobs, type SpeechNow } from "./speech-now.js";
import type { SettingsView } from "./types.js";

export type Fix = "connect" | "add-key" | "change-key" | "add-credit" | "check" | "mac-models";
export type TroubleOf = (provider: string) => KeyTrouble["kind"] | undefined;

export interface AnswersNow {
  ok: boolean;
  title: string;
  service?: Service;
  problem?: string;
  fix?: Fix;
  at?: string;
}

export interface LocalProblem {
  ref: string;
  line: string;
  fix: Fix;
}

const FIX_TEXT: Readonly<Record<Fix, string>> = { connect: "Connect a service", "add-key": "Add a key", "change-key": "Change key", "add-credit": "See what to do", check: "Check again", "mac-models": "Models on this Mac" };
const AGENT_VAR = "LLM_PROVIDER";

export function testAgent(view: SettingsView): AnswersNow | undefined {
  const title = "Offline test agent";
  if (view.settings.agent === "mock") return { ok: false, title, problem: "No model answers you. Pick one of yours" };
  const forced = view.status.runningAgent === "mock" && view.status.overriddenByEnv.includes(AGENT_VAR);
  return forced ? { ok: false, title, problem: `${AGENT_VAR} is set on this Mac, so no model answers you` } : undefined;
}

type Why = Pick<AnswersNow, "problem" | "fix" | "at">;

function whyNot(view: SettingsView, ref: string, local: LocalProblem | undefined, troubleOf: TroubleOf): Why | undefined {
  const missing = problemOf(view, ref);
  const key = keyOf(view, ref);
  const at = pageOf(view, { ref });
  if (missing !== undefined) return { problem: `${missing}. Connect its service again first`, ...(key?.state === "missing" ? { fix: "add-key", at } : { fix: "connect" }) };
  if (key?.state === "denied") return { problem: "Keychain denied access, so Engine can't read the key", fix: "check" };
  if (key?.state === "unavailable") return { problem: "Keychain unavailable, so Engine can't read the key", fix: "check" };
  const note = switchNote(view);
  if (note !== undefined) return { problem: note };
  const trouble = key === undefined ? undefined : troubleOf(key.provider);
  const company = brandOf(serviceOf(view, ref).name);
  if (trouble === "key_refused") return { problem: `${company} did not accept the key`, fix: "change-key", at };
  if (trouble === "no_credit") return { problem: `${company} says this key has no credit left`, fix: "add-credit", at };
  return local?.ref === ref ? { problem: local.line, fix: local.fix } : undefined;
}

export function answersNow(view: SettingsView, local?: LocalProblem, troubleOf: TroubleOf = () => undefined): AnswersNow {
  const test = testAgent(view);
  if (test !== undefined) return test;
  const forced = view.status.overriddenByEnv.includes(BRAIN_VAR) ? view.status.running.brain.ref : null;
  const ref = forced ?? talkingRef(view);
  if (ref === null || (forced === null && myModels(view).length === 0)) return { ok: false, title: "No model yet", problem: (modelUnchosen(view) ? switchNote(view) : undefined) ?? "Engine needs a model to answer you", fix: "connect" };
  const about = { title: myModels(view).find((m) => m.ref === ref)?.name ?? modelName(view, ref), service: serviceOf(view, ref) };
  const why = forced !== null ? { problem: switchNote(view) ?? "" } : whyNot(view, ref, local, troubleOf);
  return { ok: why === undefined, ...about, ...why };
}

const untagged = (id: string): string => id.replace(/:latest$/, "");

function localLine(server: string, label: string, model: string, found: LocalModels): Omit<LocalProblem, "ref"> | undefined {
  if (found.reachable) return found.models.map(untagged).includes(untagged(model)) ? undefined : { line: `${label} no longer has this model`, fix: "mac-models" };
  if (found.reason !== "unreachable" && found.reason !== "bad_reply") return undefined;
  if (server === ENGINE_LOCAL_SERVER) return { line: "Engine's own models are not running yet. Wait a moment, then check again", fix: "check" };
  return { line: `${label} is not running. Open it, then check again`, fix: "check" };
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

export type Job = "thinks" | "tasks" | keyof SpeechJobs;

export interface BandDeps {
  onPress(job: Job): void;
  onFix(fix: Fix, at?: string): void;
  serviceOf(model: SpeechModel): Service;
}

export interface AnswersBand {
  show(now: AnswersNow): void;
  hear(speech: SpeechState | undefined): void;
  give(tasks: TasksNow): void;
}

const MARK = 34;
const JOB_ICONS = { thinks: "brain", listens: "mic", speaks: "wave", tasks: "checklist" } as const;
const JOB_NAMES: Readonly<Record<Job, string>> = { thinks: "Thinks", listens: "Listens", speaks: "Speaks", tasks: "Tasks" };

interface JobNow {
  name: string;
  service?: Service | undefined;
  place?: string | undefined;
  problem?: string | undefined;
  fix?: Fix | undefined;
  at?: string | undefined;
}

export function mountAnswersNow(el: HTMLElement, { onPress, onFix, serviceOf: serviceFor }: BandDeps): AnswersBand {
  const shown = new Map<Job, { key: string; row: HTMLElement }>();

  function put(job: Job, now: JobNow): void {
    const key = JSON.stringify(now);
    const had = shown.get(job);
    if (had?.key === key) return;
    const { name, service, place, problem, fix, at } = now;
    const row = jobRow({
      label: JOB_NAMES[job], name, lead: service === undefined ? icon(JOB_ICONS[job], MARK) : serviceMark(service, MARK),
      ...(place === undefined ? {} : { aside: place }), ...(problem === undefined ? {} : { problem }), ...(fix === undefined ? {} : { fix: FIX_TEXT[fix] }),
      onClick: () => (fix === undefined ? onPress(job) : onFix(fix, at)),
      attrs: { name: `now ${job}`, "data-item": `job ${job}`, ...(fix === undefined ? {} : { "data-fix": fix }) },
    });
    row.dataset["job"] = job;
    row.dataset["ok"] = String(problem === undefined);
    const isFocused = had?.row.contains(document.activeElement) === true;
    if (had === undefined) el.append(row);
    else had.row.replaceWith(row);
    shown.set(job, { key, row });
    if (isFocused) (row.matches("button") ? row : row.querySelector("button"))?.focus({ preventScroll: true });
  }

  const speechOf = ({ name, model, isMixed, problem }: SpeechNow): JobNow => {
    const service = model === undefined ? undefined : serviceFor(model);
    return { name, service, place: isMixed === true ? undefined : service?.name, problem };
  };
  const show = ({ title, service, problem, fix, at, ok }: AnswersNow): void =>
    put("thinks", { name: title, service, place: ok && service !== undefined ? (service.local === true ? "On this Mac" : brandOf(service.name)) : undefined, problem, fix, at });
  const hear = (speech: SpeechState | undefined): void => {
    const { listens, speaks } = speechJobs(speech);
    put("listens", speechOf(listens));
    put("speaks", speechOf(speaks));
  };
  put("thinks", { name: "Checking…" });
  hear(undefined);
  put("tasks", { name: "Checking…" });
  return { show, hear, give: (tasks) => put("tasks", tasks) };
}
