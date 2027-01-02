import { VOICE_LIBRARIES } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import type { VoiceModelsResult } from "../settings/api.js";
import type { ModelState, VoiceModelsView } from "../settings/types.js";
import { isBusy, isGone } from "../settings/voice/load.js";

export interface VoiceModelsApi {
  load(): Promise<VoiceModelsResult>;
  download(model: string): Promise<VoiceModelsResult>;
  pollMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

const MB = 1_000_000;

export type PartAt = "unknown" | "here" | "builtin" | "going" | "installing" | "queued" | "failed" | "missing";

export interface Part {
  at: PartAt;
  have: number;
  total: number;
  failed?: { id: string; detail: string };
}

const isHere = (s: ModelState | undefined): boolean => s?.state === "installed" || s?.state === "builtin";

export const allHere = (view: VoiceModelsView, ids: readonly string[]): boolean => ids.every((id) => isHere(view.states[id]) || isGone(view, id));

export function sizeMb(view: VoiceModelsView, id: string): number {
  if (view.states[id]?.state === "builtin") return 0;
  return [...view.models, ...view.helpers].find((m) => m.id === id)?.sizeMb ?? 0;
}

function atOf(view: VoiceModelsView, ids: readonly string[], asked: ReadonlySet<string>): PartAt {
  const states = ids.map((id) => ({ id, state: view.states[id]?.state }));
  const some = (state: ModelState["state"]): boolean => states.some((s) => s.state === state);
  if (states.some((s) => s.state === undefined)) return "unknown";
  const loading = states.filter((s) => s.state === "downloading");
  if (loading.length > 0) return loading.every((s) => s.id === VOICE_LIBRARIES.id) ? "installing" : "going";
  if (ids.some((id) => asked.has(id))) return "queued";
  if (some("queued")) {
    const onlyLooking = !Object.entries(view.states).some(([id, s]) => id !== VOICE_LIBRARIES.id && (s.state === "queued" || s.state === "downloading"));
    return onlyLooking ? "unknown" : "queued";
  }
  if (some("failed")) return "failed";
  if (some("missing")) return "missing";
  return some("installed") ? "here" : "builtin";
}

export function partOf(view: VoiceModelsView | null, ids: readonly string[], asked: ReadonlySet<string>): Part {
  if (view === null) return { at: "unknown", have: 0, total: 0 };
  let have = 0;
  let total = 0;
  let failed: Part["failed"];
  for (const id of ids) {
    const s = view.states[id];
    const mb = sizeMb(view, id);
    total += mb;
    if (s?.state === "installed") have += mb;
    if (s?.state === "downloading") have += Math.min(s.bytes / MB, mb);
    if (s?.state === "failed") failed ??= { id, detail: s.detail };
  }
  return { at: atOf(view, ids, asked), have, total, ...(failed !== undefined ? { failed } : {}) };
}

export interface VoiceLoad {
  view(): VoiceModelsView | null;
  problem(): string;
  asked(): ReadonlySet<string>;
  watch(): void;
  download(ids: readonly string[]): Promise<void>;
  destroy(): void;
}

export interface VoiceLoadDeps {
  api: VoiceModelsApi;
  waiting(): boolean;
  onChange(): void;
}

export function createVoiceLoad({ api, waiting, onChange }: VoiceLoadDeps): VoiceLoad {
  const setTimer = api.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = api.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const asked = new Set<string>();
  let view: VoiceModelsView | null = null;
  let problem = "";
  let timer: unknown = null;
  let loading = false;
  let ended = false;
  let seq = 0;
  let applied = 0;

  function apply(n: number, r: VoiceModelsResult, silent: string): void {
    if (ended || n < applied) return;
    applied = n;
    if (r.kind === "ok") view = r.view;
    problem = r.kind === "ok" ? "" : r.kind === "refused" ? r.detail : silent;
    onChange();
  }

  function watch(): void {
    if (ended || loading || timer !== null) return;
    if (view !== null && !isBusy(view) && !waiting()) return;
    timer = setTimer(() => {
      timer = null;
      background(refresh(), "onboarding/voice-load");
    }, api.pollMs ?? 1000);
  }

  async function refresh(): Promise<void> {
    loading = true;
    const n = ++seq;
    const r = await api.load();
    loading = false;
    apply(n, r, view === null ? "" : "Engine does not answer. I keep asking.");
    watch();
  }

  return {
    view: () => view,
    problem: () => problem,
    asked: () => asked,
    watch() {
      if (seq > 0) watch();
      else if (!ended) background(refresh(), "onboarding/voice-load");
    },
    async download(ids) {
      for (const id of ids) asked.add(id);
      onChange();
      for (const id of ids) {
        const n = ++seq;
        const r = await api.download(id);
        asked.delete(id);
        apply(n, r, "Engine did not answer. Try again.");
      }
      watch();
    },
    destroy() {
      ended = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}
