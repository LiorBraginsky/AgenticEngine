import { whyNoTasks, type TaskRow } from "@agentic/contracts";
import type { KeyRemovalResult } from "./api.js";
import { bare, downloadText, isVoicePart } from "./job-rows.js";
import { downloadsFor, giveBack, thinksInstead, type Context } from "./job-switch.js";
import { serviceAt } from "./model-service.js";
import { doTasks } from "./model-state.js";
import { BRAIN_VAR, isOfProvider, myModels, problemOf, talkingRef } from "./my-models.js";
import { doerOf, isForced, MEMORY_VAR, PARTS, rememberingNow, serviceNow, thinkingNow, type Known, type Part, type VoicePart } from "./one-key.js";
import type { EngineSettings } from "./types.js";
import { listed } from "./voice/choices.js";
import { cloudOf, disconnect } from "./voice/cloud-choice.js";

export interface Leave {
  next: EngineSettings;
  moved: readonly Part[];
  stuck: readonly Part[];
  isAnswerless: boolean;
  taskModels: readonly string[];
}

const DOING = { listens: "listening", speaks: "speaking" } as const;
const FORCED = [["thinks", BRAIN_VAR, "answers you"], ["remembers", MEMORY_VAR, "remembers"]] as const;

const withSettings = (k: Known, settings: EngineSettings): Known => ({ ...k, view: { ...k.view, settings } });
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function jobsOf({ view, services }: Known, provider: string): Part[] {
  const { voice, models } = view.settings;
  const does: Readonly<Record<Part, boolean>> = {
    thinks: isOfProvider(view, provider, talkingRef(view)),
    listens: serviceNow(voice, services, "listens")?.keyProvider === provider,
    speaks: serviceNow(voice, services, "speaks")?.keyProvider === provider,
    remembers: isOfProvider(view, provider, models.memory ?? talkingRef(view)),
  };
  return PARTS.filter((part) => does[part]);
}

export function leaving(k: Known, provider: string, context: Context, isForGood: boolean): Leave {
  const { view } = k;
  const next = structuredClone(view.settings);
  const jobs = jobsOf(k, provider);
  const isAnswerless = jobs.includes("thinks") && thinksInstead(view, provider, context) === undefined;
  const moved = jobs.filter((part) => !isAnswerless || (part !== "thinks" && (part !== "remembers" || view.settings.models.memory !== null)));
  giveBack(next, k, provider, moved, context);
  const taskModels = doTasks(view).filter((m) => isOfProvider(view, provider, m.ref)).map((m) => m.name);
  if (taskModels.length > 0) {
    next.myModels = myModels(withSettings(k, next).view).map((m) => (isOfProvider(view, provider, m.ref) && whyNoTasks(m) === undefined ? { ...m, tasks: false } : m));
  }
  if (isForGood) {
    const { services, hear, speak } = cloudOf(next.voice);
    const own = k.services.filter((s) => s.keyProvider === provider).map((s) => s.id);
    for (const id of own) if ([...services, hear?.service, speak?.service].includes(id)) disconnect(next.voice, id);
  }
  return { next, moved, stuck: FORCED.filter(([part, name]) => isForced(view, name) && isOfProvider(view, provider, part === "thinks" ? thinkingNow(view) : rememberingNow(view))).map(([part]) => part), isAnswerless, taskModels };
}

export const isUsed = ({ moved, stuck, isAnswerless, taskModels }: Leave): boolean => moved.length > 0 || stuck.length > 0 || isAnswerless || taskModels.length > 0;

function modelsAfter(k: Known, after: Known, moved: readonly Part[], isDone: boolean): string[] {
  const [thinks, remembers] = [doerOf(after, "thinks"), doerOf(after, "remembers")];
  const said = (who: string | undefined, does: readonly (readonly [string, string])[]): string => `${who ?? "Nothing"} ${isDone ? listed(does.map(([now]) => now)) : `will ${listed(does.map(([, will]) => will))}`}.`;
  const answers = ["answers you", "answer you"] as const;
  const keeps = ["remembers for you", "remember for you"] as const;
  const isMemoryMoved = moved.includes("remembers") && !isForced(k.view, MEMORY_VAR);
  if (!moved.includes("thinks") || isForced(k.view, BRAIN_VAR)) return isMemoryMoved ? [said(remembers, [keeps])] : [];
  if (isMemoryMoved && remembers === thinks) return [said(thinks, [answers, keeps])];
  return [said(thinks, [answers]), ...(isMemoryMoved ? [said(remembers, [keeps])] : [])];
}

function voiceAfter(after: Known, moved: readonly Part[], isDone: boolean): string[] {
  const { view, services } = after;
  const places = new Map<string, VoicePart[]>();
  for (const part of moved.filter(isVoicePart)) {
    const by = serviceNow(view.settings.voice, services, part)?.label;
    const place = by === undefined ? "back to this Mac" : `to ${by}`;
    places.set(place, [...(places.get(place) ?? []), part]);
  }
  return [...places].map(([place, parts]) => `${capital(listed(parts.map((p) => DOING[p])))} ${isDone ? "went" : parts.length === 1 ? "goes" : "go"} ${place}.`);
}

function downloadAfter(k: Known, after: Known, moved: readonly Part[]): string[] {
  const [part, ...more] = moved.filter(isVoicePart);
  if (part === undefined) return [];
  const load = downloadsFor(k, k.view.settings.voice, after.view.settings.voice, part);
  const canDownload = k.models?.canDownload === true;
  if (more.length === 0) return [downloadText(part, load, bare(doerOf(after, part)) ?? "", canDownload) ?? []].flat();
  const until = "Until then it may not hear you, and the macOS voice may speak.";
  if (load.isGoing) return [`The models for this are still downloading. ${until}`];
  return load.size === undefined ? [] : [canDownload ? `Engine will download ${load.size} for this. ${until}` : `${load.size} for this is not on this Mac. ${until}`];
}

export function afterLeaving(k: Known, { next, moved, isAnswerless }: Leave, isDone = false): string {
  const after = withSettings(k, next);
  return [
    ...(isAnswerless && !isForced(k.view, BRAIN_VAR) ? ["Nothing will answer you until you choose another model."] : []),
    ...modelsAfter(k, after, moved, isDone), ...voiceAfter(after, moved, isDone),
    ...(isDone ? [] : downloadAfter(k, after, moved)),
  ].join(" ");
}

export function stuckText(name: string, { stuck }: Leave): string {
  return FORCED.filter(([part]) => stuck.includes(part)).map(([, variable, does]) => `${variable} is set on this Mac, so Engine can't choose another model for the job where ${name} ${does}.`).join(" ");
}

const count = (n: number): string => `${n} ${n === 1 ? "task" : "tasks"}`;

function tasksAfter(k: Known, provider: string, name: string, { next, isAnswerless, taskModels, moved }: Leave, tasks: readonly TaskRow[]): string[] {
  const { view } = k;
  const going = tasks.filter((t) => (t.status === "working" || t.status === "waiting") && isOfProvider(view, provider, t.model?.ref ?? null));
  const main = thinkingNow(view);
  const follows = isAnswerless || !moved.includes("thinks") ? [] : going.filter((t) => t.model?.ref === main);
  const stops = going.length - follows.length;
  const left = doTasks(withSettings(k, next).view).filter((m) => !isOfProvider(view, provider, m.ref));
  return [
    ...(stops === 0 ? [] : [`${count(stops)} set to ${name} ${stops === 1 ? "stops" : "stop"}.`]),
    ...(follows.length === 0 ? [] : [`${count(follows.length)} ${name} does now ${follows.length === 1 ? "goes" : "go"} on with ${bare(doerOf(withSettings(k, next), "thinks")) ?? "another model"}, or ${follows.length === 1 ? "stops if you set it" : "stop if you set them"} to ${name}.`]),
    ...(taskModels.length === 0 ? [] : [`${listed(taskModels)} can't do tasks any more${left.length === 0 ? ", and no other model is left for them" : ""}.`]),
  ];
}

export interface Question {
  title: string;
  text: string[];
  yes: string;
}

const changesOf = (k: Known, provider: string, name: string, way: Leave, tasks: readonly TaskRow[]): string =>
  [afterLeaving(k, way), stuckText(name, way), ...tasksAfter(k, provider, name, way, tasks)].filter((t) => t !== "").join(" ") || `${name} does nothing for you now, so nothing else changes.`;

export function disconnectWords(k: Known, provider: string, way: Leave, tasks: readonly TaskRow[]): Question {
  const { view } = k;
  const { name } = serviceAt(view, provider);
  const company = view.catalog.providers.find((p) => p.keyProvider === provider)?.account?.company ?? name;
  return {
    title: `Disconnect ${name}?`,
    text: [
      `Engine deletes your ${name} key from the Keychain on this Mac. To use ${name} again, paste a key again.`,
      changesOf(k, provider, name, way, tasks),
      `The key stays valid at ${company}. To switch it off everywhere, delete it there too.`,
    ],
    yes: "Disconnect and delete key",
  };
}

export function removeWords(k: Known, server: string, way: Leave, tasks: readonly TaskRow[]): Question {
  const { view } = k;
  const provider = serverProvider(server);
  const key = view.status.keys.find((x) => x.provider === provider);
  const isInEnv = key?.inEnv === true;
  const hasKey = view.keyEntry === true && key !== undefined && key.state !== "missing" && !isInEnv;
  const without = withSettings(k, structuredClone(way.next)).view;
  delete without.settings.endpoints[server];
  const isCutOff = myModels(view).some((m) => isOfProvider(view, provider, m.ref) && problemOf(without, m.ref) !== undefined);
  return {
    title: `Remove ${server}?`,
    text: [
      hasKey ? `Engine deletes the key of ${server} from the Keychain on this Mac and takes the server out of your settings. To use it again, add it with its key again.` : "Engine takes this server out of your settings. To use it again, add it again.",
      `${changesOf(k, provider, server, way, tasks)}${isCutOff ? ` The models of ${server} stay in My models, but can't be used.` : ""}`,
      ...(isInEnv ? [envText(key.name)] : []),
      ...(hasKey ? ["The key stays valid on the server. To switch it off everywhere, delete it there too."] : []),
    ],
    yes: hasKey ? "Remove and delete key" : "Remove",
  };
}

export const serverProvider = (name: string): string => `compat:${name}`;
export const envText = (item: string): string => `A key still comes from ${item} in the environment. Remove it there.`;

export interface Deleting {
  name: string;
  item: string;
  isLetGo: boolean;
}

export function notDeleted(r: Exclude<KeyRemovalResult, { kind: "ok" }>, { name, item, isLetGo }: Deleting): string {
  const done = isLetGo ? `Engine stopped using ${name}, but` : `${name} still has a job, and`;
  if (r.kind === "unauthorized") return `${done} the key is not deleted: the engine did not accept this app's token.`;
  if (r.kind === "unreachable") return "Engine did not say whether the key is gone. Try again.";
  if (r.error === "not_removed") return `${done} the key is still in your Keychain. Try again, or delete ${item} in Keychain Access.`;
  if (r.error === "not_checked") return `Engine couldn't check whether the key is gone. Try again, or look for ${item} in Keychain Access.`;
  return r.detail ?? `${done} the key is not deleted. Try again.`;
}
