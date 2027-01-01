import { background } from "../../lifecycle/background.js";
import { loadVoiceModels, removeVoiceModel, requestVoiceDownload, stopVoiceModel, type SettingsApiDeps, type VoiceModelsResult } from "../api.js";
import type { VoiceModelsView } from "../types.js";
import { isBusy } from "./load.js";

const MAX_FAILED_POLLS = 5;

export interface VoiceModelsDeps {
  api: SettingsApiDeps;
  onChange(): void;
  pollMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface VoiceModelsStore {
  view(): VoiceModelsView | null;
  note(): string;
  asked(): ReadonlySet<string>;
  failed(id: string): string;
  refresh(): Promise<void>;
  download(ids: readonly string[]): Promise<void>;
  stop(ids: readonly string[]): Promise<void>;
  remove(ids: readonly string[]): Promise<void>;
  destroy(): void;
}

function wordsOf(r: Exclude<VoiceModelsResult, { kind: "ok" }>): string {
  if (r.kind === "refused") return r.detail;
  return r.kind === "unauthorized" ? "The engine did not accept this app's token." : "Engine unreachable. Is it running?";
}

async function removeUnused(api: SettingsApiDeps, id: string): Promise<VoiceModelsResult> {
  const now = await loadVoiceModels(api);
  if (now.kind !== "ok") return now;
  return now.view.inUse.includes(id) ? { kind: "refused", detail: "Not deleted: Engine started to use it." } : removeVoiceModel(api, id);
}

export function createVoiceModels(deps: VoiceModelsDeps): VoiceModelsStore {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const asked = new Set<string>();
  let view: VoiceModelsView | null = null;
  const failed = new Map<string, string>();
  let note = "";
  let timer: unknown = null;
  let destroyed = false;
  let seq = 0;
  let applied = 0;
  let failures = 0;

  function apply(n: number, r: VoiceModelsResult): void {
    if (destroyed || n < applied) return;
    applied = n;
    failures = r.kind === "ok" || r.kind === "refused" ? 0 : failures + 1;
    if (r.kind === "ok") view = r.view;
    note = r.kind === "ok" ? "" : wordsOf(r);
    deps.onChange();
    schedule();
  }

  function schedule(): void {
    if (timer !== null || view === null || !isBusy(view) || failures >= MAX_FAILED_POLLS) return;
    timer = setTimer(() => {
      timer = null;
      background(refresh(), "settings/voice/models-store");
    }, deps.pollMs ?? 1000);
  }

  async function ask(send: () => Promise<VoiceModelsResult>): Promise<void> {
    if (destroyed) return;
    const n = ++seq;
    apply(n, await send());
  }

  const refresh = (): Promise<void> => ask(() => loadVoiceModels(deps.api));

  const each = async (ids: readonly string[], send: (api: SettingsApiDeps, id: string) => Promise<VoiceModelsResult>): Promise<void> => {
    for (const id of ids) {
      failed.delete(id);
      await ask(async () => {
        const r = await send(deps.api, id);
        if (r.kind !== "ok") failed.set(id, wordsOf(r));
        return r;
      });
    }
  };

  return {
    view: () => view,
    note: () => note,
    asked: () => asked,
    failed: (id) => failed.get(id) ?? "",
    refresh,
    async download(ids) {
      for (const id of ids) {
        asked.add(id);
        failed.delete(id);
      }
      deps.onChange();
      for (const id of ids) {
        await ask(async () => {
          const r = await requestVoiceDownload(deps.api, id);
          asked.delete(id);
          return r;
        });
      }
      deps.onChange();
    },
    stop: (ids) => each(ids, stopVoiceModel),
    remove: (ids) => each(ids, removeUnused),
    destroy() {
      destroyed = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
  };
}
