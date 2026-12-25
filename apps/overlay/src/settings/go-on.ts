import { type MonthMark, withMark } from "@agentic/contracts";
import { type SettingsApiDeps, updateSettings } from "./api.js";

export async function goOnThisMonth(api: SettingsApiDeps, { month, usd }: MonthMark): Promise<boolean> {
  const { kind } = await updateSettings(api, ({ settings }) =>
    (settings.limits === undefined ? null : { ...settings, limits: { ...settings.limits, goOn: withMark(settings.limits.goOn, { month, usd }) } }));
  return kind === "ok" || kind === "unchanged";
}
