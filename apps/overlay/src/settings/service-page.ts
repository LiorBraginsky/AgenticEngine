import { button, status } from "../ui/index.js";
import type { SettingsApiDeps } from "./api.js";
import { CUSTOM_ENDPOINT } from "./custom-server.js";
import { dataLine } from "./data-line.js";
import { accountOf, dataConditionOf, dataNotice, termsNote, TROUBLE_NAMES, typedNotice } from "./data-notice.js";
import type { RetentionWatch } from "./data-retention.js";
import { block, h, refill, setting } from "./dom.js";
import { KEY_PROBLEMS, keyItem, LOCAL, sentItem, serviceAt, serviceItem, usesLocal } from "./model-service.js";
import type { OneKey } from "./one-key-row.js";
import type { PageId } from "./page-list.js";
import type { PageItem } from "./tabs.js";
import { mountProviderSetup, optionFor, type ProviderSetup, type SetupWay } from "./provider-setup.js";
import type { KeyTrouble } from "./remote-models.js";
import { answersAfter, answersInstead, beforeKey, termsOf, whatItGets } from "./service-offer.js";
import type { KeyStatus, SettingsView } from "./types.js";
import type { Callbacks } from "./ui-types.js";

export type ServicePart = "service" | "service-key" | "service-data";

const TERMINAL = "Keys are stored in the macOS Keychain, never in files. Run the command in Terminal to add one, then restart the engine.";
const SWITCHES: readonly string[] = ["local", "custom", "sign-in", "remote"];

export interface ServicePageDeps {
  api: SettingsApiDeps;
  oneKey: Pick<OneKey, "draw" | "known" | "hasServices" | "choiceFor">;
  retention: RetentionWatch;
  macModels: HTMLElement;
  open(page: PageId, item?: PageItem): void;
  onKeys(keys: KeyStatus[]): void;
  onSaved(): void;
}

export interface ServicePage {
  show(part: ServicePart, view: SettingsView, cb: Pick<Callbacks, "copy" | "voice">): HTMLElement;
  open(part: ServicePart, item?: PageItem): void;
  leave(part: ServicePart): void;
  refresh(): void;
  current(): string | undefined;
}

interface At {
  part: ServicePart;
  id: string;
}

interface Done {
  id: string;
  choice: string;
  isChange: boolean;
  isUnchecked: boolean;
  trouble: KeyTrouble["kind"] | undefined;
}

export function createServicePage({ api, oneKey, retention, macModels, open: openPage, onKeys, onSaved }: ServicePageDeps): ServicePage {
  const bodies: Readonly<Record<ServicePart, HTMLElement>> = { service: h("div", { className: "st-page" }), "service-key": h("div", { className: "st-page" }), "service-data": h("div", { className: "st-page" }) };
  const form = h("section", { className: "card sp-form" });
  const made = new Map<string, { key: string; el: HTMLElement }>();
  let onStep = (): void => undefined;
  let view: SettingsView | undefined;
  let cb: Pick<Callbacks, "copy" | "voice"> | undefined;
  let at: At | undefined;
  let isWaiting = false;
  let isSettingUpMac = false;
  let done: Done | undefined;

  function once(name: string, state: unknown, make: () => HTMLElement): HTMLElement {
    const key = JSON.stringify(state);
    const had = made.get(name);
    if (had?.key === key) return had.el;
    const el = make();
    made.set(name, { key, el });
    return el;
  }

  const troubleOf = (provider: string): KeyTrouble["kind"] | undefined => retention.stateOf(provider).trouble?.kind;
  const isRunning = (): boolean => setup.busy() || setup.screen() === "working";
  const keyFor = (v: SettingsView, id: string): KeyStatus | undefined => v.status.keys.find((k) => k.provider === id);
  const hasKey = (v: SettingsView, id: string): boolean => (keyFor(v, id)?.state ?? "missing") !== "missing";
  const hasForm = (v: SettingsView, { part, id }: At): boolean =>
    part === "service-data" ? false : id === LOCAL ? isSettingUpMac : id === CUSTOM_ENDPOINT || (v.keyEntry === true && (part === "service-key" || !hasKey(v, id)));

  function start(): void {
    if (view === undefined || at === undefined) return;
    if (isRunning()) {
      isWaiting = true;
      return draw();
    }
    isWaiting = false;
    setup.reset();
    isSettingUpMac = at.id === LOCAL && !usesLocal(view);
    draw();
    form.querySelector("input")?.focus();
  }

  function onScreen(): void {
    if (isWaiting && !isRunning()) start();
    else draw();
  }

  function onDone(choice: string): void {
    onSaved();
    if (view === undefined || at === undefined) return;
    const { id, part } = at;
    const isHere = id === choice || optionFor(view, id)?.ways?.some((w) => w.choice === choice) === true;
    if (!isHere || !hasKey(view, id)) return;
    const isChange = part === "service-key";
    done = { id, choice, isChange, isUnchecked: setup.unchecked() === choice, trouble: setup.troubleOf(choice) };
    if (isChange) openPage("service", serviceItem(view, id));
    else draw();
    bodies.service.querySelector<HTMLElement>('[data-note="connected"]')?.focus();
  }

  function doneText(v: SettingsView, now: Done): string {
    const { id, choice, isChange, isUnchecked } = now;
    const saved = isUnchecked ? `The key is saved, but Engine could not check it with ${serviceAt(v, id).name} just now.` : isChange ? "✓ New key saved." : "✓ Connected.";
    if (isChange) return saved;
    if (troubleOf(choice) !== undefined) now.trouble = undefined;
    const known = (provider: string): KeyTrouble["kind"] | undefined => troubleOf(provider) ?? (provider === choice ? now.trouble : undefined);
    return `${saved} ${answersAfter(v, choice, { isUnchecked, troubleOf: known })}`.trim();
  }

  function doneNote(v: SettingsView, id: string): HTMLElement | null {
    if (done?.id !== id) return null;
    const { choice, isChange, isUnchecked } = done;
    const note = once("done", [id, choice, isChange, isUnchecked], () => h("p", { className: isUnchecked ? "warn" : "vm-ok", attrs: { role: "status", tabindex: "-1", "data-note": "connected" } }));
    const text = doneText(v, done);
    if (note.textContent !== text) note.textContent = text;
    return note;
  }

  const planBlock = (way: SetupWay, name: string): HTMLElement => once("plan", [way, name], () => {
    const press = way.inUse || way.disabled ? h("span", { className: "hint", text: way.inUse ? "In use" : "Soon" }) : button("Sign in", { onClick: () => setup.open(way.choice), attrs: { name: "sign-in" } });
    return setting("services", block("Or use your plan", [h("div", { className: "field" }, [
      h("span", { className: "field-text" }, [h("span", { className: "field-label", text: `Sign in with ${name}` }), h("span", { className: "hint", text: "No key needed" })]), press,
    ])]));
  });

  function before(v: SettingsView, id: string): HTMLElement {
    const { lines } = beforeKey(oneKey.known(v), id, troubleOf);
    return once("before", [id, lines], () => h("div", { className: "sp-changes hint", attrs: { "data-note": "changes" } }, lines.map((text) => h("p", { text }))));
  }

  const isKnown = (v: SettingsView, id: string): boolean => v.catalog.providers.some((p) => p.keyProvider === id);

  function dataRow(v: SettingsView, id: string): HTMLElement | null {
    const of = { id, label: serviceAt(v, id).name, terms: termsOf(oneKey.known(v), id), condition: dataConditionOf(v, id), state: retention.stateOf(id) };
    if (!isKnown(v, id) || (!oneKey.hasServices() && of.condition === undefined)) return null;
    return once("data", of, () => setting("services", dataLine({ ...of, api, onSent: () => openPage("service-data", sentItem(v, id)) })));
  }

  const said = (title: string, text: Node): HTMLElement =>
    h("div", { className: "field" }, [h("div", { className: "field-text" }, [h("span", { className: "field-label", text: title }), text])]);

  function sentParts(v: SettingsView, id: string): HTMLElement[] {
    const { facts, terms } = whatItGets(oneKey.known(v), id, { choice: oneKey.choiceFor(id), troubleOf });
    const [condition, state] = [dataConditionOf(v, id), retention.stateOf(id)];
    return [once("sent", [id, facts, terms, condition, state, hasKey(v, id)], () => {
      const rule = dataNotice({ condition, account: undefined }, api);
      rule.show(state, !hasKey(v, id));
      const note = (of: (typeof terms)[number]): HTMLElement => {
        const el = termsNote(of, api);
        el.classList.add("hint");
        return el;
      };
      return setting("services", h("div", { attrs: { "data-sent": id } }, [
        ...facts.map((f) => said(f.title, h("span", { className: "hint", text: f.text }))),
        condition === undefined ? null : said("Your setting", rule.line),
        ...terms.map((t) => said(`Data terms of ${t.label}`, note(t))),
      ]));
    })];
  }

  function plan(v: SettingsView, id: string): HTMLElement | null {
    const way = optionFor(v, id)?.ways?.find((w) => w.choice !== id);
    return way === undefined ? null : planBlock(way, serviceAt(v, id).name);
  }

  const command = (v: SettingsView, key: KeyStatus): HTMLElement => once("command", key, () => {
    const copy = button("Copy", { onClick: () => cb?.copy(key.setCommand), attrs: { name: "copy-command", "aria-label": `Copy the command for ${serviceAt(v, key.provider).name}` } });
    return setting("services", h("section", { className: "card sp-form" }, [h("p", { className: "hint", text: TERMINAL }), h("div", { className: "key-fix" }, [h("code", { text: key.setCommand }), copy]), key.state === "missing" ? typedNotice(v, key.provider, api) : null]));
  });

  function formParts(v: SettingsView, now: At): (HTMLElement | null)[] {
    const { id, part } = now;
    const screen = setup.screen();
    const key = keyFor(v, id);
    const isFirst = part === "service" && (screen === "key" || screen === "choose");
    const says = answersInstead(v);
    return [
      id === LOCAL ? macModels : null,
      SWITCHES.includes(screen) ? once("switches", says, () => h("p", { className: "hint", attrs: { "data-note": "changes" }, text: says })) : null,
      hasForm(v, now) || screen !== "choose" ? setting(id === LOCAL ? "mac-models" : "services", form) : key === undefined ? null : command(v, key),
      isFirst && (hasForm(v, now) || screen === "key") ? before(v, id) : null,
      isFirst ? plan(v, id) : null,
      isFirst && !hasKey(v, id) ? oneKey.draw(v, id, cb?.voice?.browse) : null,
    ];
  }

  function keyRow(v: SettingsView, key: KeyStatus): HTMLElement {
    const trouble = key.state === "present" ? retention.stateOf(key.provider).trouble : undefined;
    const problem = KEY_PROBLEMS[key.state] ?? (trouble === undefined ? undefined : TROUBLE_NAMES[trouble.kind]);
    const said = problem === undefined ? h("span", { className: "hint", text: "In the macOS Keychain" }) : status(problem, "warn");
    const press = v.keyEntry !== true ? null : button("Change key", { onClick: () => openPage("service-key", keyItem(v, key.provider)), attrs: { name: "change-key", "data-action": "change-key", "data-item": key.provider } });
    return h("div", { className: "field", attrs: { "data-key": key.name } }, [h("span", { className: "field-text" }, [h("span", { className: "field-label", text: "API key" }), said]), press]);
  }

  function accountLine(v: SettingsView, id: string): HTMLElement | null {
    const notice = dataNotice({ condition: undefined, account: accountOf(v, id) }, api);
    notice.show(retention.stateOf(id), false);
    return notice.line.hidden ? null : notice.line;
  }

  function keyBlock(v: SettingsView, id: string): HTMLElement | null {
    const key = keyFor(v, id);
    if (key === undefined) return null;
    return once("key", [id, key, v.keyEntry, retention.stateOf(id), accountOf(v, id)], () => setting("services", block("Key", [keyRow(v, key), accountLine(v, id)])));
  }

  function connectedParts(v: SettingsView, id: string): (HTMLElement | null)[] {
    const key = keyFor(v, id);
    const needsCommand = key !== undefined && key.state !== "present" && v.keyEntry !== true;
    return [oneKey.draw(v, id, cb?.voice?.browse), keyBlock(v, id), needsCommand ? command(v, key) : null, plan(v, id)];
  }

  function partsOfPage(v: SettingsView, now: At): (HTMLElement | null)[] {
    const { id, part } = now;
    const screen = setup.screen();
    const isEditing = hasForm(v, now) || (screen !== "choose" && screen !== "done");
    if (part === "service-data") return sentParts(v, id);
    if (id === LOCAL && !isSettingUpMac) return [macModels];
    if (part === "service-key") return formParts(v, now);
    if (isEditing) return [dataRow(v, id), ...formParts(v, now)];
    return [doneNote(v, id), dataRow(v, id), ...(hasKey(v, id) ? connectedParts(v, id) : formParts(v, now))];
  }

  const isUntouched = (): boolean => setup.screen() === "key" && form.querySelector('[data-note="key"]') === null && form.querySelector("input")?.value === "";

  function draw(): void {
    if (view === undefined || at === undefined) return;
    if (at.part === "service" && isUntouched() && hasKey(view, at.id)) return setup.reset();
    if (setup.screen() === "choose" && hasForm(view, at)) {
      setup.see(view);
      setup.open(at.id);
    }
    refill(bodies[at.part], partsOfPage(view, at).filter((n) => n !== null));
  }

  const setup: ProviderSetup = mountProviderSetup(form, {
    api,
    onScreen: () => onStep(),
    onView: (next) => { view = next; onKeys(next.status.keys); },
    onKeyChanged: (provider) => { retention.keyChanged(provider); onSaved(); },
    onDone: ({ choice }) => onDone(choice),
    offersDownloads: () => false,
  });
  onStep = onScreen;

  return {
    show(part, next, callbacks) {
      const isFirst = view === undefined;
      view = next;
      cb = callbacks;
      if (!isRunning()) setup.see(next);
      if (isFirst) start();
      else if (at?.part === part) draw();
      return bodies[part];
    },
    open(part, item) {
      if (item === undefined || (at?.part === part && at.id === item.id)) return;
      if (done?.id !== item.id) done = undefined;
      at = { part, id: item.id };
      start();
    },
    leave(part) {
      if (at?.part !== part) return;
      at = undefined;
      if (!isRunning()) setup.reset();
      bodies[part].replaceChildren();
    },
    refresh: draw,
    current: () => at?.id,
  };
}
