import { DataCondition, type DataRetention } from "@agentic/contracts";
import { openLink } from "../connectors/connectors-api.js";
import { background } from "../lifecycle/background.js";
import { badge, button } from "../ui/index.js";
import type { SettingsApiDeps } from "./api.js";
import { h } from "./dom.js";
import type { SettingsView } from "./types.js";

export function dataConditionOf(view: SettingsView, keyProvider: string): DataCondition | undefined {
  return DataCondition.safeParse(view.catalog.providers.find((p) => p.keyProvider === keyProvider)?.dataCondition).data;
}

const ABOUT = "About this setting";

function lineOf(c: DataCondition, retention: DataRetention | undefined, typing: boolean): { text: string; link?: string } {
  const rule = `${c.company} asks you not to send personal data unless ${c.setting} is on.`;
  if (typing) return { text: `${rule} Engine checks this once the key is saved.`, link: ABOUT };
  switch (retention) {
    case "kept":
      return { text: `${c.company} keeps your requests for ${c.keptDays} days. ${c.setting} is off, so leave personal data out.`, link: `Turn it on in ${c.changeIn}` };
    case "not_kept":
      return { text: `${c.setting} is on: ${c.company} doesn't save what you send.` };
    case undefined:
      return { text: rule, link: ABOUT };
  }
}

export interface DataNotice {
  badge: HTMLElement;
  line: HTMLElement;
  show(retention: DataRetention | undefined, typing: boolean): void;
}

export function dataNotice(condition: DataCondition, api: SettingsApiDeps): DataNotice {
  const mark = badge("", { className: "sv-kept" });
  const words = h("span");
  const link = button("", { kind: "link", inText: true, attrs: { name: `data-setting ${condition.company}` }, onClick: () => background(openLink(api, condition.changeAt), "settings/data-notice") });
  const line = h("p", { className: "hint", attrs: { "data-note": "data" } }, [words]);
  return {
    badge: mark,
    line,
    show(retention, typing) {
      const said = lineOf(condition, retention, typing);
      mark.hidden = retention === undefined;
      mark.textContent = retention === undefined ? "" : retention === "kept" ? `Kept ${condition.keptDays} days` : "Not kept";
      words.textContent = said.link === undefined ? said.text : `${said.text} `;
      link.textContent = said.link ?? "";
      if (said.link === undefined) link.remove();
      else if (link.parentNode === null) line.append(link);
    },
  };
}

function lineFor(view: SettingsView | null, keyProvider: string, api: SettingsApiDeps, retention: DataRetention | undefined, typing: boolean): HTMLElement | null {
  const condition = view === null ? undefined : dataConditionOf(view, keyProvider);
  if (condition === undefined) return null;
  const notice = dataNotice(condition, api);
  notice.show(retention, typing);
  return notice.line;
}

export function typedNotice(view: SettingsView | null, keyProvider: string, api: SettingsApiDeps): HTMLElement | null {
  return lineFor(view, keyProvider, api, undefined, true);
}

export function savedNotice(view: SettingsView | null, keyProvider: string, retention: DataRetention | undefined, api: SettingsApiDeps): HTMLElement | null {
  return lineFor(view, keyProvider, api, retention, false);
}
