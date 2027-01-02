import type { TaskRow } from "@agentic/contracts";
import { ask, button, pressRow, status } from "../ui/index.js";
import { background } from "../lifecycle/background.js";
import { deleteKey, settingsView, type SettingsApiDeps } from "./api.js";
import { CUSTOM_ENDPOINT } from "./custom-server.js";
import { dataLine, dataOf } from "./data-line.js";
import { accountOf, dataConditionOf, dataNotice, termsNote, TROUBLE_NAMES, typedNotice } from "./data-notice.js";
import type { RetentionWatch } from "./data-retention.js";
import { block, field, h, keeper, refill, setting } from "./dom.js";
import { isKeylessServer, KEY_PROBLEMS, keyItem, LOCAL, macServers, NEW_SERVER, sentItem, serverNameOf, serverPageId, serviceAt, serviceItem, serviceMark, usesLocal } from "./model-service.js";
import { afterLeaving, disconnectWords, envText, isUsed, notDeleted, removeWords, serverProvider, stuckText, type Leave } from "./leave-service.js";
import { newServerForm } from "./new-server-form.js";
import { change, myModels } from "./my-models.js";
import type { OneKey } from "./one-key-row.js";
import type { PageId } from "./page-list.js";
import type { PageItem } from "./tabs.js";
import { mountProviderSetup, optionFor, type ProviderSetup, type SetupWay } from "./provider-setup.js";
import { parseRef } from "./refs.js";
import type { KeyTrouble } from "./remote-models.js";
import { ignoreSecondPress } from "./second-press.js";
import { createServerCard, takeOut } from "./server-card.js";
import { addressOf } from "./setup-servers.js";
import { answersAfter, answersInstead, beforeKey, isVoicePage, planUse, serviceIn, whatItGets } from "./service-offer.js";
import type { EngineSettings, KeyStatus, SettingsView } from "./types.js";
import type { Callbacks } from "./ui-types.js";
import { createVoiceServicePage } from "./voice-service-page.js";

export type ServicePart = "service" | "service-key" | "service-data";

const TERMINAL = "Keys are stored in the macOS Keychain, never in files. Run the command in Terminal to add one, then restart the engine.";
const ROW_MARK = 22;
const SWITCHES: readonly string[] = ["local", "custom", "sign-in", "remote"];

export interface ServicePageDeps {
  api: SettingsApiDeps;
  oneKey: Pick<OneKey, "draw" | "known" | "hasServices" | "reload" | "ask" | "endAsk" | "left" | "leaving" | "stop" | "release">;
  retention: RetentionWatch;
  macModels: HTMLElement;
  open(page: PageId, item?: PageItem): void;
  rename(page: PageId, item: PageItem): void;
  onKeys(keys: KeyStatus[]): void;
  onSaved(): void;
  draft(): EngineSettings | null;
  flush(): Promise<boolean>;
  forgetUndo(): void;
  tasks(): readonly TaskRow[];
}

export interface ServicePage {
  show(part: ServicePart, view: SettingsView, cb: Pick<Callbacks, "copy" | "edit" | "voice">): HTMLElement;
  open(part: ServicePart, item?: PageItem): void;
  leave(part: ServicePart): void;
  refresh(): void;
  saved(settings: EngineSettings): void;
  current(): string | undefined;
}

interface At {
  part: ServicePart;
  id: string;
}

interface Left {
  id: string;
  server?: string;
  isBusy: boolean;
  isGone: boolean;
  problem?: string;
}

interface Done {
  id: string;
  choice: string;
  isChange: boolean;
  isUnchecked: boolean;
  trouble: KeyTrouble["kind"] | undefined;
}

export function createServicePage({ api, oneKey, retention, macModels, open: openPage, rename, onKeys, onSaved, draft, flush, forgetUndo, tasks }: ServicePageDeps): ServicePage {
  const bodies: Readonly<Record<ServicePart, HTMLElement>> = { service: h("div", { className: "st-page" }), "service-key": h("div", { className: "st-page" }), "service-data": h("div", { className: "st-page" }) };
  const form = h("section", { className: "card sp-form" });
  const once = keeper();
  let onStep = (): void => undefined;
  let view: SettingsView | undefined;
  let cb: Pick<Callbacks, "copy" | "edit" | "voice"> | undefined;
  let at: At | undefined;
  let isWaiting = false;
  let isSettingUpMac = false;
  let done: Done | undefined;
  let left: Left | undefined;
  const secondPress = ignoreSecondPress(document.body);
  let visit = 0;
  const renamed = new Map<string, string>();

  const troubleOf = (provider: string): KeyTrouble["kind"] | undefined => retention.stateOf(provider).trouble?.kind;
  const isRunning = (): boolean => setup.busy() || setup.screen() === "working";
  const keyFor = (v: SettingsView, id: string): KeyStatus | undefined => v.status.keys.find((k) => k.provider === id);
  const hasKey = (v: SettingsView, id: string): boolean => (keyFor(v, id)?.state ?? "missing") !== "missing";
  const isKeyless = (v: SettingsView, id: string): boolean => id !== CUSTOM_ENDPOINT && isKeylessServer(v, id);
  const isVoice = (v: SettingsView, id: string): boolean => isVoicePage(oneKey.known(v), id);
  const hasForm = (v: SettingsView, { part, id }: At): boolean =>
    part === "service-data" || isVoice(v, id) || id === NEW_SERVER || isKeyless(v, id) ? false : id === LOCAL ? isSettingUpMac : id === CUSTOM_ENDPOINT || (v.keyEntry === true && (part === "service-key" || !hasKey(v, id)));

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
    (isVoice(view, at.id) || at.id === NEW_SERVER ? bodies[at.part] : form).querySelector("input")?.focus();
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
    if (!isChange && !done.isUnchecked && done.trouble === undefined) oneKey.ask(id);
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
    if (note.textContent !== text) {
      note.style.minHeight = `${note.getBoundingClientRect().height}px`;
      note.textContent = text;
    }
    return note;
  }

  const planBlock = (way: SetupWay, name: string): HTMLElement => once("plan", [way, name], () => {
    const press = way.inUse || way.disabled ? h("span", { className: "hint", text: way.inUse ? "In use" : "Soon" }) : button("Sign in", { kind: "connect", onClick: () => setup.open(way.choice), attrs: { name: "sign-in" } });
    return setting("services", block("Or use your plan", [h("div", { className: "field" }, [
      h("span", { className: "field-text" }, [h("span", { className: "field-label", text: `Sign in with ${name}` }), h("span", { className: "hint", text: "No key needed" })]), press,
    ])]));
  });

  function before(v: SettingsView, id: string): HTMLElement {
    const { lines } = beforeKey(oneKey.known(v), id, troubleOf);
    return once("before", [id, lines], () => h("div", { className: "sp-changes hint", attrs: { "data-note": "changes" } }, lines.map((text) => h("p", { text }))));
  }

  function dataRow(v: SettingsView, id: string): HTMLElement | null {
    const of = dataOf(oneKey.known(v), id, retention.stateOf(id), oneKey.hasServices());
    if (of === undefined) return null;
    return once("data", [id, of], () => setting("services", dataLine({ ...of, id, api, onSent: () => openPage("service-data", sentItem(v, id, serviceIn(oneKey.known(v), id))) })));
  }

  const said = (title: string, text: Node): HTMLElement =>
    h("div", { className: "field" }, [h("div", { className: "field-text" }, [h("span", { className: "field-label", text: title }), text])]);

  function sentParts(v: SettingsView, id: string): HTMLElement[] {
    const { facts, terms } = whatItGets(oneKey.known(v), id, troubleOf);
    const plan = planUse(v, id);
    const [condition, state] = [plan === "alone" ? undefined : dataConditionOf(v, id), retention.stateOf(id)];
    const ofKey = (label: string): string => (plan === "with key" && label === serviceAt(v, id).name ? " with your key" : "");
    return [once("sent", [id, facts, terms, condition, state, plan, hasKey(v, id)], () => {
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
        ...terms.map((t) => said(`Data terms of ${t.label}${ofKey(t.label)}`, note(t))),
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

  function stopRow(v: SettingsView, id: string, way: Leave | undefined): HTMLElement | null {
    if (way === undefined || !isUsed(way)) return null;
    const { name } = serviceAt(v, id);
    const facts = way.isAnswerless ? ["No other model is left to answer you, so this opens Thinks, where you choose one."] : [afterLeaving(oneKey.known(v), way), stuckText(name, way), way.taskModels.length === 0 ? "" : `${name} gets no new tasks. The ones it does now go on.`].filter((t) => t !== "");
    return field("Stop using", button("Stop using", { disabled: left?.isBusy === true, onClick: () => oneKey.stop(id), attrs: { name: "stop-using", "aria-label": `Stop using ${name}` } }), "The key stays in your Keychain", false, [{ title: "What changes", text: facts.join(" ") }]);
  }

  function disconnectRow(v: SettingsView, key: KeyStatus): HTMLElement | null {
    if (v.keyEntry !== true) return null;
    if (key.inEnv === true) return h("p", { className: "hint", attrs: { "data-note": "in-env" }, text: envText(key.name) });
    const isBusy = left?.isBusy === true;
    const { name } = serviceAt(v, key.provider);
    return field("Disconnect", button(isBusy && left?.id === key.provider && left.server === undefined ? "Disconnecting…" : "Disconnect", { kind: "danger", disabled: isBusy, onClick: () => askToDisconnect(key.provider), attrs: { name: "disconnect", "aria-label": `Disconnect ${name}` } }), "Deletes the key from this Mac");
  }

  const problemNote = (text: string): HTMLElement => h("p", { className: "error", attrs: { role: "alert", tabindex: "-1", "data-note": "not-disconnected" }, text });

  function keyBlock(v: SettingsView, id: string): HTMLElement | null {
    const key = keyFor(v, id);
    if (key === undefined) return null;
    const isRead = oneKey.hasServices();
    const way = isRead ? oneKey.leaving(v, id, false) : undefined;
    const problem = left?.id === id && left.server === undefined ? left.problem : undefined;
    return once("key", [id, key, v.keyEntry, retention.stateOf(id), accountOf(v, id), isRead, left, way === undefined ? "" : [isUsed(way), afterLeaving(oneKey.known(v), way), way]], () => setting("services", block("Key", [
      keyRow(v, key), accountLine(v, id),
      ...(isRead ? [stopRow(v, id, way), disconnectRow(v, key)] : []),
      problem === undefined ? null : problemNote(problem),
    ])));
  }

  function question(words: ReturnType<typeof disconnectWords>, onYes: () => void): void {
    if (document.querySelector("dialog[data-question]") !== null) return;
    ask({ ...words, onYes });
    secondPress.moved();
  }

  function askToDisconnect(id: string): void {
    background((async () => {
      await flush();
      const seen = view;
      if (seen === undefined || at?.id !== id || left?.isBusy === true) return;
      question(disconnectWords(oneKey.known(seen), id, oneKey.leaving(seen, id, true), tasks()), () => background(disconnect(seen, id), "settings/service-page"));
    })(), "settings/service-page");
  }

  function askToRemove(server: string): void {
    background((async () => {
      await flush();
      const [seen, id] = [view, at?.id];
      if (seen === undefined || id === undefined || serverNameOf(seen, id) !== server || left?.isBusy === true) return;
      if (!Object.hasOwn(seen.settings.endpoints, server)) {
        left = { id, server, isBusy: false, isGone: false, problem: "Nothing is removed: your last change is not saved yet. Try again when it is." };
        return draw();
      }
      question(removeWords(oneKey.known(seen), server, oneKey.leaving(seen, serverProvider(server), true), tasks()), () => background(removeServer(seen, id, server), "settings/service-page"));
    })(), "settings/service-page");
  }

  async function deleteIts(provider: string, address: string | undefined, name: string, way: Leave): Promise<string | undefined> {
    const item = view === undefined ? "" : (keyFor(view, provider)?.name ?? "");
    const r = await deleteKey(api, provider, address);
    const now = r.kind === "ok" ? r.view : await settingsView(api);
    if (now !== undefined) onKeys((view = now).status.keys);
    retention.keyChanged(provider);
    if (r.kind === "ok" || (r.kind === "unreachable" && now !== undefined && !hasKey(now, provider))) return undefined;
    return notDeleted(r, { name, item, isLetGo: !way.isAnswerless && way.stuck.length === 0 });
  }

  async function takeServerOut(server: string, address: string): Promise<string | undefined> {
    const r = await change(api, (next, latest) => {
      if (latest.settings.endpoints[server]?.baseUrl !== address) return "Its name or address changed meanwhile.";
      Object.assign(next, oneKey.leaving(latest, serverProvider(server), true).next);
      takeOut(next, server);
      return undefined;
    });
    const now = r.kind === "ok" ? r.view : await settingsView(api);
    if (now !== undefined) view = now;
    return r.kind === "ok" || (now !== undefined && !Object.hasOwn(now.settings.endpoints, server)) ? undefined : r.text;
  }

  async function letGo(mine: Left, provider: string, seen: SettingsView, nothing: string, act: (way: Leave) => Promise<string | undefined>): Promise<void> {
    done = undefined;
    left = mine;
    draw();
    try {
      const why = await oneKey.release(provider, seen, async (way) => {
        forgetUndo();
        const problem = await act(way);
        mine.isGone = problem === undefined;
        if (problem !== undefined) mine.problem = problem;
        await oneKey.reload();
        return mine.isGone;
      });
      if (why !== undefined) mine.problem = `${nothing} ${why}`;
    } finally {
      mine.isBusy = false;
      onSaved();
      draw();
      if (at?.id === mine.id) bodies.service.querySelector<HTMLElement>('[data-note="disconnected"], [data-note="not-disconnected"]')?.focus();
    }
  }

  const disconnect = (seen: SettingsView, id: string): Promise<void> =>
    letGo({ id, isBusy: true, isGone: false }, id, seen, "Nothing is deleted.", (way) => deleteIts(id, addressOf(id, seen), serviceAt(seen, id).name, way));

  async function dropUnsaved(server: string, seen: SettingsView): Promise<SettingsView> {
    const [typed, saved] = [draft()?.endpoints[server], seen.settings.endpoints[server]];
    if (typed === undefined || saved === undefined || JSON.stringify(typed) === JSON.stringify(saved)) return seen;
    cb?.edit((d) => { d.endpoints[server] = { ...saved }; });
    await flush();
    return view ?? seen;
  }

  async function removeServer(shown: SettingsView, id: string, server: string): Promise<void> {
    const seen = await dropUnsaved(server, shown);
    const provider = serverProvider(server);
    const address = seen.settings.endpoints[server]?.baseUrl ?? "";
    const keeps = seen.keyEntry === true && keyFor(seen, provider) !== undefined;
    const mine: Left = { id, server, isBusy: true, isGone: false };
    await letGo(mine, provider, seen, "Nothing is removed.", async (way) => {
      const kept = keeps ? await deleteIts(provider, address, server, way) : undefined;
      if (kept !== undefined) return `${kept} The server is still in your settings.`;
      const why = await takeServerOut(server, address);
      return why === undefined ? undefined : `${keeps && hasKey(seen, provider) ? "The key is deleted, but the" : "The"} server is still in your settings. Press Remove again. ${why}`;
    });
    if (!mine.isGone) return;
    if (left === mine) left = undefined;
    if (at?.id === id) openPage("models");
  }

  function leftNote(v: SettingsView, id: string): HTMLElement | null {
    if (left?.id !== id || left.server !== undefined || hasKey(v, id)) return null;
    const { isGone, problem } = left;
    if (problem !== undefined) return once("left", [id, problem], () => problemNote(problem));
    return !isGone ? null : once("left", id, () =>
      h("p", { className: "vm-ok", attrs: { role: "status", tabindex: "-1", "data-note": "disconnected" }, text: `✓ Disconnected. Your ${serviceAt(v, id).name} key is gone from the Keychain on this Mac.` }));
  }

  const planOnly = (v: SettingsView, id: string): HTMLElement | null => (planUse(v, id) !== "alone" ? null : once("plan-only", id, () =>
    h("p", { className: "hint", attrs: { "data-note": "plan-only" }, text: "You use your plan, there is no key here." })));

  function connectedParts(v: SettingsView, id: string): (HTMLElement | null)[] {
    const key = keyFor(v, id);
    const needsCommand = key !== undefined && key.state !== "present" && v.keyEntry !== true;
    return [oneKey.draw(v, id, cb?.voice?.browse), keyBlock(v, id), needsCommand ? command(v, key) : null, plan(v, id)];
  }

  const serverCard = createServerCard({
    edit: (mutate, rerender) => cb?.edit(mutate, rerender),
    providers: () => view?.catalog.providers ?? [],
    onRename(from, to) {
      renamed.set(from, to);
      renamed.set(to, from);
    },
    onRemove: askToRemove,
    isRemoving: (name) => left?.isBusy === true && left.server === name,
  });

  const settingsWith = (v: SettingsView, name: string): EngineSettings | undefined => [draft(), v.settings].find((s) => s !== null && Object.hasOwn(s.endpoints, name)) ?? undefined;

  function followRename(v: SettingsView, now: At): void {
    const name = serverNameOf(v, now.id);
    const other = name === undefined ? undefined : renamed.get(name);
    const names = draft()?.endpoints ?? {};
    if (name === undefined || other === undefined || Object.hasOwn(names, name) || !Object.hasOwn(names, other)) return;
    now.id = serverPageId(v, other);
    if (!isRunning()) setup.reset();
    rename("service", serviceItem(v, now.id));
  }

  const pickRow = (): HTMLElement => once("pick", "", () => setting("services", block("Its model", [
    field("Model", button("Open Advanced", { onClick: () => openPage("advanced"), attrs: { name: "pick-model" } }), "Picked there for each job"),
  ])));

  const needsPick = (v: SettingsView, id: string, name: string): boolean =>
    id !== CUSTOM_ENDPOINT && !macServers(v).some((s) => s.id === id) && (isKeyless(v, id) || (hasKey(v, id) && !myModels(v).some((m) => parseRef(m.ref)?.endpoint === name)));

  function removeNote(id: string, name: string): HTMLElement | null {
    const problem = left?.id === id && left.server === name ? left.problem : undefined;
    return problem === undefined ? null : once("not-removed", problem, () => problemNote(problem));
  }

  function serverParts(v: SettingsView, id: string): (HTMLElement | null)[] {
    const name = serverNameOf(v, id);
    if (name === undefined) return [];
    const settings = settingsWith(v, name);
    if (settings !== undefined) return [serverCard(name, settings), removeNote(id, name), needsPick(v, id, name) ? pickRow() : null];
    return id === CUSTOM_ENDPOINT ? [] : [once("gone", id, () => h("p", { className: "hint", attrs: { role: "status" }, text: `${name} is no longer in your settings.` }))];
  }

  function serversOnMac(v: SettingsView): HTMLElement | null {
    const all = macServers(v);
    return all.length === 0 ? null : once("mac-servers", all, () => setting("mac-models", block("Where Engine finds them", all.map(({ id, name, address }) => pressRow({
      title: name, sub: address, look: "door", lead: serviceMark({ name, local: true }, ROW_MARK), onClick: () => openPage("service", serviceItem(v, id)), attrs: { name: `open ${id}`, "data-item": id },
    })))));
  }

  const newServer = (): HTMLElement => once("new-server", visit, () => newServerForm({
    api,
    onAdded(name, next) {
      view = next;
      onSaved();
      if (at?.id === NEW_SERVER) openPage("service", serviceItem(next, serverPageId(next, name)));
    },
  }));

  function partsOfPage(v: SettingsView, now: At): (HTMLElement | null)[] {
    if (now.part !== "service") return servicePartsOf(v, now);
    if (now.id === NEW_SERVER) return [newServer()];
    if (isKeyless(v, now.id)) return serverParts(v, now.id);
    return [...servicePartsOf(v, now), ...serverParts(v, now.id), now.id === LOCAL ? serversOnMac(v) : null];
  }

  function servicePartsOf(v: SettingsView, now: At): (HTMLElement | null)[] {
    const { id, part } = now;
    const screen = setup.screen();
    const isEditing = hasForm(v, now) || (screen !== "choose" && screen !== "done");
    if (part === "service-data") return sentParts(v, id);
    if (isVoice(v, id)) return voicePage.parts(v, part, id, dataRow(v, id), cb?.voice?.browse);
    if (id === LOCAL && !isSettingUpMac) return [macModels];
    if (part === "service-key") return formParts(v, now);
    if (isEditing) return [leftNote(v, id), planOnly(v, id), dataRow(v, id), ...formParts(v, now)];
    return [doneNote(v, id), leftNote(v, id), dataRow(v, id), ...(hasKey(v, id) ? connectedParts(v, id) : formParts(v, now))];
  }

  const isUntouched = (): boolean => setup.screen() === "key" && form.querySelector('[data-note="key"]') === null && form.querySelector("input")?.value === "";

  function draw(): void {
    if (view === undefined || at === undefined) return;
    if (at.part === "service") followRename(view, at);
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

  const voicePage = createVoiceServicePage({
    api, oneKey, flush, open: openPage, draw,
    edit: (change) => cb?.edit((draft) => change(draft.voice)),
    isHere: (part, id) => at?.part === part && at.id === id,
  });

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
      if (left?.isBusy !== true && left?.problem === undefined) left = undefined;
      oneKey.endAsk();
      at = { part, id: item.id };
      visit += 1;
      voicePage.open(item.id);
      start();
    },
    leave(part) {
      if (at?.part !== part) return;
      voicePage.leave(part);
      oneKey.endAsk();
      if (part === "service") oneKey.left();
      at = undefined;
      if (!isRunning()) setup.reset();
      bodies[part].replaceChildren();
    },
    refresh: draw,
    saved(settings) {
      if (view === undefined) return;
      view = { ...view, settings };
      draw();
    },
    current: () => at?.id,
  };
}
