import { type LimitKey, withMark } from "@agentic/contracts";
import { type SettingsApiDeps, updateSettings } from "./api.js";

export async function goOnThisMonth(api: SettingsApiDeps, { limit, month, usd }: { limit: LimitKey; month: string; usd: number }): Promise<boolean> {
  const { kind } = await updateSettings(api, ({ settings }) =>
    (settings.limits === undefined ? null : { ...settings, limits: { ...settings.limits, goOn: withMark(settings.limits.goOn, month, limit, usd) } }));
  return kind === "ok" || kind === "unchanged";
}
