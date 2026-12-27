import type { DataRetention } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import type { SettingsApiDeps } from "./api.js";
import { dataConditionOf } from "./data-notice.js";
import { fetchRetention } from "./remote-models.js";
import type { SettingsView } from "./types.js";

export interface RetentionWatch {
  readonly api: SettingsApiDeps;
  opened(): void;
  seen(view: SettingsView): void;
  keyChanged(provider: string): void;
  retentionOf(provider: string): DataRetention | undefined;
  onAnswer(listener: () => void): void;
}

export function watchRetention(api: SettingsApiDeps): RetentionWatch {
  const known = new Map<string, DataRetention>();
  const asked = new Map<string, { answered: boolean }>();
  let open = false;
  let view: SettingsView | undefined;
  let tell = (): void => undefined;

  function learn(provider: string, now: DataRetention | undefined): void {
    if (known.get(provider) === now) return;
    if (now === undefined) known.delete(provider);
    else known.set(provider, now);
    tell();
  }

  async function ask(provider: string, vendor: string): Promise<void> {
    const mine = { answered: false };
    asked.set(provider, mine);
    const now = await fetchRetention(api, vendor);
    if (asked.get(provider) !== mine) return;
    mine.answered = true;
    learn(provider, now);
  }

  function forget(provider: string): void {
    asked.delete(provider);
    learn(provider, undefined);
  }

  function askMissing(): void {
    if (!open || view === undefined) return;
    for (const { keyProvider, vendor } of view.catalog.providers) {
      if (keyProvider === undefined || dataConditionOf(view, keyProvider) === undefined) continue;
      if (!view.status.keys.some((k) => k.provider === keyProvider && k.state === "present")) forget(keyProvider);
      else if (!asked.has(keyProvider)) background(ask(keyProvider, vendor), "settings/data-retention");
    }
  }

  return {
    api,
    opened() {
      open = true;
      for (const [provider, { answered }] of asked) if (answered) asked.delete(provider);
      askMissing();
    },
    seen(latest) {
      view = latest;
      askMissing();
    },
    keyChanged(provider) {
      forget(provider);
      askMissing();
    },
    retentionOf: (provider) => known.get(provider),
    onAnswer(listener) {
      tell = listener;
    },
  };
}
