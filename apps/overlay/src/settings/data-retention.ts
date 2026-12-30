import { background } from "../lifecycle/background.js";
import type { SettingsApiDeps } from "./api.js";
import { accountOf, dataConditionOf } from "./data-notice.js";
import { fetchServiceState, type ServiceState } from "./remote-models.js";
import type { SettingsView } from "./types.js";

export interface RetentionWatch {
  readonly api: SettingsApiDeps;
  opened(): void;
  seen(view: SettingsView): void;
  keyChanged(provider: string): void;
  stateOf(provider: string): ServiceState;
  onAnswer(listener: () => void): void;
}

const NOTHING: ServiceState = { retention: undefined, trouble: undefined };
const same = (a: ServiceState, b: ServiceState): boolean => a.retention === b.retention && a.trouble?.kind === b.trouble?.kind && a.trouble?.otherKey === b.trouble?.otherKey;

export function watchRetention(api: SettingsApiDeps): RetentionWatch {
  const known = new Map<string, ServiceState>();
  const asked = new Map<string, { answered: boolean }>();
  let open = false;
  let view: SettingsView | undefined;
  let tell = (): void => undefined;

  const stateOf = (provider: string): ServiceState => known.get(provider) ?? NOTHING;

  function learn(provider: string, now: ServiceState): void {
    if (same(stateOf(provider), now)) return;
    known.set(provider, now);
    tell();
  }

  async function ask(provider: string, vendor: string): Promise<void> {
    const mine = { answered: false };
    asked.set(provider, mine);
    const now = await fetchServiceState(api, vendor);
    if (asked.get(provider) !== mine) return;
    mine.answered = true;
    learn(provider, now);
  }

  function forget(provider: string): void {
    asked.delete(provider);
    learn(provider, NOTHING);
  }

  function askMissing(): void {
    if (!open || view === undefined) return;
    for (const { keyProvider, vendor } of view.catalog.providers) {
      if (keyProvider === undefined || (accountOf(view, keyProvider) === undefined && dataConditionOf(view, keyProvider) === undefined)) continue;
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
    stateOf,
    onAnswer(listener) {
      tell = listener;
    },
  };
}
