import { DataCondition, ServiceAccount, type ServiceTerms } from "@agentic/contracts";
import { openLink } from "../connectors/connectors-api.js";
import { background } from "../lifecycle/background.js";
import { badge, button } from "../ui/index.js";
import type { SettingsApiDeps } from "./api.js";
import { h } from "./dom.js";
import { NOTHING_KNOWN, type KeyTrouble, type ServiceState } from "./remote-models.js";
import type { ProviderEntry, SettingsView } from "./types.js";

const providerOf = (view: SettingsView | null, keyProvider: string): ProviderEntry | undefined => view?.catalog.providers.find((p) => p.keyProvider === keyProvider);

export function dataConditionOf(view: SettingsView | null, keyProvider: string): DataCondition | undefined {
  return DataCondition.safeParse(providerOf(view, keyProvider)?.dataCondition).data;
}

export function accountOf(view: SettingsView | null, keyProvider: string): ServiceAccount | undefined {
  return ServiceAccount.safeParse(providerOf(view, keyProvider)?.account).data;
}

export interface NoticeSource {
  condition: DataCondition | undefined;
  account: ServiceAccount | undefined;
}

interface Said {
  text: string;
  link?: { text: string; at: string };
}

export function refusedText(company: string, { otherKey }: Pick<KeyTrouble, "otherKey">, where: "here" | "with Change key"): string {
  return otherKey === undefined
    ? `${company} didn't accept this key. Create a new one, copy it whole and paste it ${where}.`
    : `This is a ${otherKey}, and Engine needs an API key. Create one under API keys and paste it ${where}.`;
}

function troubleLine(a: ServiceAccount, trouble: KeyTrouble): Said {
  if (trouble.kind === "key_refused") return { text: refusedText(a.company, trouble, "with Change key"), link: { text: `Open ${a.place}`, at: a.keysAt } };
  return {
    text: `The key works, but your ${a.company} account has no credit or reached its spending limit.`,
    link: a.creditAt === undefined ? { text: `Open ${a.place}`, at: a.keysAt } : { text: `Add credit in ${a.place}`, at: a.creditAt },
  };
}

function dataLine(c: DataCondition, { retention }: ServiceState, typing: boolean): Said {
  const rule = `${c.company} asks you not to send personal data unless ${c.setting} is on.`;
  const about = { text: "About this setting", at: c.changeAt };
  if (typing) return { text: `${rule} Engine checks this once the key is saved.`, link: about };
  switch (retention) {
    case "kept":
      return { text: `${c.company} keeps your requests for ${c.keptDays} days. ${c.setting} is off, so leave personal data out.`, link: { text: `Turn it on in ${c.changeIn}`, at: c.changeAt } };
    case "not_kept":
      return { text: `${c.setting} is on: ${c.company} doesn't save what you send.` };
    case undefined:
      return { text: rule, link: about };
  }
}

export const dataSentence = (c: DataCondition, state: ServiceState): string => dataLine(c, state, false).text;

function lineOf({ condition, account }: NoticeSource, state: ServiceState, typing: boolean): Said | undefined {
  if (!typing && account !== undefined && state.trouble !== undefined) return troubleLine(account, state.trouble);
  return condition && dataLine(condition, state, typing);
}

export const TROUBLE_NAMES: Readonly<Record<KeyTrouble["kind"], string>> = { key_refused: "Key refused", no_credit: "No credit" };

export function badgeOf({ condition, account }: NoticeSource, { retention, trouble }: ServiceState): string {
  if (account !== undefined && trouble !== undefined) return TROUBLE_NAMES[trouble.kind];
  if (condition === undefined || retention === undefined) return "";
  return retention === "kept" ? `Kept ${condition.keptDays} days` : "Not kept";
}

export interface DataNotice {
  badge: HTMLElement;
  line: HTMLElement;
  show(state: ServiceState, typing: boolean): void;
}

export function dataNotice(about: NoticeSource, api: SettingsApiDeps): DataNotice {
  let at = "";
  const mark = badge("", { className: "sv-kept" });
  const words = h("span");
  const link = button("", { kind: "link", inText: true, attrs: { name: `data-setting ${(about.condition ?? about.account)?.company ?? ""}` }, onClick: () => background(openLink(api, at), "settings/data-notice") });
  const line = h("p", { className: "hint", attrs: { "data-note": "data" } }, [words]);
  return {
    badge: mark,
    line,
    show(state, typing) {
      const said = lineOf(about, state, typing);
      mark.textContent = badgeOf(about, state);
      mark.hidden = mark.textContent === "";
      line.hidden = said === undefined;
      words.textContent = said === undefined ? "" : said.link === undefined ? said.text : `${said.text} `;
      link.textContent = said?.link?.text ?? "";
      at = said?.link?.at ?? "";
      if (said?.link === undefined) link.remove();
      else if (link.parentNode === null) line.append(link);
    },
  };
}

export function termsNote({ text, at, label }: ServiceTerms & { label: string }, api: SettingsApiDeps): HTMLElement {
  const link = button(`${label} data terms`, { kind: "link", inText: true, onClick: () => background(openLink(api, at), "settings/data-notice"), attrs: { name: `terms ${label}` } });
  return h("p", { attrs: { "data-note": "terms" } }, [h("span", { text: `${text} ` }), link]);
}

function lineFor(view: SettingsView | null, keyProvider: string, api: SettingsApiDeps, state: ServiceState, typing: boolean): HTMLElement | null {
  const about = { condition: dataConditionOf(view, keyProvider), account: accountOf(view, keyProvider) };
  const notice = dataNotice(about, api);
  notice.show(state, typing);
  return notice.line.hidden ? null : notice.line;
}

export function typedNotice(view: SettingsView | null, keyProvider: string, api: SettingsApiDeps): HTMLElement | null {
  return lineFor(view, keyProvider, api, NOTHING_KNOWN, true);
}

export function savedNotice(view: SettingsView | null, keyProvider: string, state: ServiceState, api: SettingsApiDeps): HTMLElement | null {
  return lineFor(view, keyProvider, api, state, false);
}
