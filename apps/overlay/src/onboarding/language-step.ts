import { VOICE_LIBRARIES } from "@agentic/contracts";
import type { VoiceModelsResult } from "../settings/api.js";
import { VOICE_LANGUAGES, type ModelState, type VoiceLanguage, type VoiceModel, type VoiceModelsView } from "../settings/types.js";
import { isBusy } from "../settings/voice/load.js";
import { button, icon } from "../ui/ds.js";
import { byEnglishName, DEFAULT_LANGUAGE, formatSize, LANGUAGE_PACKS, RECOMMENDED_STT, type VoiceChoice } from "./language.js";
import { createExtrasRow, type ExtrasRow } from "./extras-row.js";
import { renderCatalogue } from "./language-catalogue.js";
import { betterListening, offered, rankFor, suggestions, unheard, type RowKey } from "./model-rank.js";
import { background } from "../lifecycle/background.js";

export interface VoiceModelsApi {
  load(): Promise<VoiceModelsResult>;
  download(model: string): Promise<VoiceModelsResult>;
  stop?(model: string): Promise<VoiceModelsResult>;
  pollMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface LanguageStepDeps {
  api?: VoiceModelsApi;
  redraw(focus?: string): void;
  talk?(): boolean;
  onBlocked?(blocked: boolean): void;
}

export interface LanguageStep {
  render(body: HTMLElement): void;
  pause(): void;
  choice(): VoiceChoice;
  setStored(stored: StoredVoices): void;
  touched(): boolean;
  blocked(): boolean;
}

export interface StoredVoices {
  stt: string;
  voices: Partial<Record<VoiceLanguage, string>>;
}

const MB = 1_000_000;
const MAX_FAILED_POLLS = 30;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function listNames(languages: readonly VoiceLanguage[]): string {
  const names = languages.map((l) => LANGUAGE_PACKS[l].name);
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1] ?? ""}`;
}

export function createLanguageStep(deps: LanguageStepDeps): LanguageStep {
  const api = deps.api;
  const setTimer = api?.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = api?.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let languages: VoiceLanguage[] = [DEFAULT_LANGUAGE];
  let sttPick: string | undefined;
  let voicePicks: Partial<Record<VoiceLanguage, string>> = {};
  let stored: StoredVoices | undefined;
  const talk = (): boolean => deps.talk?.() === true;
  let choosing: boolean | undefined;
  const rowsOpen = (): boolean => choosing ?? talk();
  let changing: RowKey | undefined;
  let browsing: RowKey | undefined;
  let adding = false;
  let search = "";
  const declined = new Set<string>();
  let touched = false;
  let view: VoiceModelsView | null = null;
  let problem = "";
  const pending = new Set<string>();
  const requested = new Set<string>();
  const stopping = new Set<string>();
  let timer: unknown = null;
  let onScreen = false;
  let seq = 0;
  let applied = 0;
  let failures = 0;
  let cells: { id: string; cell: HTMLElement }[] = [];
  let box: HTMLElement | undefined;
  let extrasRow: ExtrasRow | undefined;
  let problemEl: HTMLElement | undefined;

  const choice = (): VoiceChoice => ({
    languages: [...languages],
    ...(sttPick !== undefined ? { stt: sttPick } : {}),
    voices: Object.fromEntries(languages.flatMap((l) => (voicePicks[l] !== undefined ? [[l, voicePicks[l]]] : []))),
  });
  const modelOf = (key: RowKey): string =>
    key === "stt" ? (sttPick ?? stored?.stt ?? RECOMMENDED_STT) : (voicePicks[key] ?? stored?.voices[key] ?? LANGUAGE_PACKS[key].tts);
  const shownIds = (): string[] => [...new Set([modelOf("stt"), ...languages.map((l) => modelOf(l))])];
  const unlisted = (): string[] => {
    const id = modelOf(DEFAULT_LANGUAGE);
    return talk() && !shownIds().includes(id) ? [id] : [];
  };
  const extras = (): string[] => [...(view?.helpers ?? []).map((x) => x.id), ...unlisted()];
  const known = (id: string): VoiceModel | undefined => view?.models.find((m) => m.id === id);
  const mbOf = (id: string): number => view?.helpers.find((x) => x.id === id)?.sizeMb ?? (known(id)?.source !== undefined ? (known(id)?.sizeMb ?? 0) : 0);
  const optionsFor = (key: RowKey): VoiceModel[] => rankFor(view?.models ?? [], key, languages);
  const recommendedFor = (key: RowKey): string | undefined => optionsFor(key)[0]?.id;
  const sizeOf = (m: VoiceModel): string => (m.source === undefined || m.sizeMb <= 0 ? "no download" : formatSize(m.sizeMb));
  const stateOf = (id: string): ModelState["state"] | "queued" | "unknown" => {
    const s = view?.states[id]?.state;
    return pending.has(id) && s !== "downloading" ? "queued" : (s ?? "unknown");
  };
  const checkingLibraries = (id: string): boolean =>
    id === VOICE_LIBRARIES.id && stateOf(id) === "queued" && !Object.keys(view?.states ?? {}).some((x) => x !== id && ["queued", "downloading"].includes(stateOf(x)));
  const rowLabel = (key: RowKey): string => (key === "stt" ? "Listening model" : `Voice for ${LANGUAGE_PACKS[key].name}`);

  function pick(key: RowKey, id: string): void {
    if (key === "stt") sttPick = id;
    else voicePicks = { ...voicePicks, [key]: id };
    touched = true;
    changing = undefined;
    browsing = undefined;
    deps.redraw(`.ob-vrow[data-row="${key}"] .ob-change`);
    background(stopUnneeded(), "onboarding/language-step");
  }

  function overall(): { ids: string[]; states: ReturnType<typeof stateOf>[]; kind: "waiting" | "busy" | "failed" | "missing" | "ready" } {
    const ids = [...shownIds(), ...extras()];
    const states = ids.map((id) => stateOf(id));
    const kind = view === null ? "waiting"
      : states.some((s) => s === "downloading" || s === "queued") ? "busy"
      : states.includes("failed") ? "failed"
      : states.includes("missing") ? "missing"
      : "ready";
    return { ids, states, kind };
  }

  const blocked = (): boolean => talk() && api !== undefined && (view === null || (view.canDownload && overall().kind !== "ready"));

  function paintCell(id: string, cell: HTMLElement): void {
    const state = stateOf(id);
    const s = view?.states[id];
    if (s?.state === "failed") cell.title = s.detail;
    else cell.removeAttribute("title");
    const offer = (state === "missing" || state === "failed") && view?.canDownload === true;
    if (offer && cell.dataset["state"] === state && cell.querySelector(".ob-dl") !== null) return;
    const hadFocus = cell.contains(document.activeElement);
    cell.dataset["state"] = state;
    const text: Record<typeof state, string> = {
      builtin: "Built in",
      installed: "✓ On this Mac",
      queued: s?.state === "queued" ? "Waiting its turn" : "Starting…",
      downloading: s?.state === "downloading" ? `${formatSize(s.bytes / MB)} of ${formatSize(known(id)?.sizeMb ?? 0)}` : "",
      failed: "Failed",
      missing: "Not on this Mac",
      unknown: api === undefined ? "" : "Waiting for Engine…",
    };
    cell.textContent = text[state];
    cell.classList.toggle("ob-vready", state === "installed" || state === "builtin");
    cell.classList.toggle("ob-problem", state === "failed");
    if (offer) {
      const label = state === "failed" ? "Retry" : "Download";
      const get = button(label, { onClick: () => background(download([id]), "onboarding/language-step") });
      get.classList.add("ob-dl");
      get.setAttribute("aria-label", `${label} ${known(id)?.label ?? id}`);
      cell.replaceChildren(get);
      if (hadFocus) get.focus();
    } else if (hadFocus) {
      cell.tabIndex = -1;
      cell.focus();
    }
  }

  function paintBox(): void {
    if (box === undefined) return;
    const { ids, states, kind } = overall();
    const needed = blocked();
    const sized = ids.filter((id) => mbOf(id) > 0);
    const total = sized.reduce((sum, id) => sum + mbOf(id), 0);
    const have = sized.reduce((sum, id) => {
      const s = view?.states[id];
      const size = mbOf(id);
      return sum + (s?.state === "installed" ? size : s?.state === "downloading" ? Math.min(s.bytes / MB, size) : 0);
    }, 0);
    box.dataset["state"] = kind;
    const text = el("div", "ob-dltext");
    const kids: HTMLElement[] = [text];
    const start = (label: string): HTMLButtonElement => {
      const b = button(label, { onClick: () => background(downloadAll(), "onboarding/language-step") });
      b.classList.add("ob-dlall");
      if (view !== null && !view.canDownload) {
        b.disabled = true;
        b.title = "Downloads are available on macOS only";
      }
      return b;
    };
    if (kind === "waiting") {
      text.append(el("span", "ob-mode-name", `My voice for ${listNames(languages)}`), el("span", "ob-mode-blurb", api === undefined ? "You can still talk to me in any language, and mix them." : "Waiting for Engine…"));
    } else if (kind === "busy") {
      const head = el("div", "ob-dlhead");
      head.append(el("span", "ob-mode-name", "Getting my voice ready"), el("span", "ob-vnote", `${formatSize(have)} of ${formatSize(total)}`));
      const bar = el("progress", "ob-vbar");
      bar.max = total;
      bar.value = have;
      bar.setAttribute("aria-label", "Downloading my voice");
      const libraries = view?.states[VOICE_LIBRARIES.id]?.state === "downloading";
      bar.classList.toggle("ob-vbar-still", libraries);
      if (libraries) text.append(el("span", "ob-mode-blurb ob-vnow", `Now: voice libraries, ${formatSize(mbOf(VOICE_LIBRARIES.id))}. The bar stands still for a few minutes, then jumps.`));
      text.prepend(head, bar);
      text.append(el("span", "ob-mode-blurb", needed ? "Continue opens when all of it is on this Mac." : "You can continue. It keeps downloading in the background."));
      if (states.includes("missing") || states.includes("failed")) kids.push(start("Download the rest"));
    } else if (kind === "failed") {
      const failed = ids.map((id) => view?.states[id]).find((s) => s?.state === "failed");
      const retry = start("Retry");
      if (failed?.state === "failed") retry.title = failed.detail;
      text.append(el("span", "ob-mode-name ob-problem", "A download failed"), el("span", "ob-mode-blurb", needed
        ? `${failed?.state === "failed" ? `Reason: ${failed.detail}. ` : ""}Try again, pick another model below, or go Back and pick Type.`
        : "What is on this Mac stays. Try again, or continue and try later in Settings."));
      kids.push(retry);
    } else if (kind === "missing") {
      text.append(
        el("span", "ob-mode-name", `My voice for ${listNames(languages)}`),
        el("span", "ob-mode-blurb", `${formatSize(total - have)} · runs on this Mac. ${needed ? "Talking needs it, so Continue waits. Or go Back and pick Type." : "Or just continue: it downloads in the background."}`),
      );
      kids.push(start("Download now"));
    } else {
      text.append(el("span", "ob-mode-name ob-vready", "✓ My voice is on this Mac"), el("span", "ob-mode-blurb", "I'm ready to talk."));
    }
    if (box.querySelector(".ob-vbar-still") !== null && box.textContent === kids.map((k) => k.textContent).join("")) return;
    const hadFocus = box.contains(document.activeElement);
    box.replaceChildren(...kids);
    if (hadFocus) box.querySelector<HTMLElement>("button")?.focus();
  }

  function paint(): void {
    for (const { id, cell } of cells) paintCell(id, cell);
    extrasRow?.paint(extras().filter((id) => mbOf(id) > 0).map((id) => ({ mb: mbOf(id), state: checkingLibraries(id) ? "unknown" : stateOf(id) })));
    paintBox();
    deps.onBlocked?.(blocked());
    if (problemEl !== undefined) {
      problemEl.textContent = problem;
      problemEl.hidden = problem === "";
    }
  }

  function tiles(): HTMLElement {
    const wrap = el("div", "ob-tiles");
    for (const l of languages) {
      const { name, english } = LANGUAGE_PACKS[l];
      const tile = el("div", "ob-tile");
      tile.dataset["language"] = l;
      const n = el("span", "ob-tile-name", name);
      n.lang = l;
      const text = el("span", "ob-tile-text");
      text.append(n, el("span", "ob-mode-blurb", l === DEFAULT_LANGUAGE ? "default" : "added by you"));
      tile.appendChild(text);
      if (languages.length > 1) {
        const remove = el("button", "ob-remove");
        remove.type = "button";
        remove.appendChild(icon("x", 12));
        remove.setAttribute("aria-label", `Remove ${english}`);
        remove.addEventListener("click", () => {
          languages = languages.filter((x) => x !== l);
          voicePicks = Object.fromEntries(Object.entries(voicePicks).filter(([x]) => x !== l));
          if (changing === l) changing = undefined;
          touched = true;
          deps.redraw(adding ? ".ob-langsearch" : ".ob-add");
          background(stopUnneeded(), "onboarding/language-step");
        });
        tile.appendChild(remove);
      }
      wrap.appendChild(tile);
    }
    if (VOICE_LANGUAGES.some((l) => !languages.includes(l))) {
      const add = el("button", "ob-add");
      add.type = "button";
      add.append(icon("plus", 13), "Add language");
      add.setAttribute("aria-expanded", String(adding));
      add.addEventListener("click", () => {
        adding = !adding;
        search = "";
        changing = undefined;
        deps.redraw(adding ? ".ob-langsearch" : ".ob-add");
      });
      wrap.appendChild(add);
    }
    return wrap;
  }

  function languageList(): HTMLElement {
    const box = el("div", "ob-langpick");
    const field = el("input", "ob-search ob-langsearch");
    field.type = "search";
    field.placeholder = "Search languages";
    field.setAttribute("aria-label", "Search languages");
    field.value = search;
    const list = el("div", "ob-langlist");
    const none = el("p", "ob-hint", "No voice for that language yet.");
    none.setAttribute("role", "status");
    const rows: { words: string; row: HTMLElement }[] = [];
    const filter = (): void => {
      const q = search.trim().toLowerCase();
      for (const { words, row } of rows) row.hidden = !words.includes(q);
      none.hidden = rows.some(({ row }) => !row.hidden);
      list.hidden = !none.hidden;
    };
    field.addEventListener("input", () => {
      search = field.value;
      filter();
    });
    for (const l of byEnglishName(VOICE_LANGUAGES.filter((x) => !languages.includes(x)))) {
      const { name, english } = LANGUAGE_PACKS[l];
      const b = el("button", "ob-addlang");
      b.type = "button";
      b.dataset["language"] = l;
      const n = el("span", "ob-mode-blurb", english !== name ? name : "");
      n.lang = l;
      b.append(el("span", "ob-mode-name", english), n);
      rows.push({ words: `${english} ${name}`.toLowerCase(), row: b });
      b.addEventListener("click", () => {
        languages = [...languages, l];
        voicePicks = { ...voicePicks, [l]: modelOf(l) };
        adding = false;
        touched = true;
        deps.redraw(".ob-add");
      });
      list.appendChild(b);
    }
    filter();
    box.append(field, list, none);
    return box;
  }

  function nudge(): HTMLElement | null {
    const better = betterListening(view?.models ?? [], languages, modelOf("stt"));
    if (better === undefined || declined.has(better.id)) return null;
    const used = known(modelOf("stt"));
    const deaf = used === undefined ? [] : unheard(used, languages);
    const n = el("div", "ob-nudge");
    n.setAttribute("role", "status");
    const use = button("Use it", { onClick: () => pick("stt", better.id) });
    use.classList.add("ob-nudge-use");
    const keep = button("Keep", {
      kind: "plain",
      onClick: () => {
        declined.add(better.id);
        deps.redraw(".ob-choose");
      },
    });
    keep.classList.add("ob-nudge-keep");
    keep.setAttribute("aria-label", "Keep the listening model I have");
    n.append(el("span", "ob-nudge-text", `The listening model does not hear ${listNames(deaf)}. This one hears more: ${better.label} · ${sizeOf(better)}`), use, keep);
    return n;
  }

  function row(key: RowKey): HTMLElement[] {
    const id = modelOf(key);
    const m = known(id);
    const r = el("div", "ob-vrow");
    r.dataset["row"] = key;
    const head = el("div", "ob-vhead");
    const size = m !== undefined ? ` · ${sizeOf(m)}` : "";
    const deaf = m !== undefined ? unheard(m, languages) : [];
    if (key === "stt") head.append(el("span", "ob-mode-name", "Listening"), el("span", "ob-vkind", `${deaf.length === 0 ? "all languages" : `not ${listNames(deaf)}`}${size}`));
    else {
      const n = el("span", "ob-mode-name", LANGUAGE_PACKS[key].name);
      n.lang = key;
      head.append(n, el("span", "ob-vkind", `voice${size}`));
    }
    if (id === recommendedFor(key)) head.append(el("span", "em-badge", "Recommended"));
    const change = el("button", "ob-change");
    change.type = "button";
    change.setAttribute("aria-label", `${rowLabel(key)}: ${m?.label ?? id}. Change`);
    change.setAttribute("aria-expanded", String(changing === key));
    const model = el("span", "ob-vmodel", m?.label ?? id);
    model.dataset["model"] = id;
    change.append(model, icon("down", 11));
    change.disabled = optionsFor(key).length < 2;
    change.addEventListener("click", () => {
      changing = changing === key ? undefined : key;
      adding = false;
      choosing = true;
      deps.redraw(changing === key ? `.ob-menu[data-pick="${key}"] [aria-checked="true"]` : `.ob-vrow[data-row="${key}"] .ob-change`);
    });
    const cell = el("div", "ob-vstate ob-vnote");
    cell.dataset["model"] = id;
    cell.setAttribute("role", "status");
    cells.push({ id, cell });
    r.append(head, change, cell);
    return changing === key ? [r, menu(key, id)] : [r];
  }

  function menu(key: RowKey, current: string): HTMLElement {
    const all = optionsFor(key);
    const short = suggestions(offered(all, languages, current), current);
    const list = el("div", "ob-menu");
    list.dataset["pick"] = key;
    list.setAttribute("role", "menu");
    list.setAttribute("aria-label", rowLabel(key));
    for (const o of short) {
      const item = el("button", "ob-menuitem");
      item.type = "button";
      item.dataset["model"] = o.id;
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", String(o.id === current));
      const name = el("span", "ob-menu-name", o.label);
      if (o.id === recommendedFor(key)) name.append(" ", el("span", "em-badge", "Recommended"));
      item.append(name, el("span", "ob-vnote", sizeOf(o)));
      item.addEventListener("click", () => pick(key, o.id));
      list.appendChild(item);
    }
    if (all.length > 1) {
      const more = el("button", "ob-menuitem ob-browse", "Browse all models…");
      more.type = "button";
      more.setAttribute("role", "menuitem");
      more.addEventListener("click", () => {
        browsing = key;
        deps.redraw(".ob-search");
      });
      list.appendChild(more);
    }
    return list;
  }

  function apply(n: number, r: VoiceModelsResult): boolean {
    if (n < applied) return false;
    applied = n;
    failures = r.kind === "ok" || r.kind === "refused" ? 0 : failures + 1;
    if (r.kind === "ok") {
      view = r.view;
      problem = "";
    } else if (r.kind === "refused") {
      problem = r.detail;
    }
    return true;
  }

  function schedule(): void {
    if (api === undefined || !onScreen || timer !== null || (failures >= MAX_FAILED_POLLS && !blocked())) return;
    if (view !== null && !isBusy(view) && pending.size === 0) return;
    timer = setTimer(() => {
      timer = null;
      background(refresh(), "onboarding/language-step");
    }, api.pollMs ?? 1000);
  }

  function show(hadView: boolean): void {
    if (!onScreen) return;
    if (!hadView && view !== null) deps.redraw(document.activeElement?.matches(".ob-langsearch") ? ".ob-langsearch" : undefined);
    else paint();
    schedule();
  }

  async function refresh(): Promise<void> {
    if (api === undefined || !onScreen) return;
    const hadView = view !== null;
    const n = ++seq;
    const r = await api.load();
    if (apply(n, r)) show(hadView);
    await stopUnneeded();
  }

  async function downloadAll(): Promise<void> {
    await download(shownIds());
  }

  async function download(models: readonly string[]): Promise<void> {
    if (api === undefined) return;
    touched = true;
    if (models.includes(modelOf("stt"))) sttPick = modelOf("stt");
    voicePicks = { ...voicePicks, ...Object.fromEntries(languages.filter((l) => models.includes(modelOf(l))).map((l) => [l, modelOf(l)])) };
    const lacking = (id: string): boolean => view?.states[id]?.state === "missing" || view?.states[id]?.state === "failed";
    const wanted = models.filter(lacking);
    const ids = [...wanted, ...extras().filter(lacking)];
    for (const id of wanted) pending.add(id);
    paint();
    for (const model of ids) {
      if (!isNeeded(model)) {
        pending.delete(model);
        continue;
      }
      const hadView = view !== null;
      const n = ++seq;
      requested.add(model);
      const r = await api.download(model);
      pending.delete(model);
      if (!apply(n, r)) continue;
      if (r.kind === "unreachable" || r.kind === "unauthorized") problem = "Engine did not answer. Try again.";
      show(hadView);
    }
    await stopUnneeded();
  }

  const isNeeded = (id: string): boolean => shownIds().includes(id) || extras().includes(id);

  async function stopUnneeded(): Promise<void> {
    if (api?.stop === undefined) return;
    for (const id of [...requested]) {
      const state = view?.states[id]?.state;
      if (state === "installed") requested.delete(id);
      if (isNeeded(id) || stopping.has(id) || (state !== "queued" && state !== "downloading")) continue;
      stopping.add(id);
      const hadView = view !== null;
      const n = ++seq;
      const r = await api.stop(id);
      stopping.delete(id);
      const answered = r.kind === "ok" || r.kind === "refused";
      if (answered) requested.delete(id);
      if (!apply(n, r)) continue;
      if (!answered) problem = "Engine did not answer. Try again.";
      show(hadView);
    }
  }

  return {
    render(body: HTMLElement): void {
      cells = [];
      box = undefined;
      extrasRow = undefined;
      problemEl = el("p", "ob-hint ob-problem");
      problemEl.setAttribute("role", "status");
      if (browsing !== undefined && view !== null) {
        const key = browsing;
        renderCatalogue(body, {
          key,
          languages,
          options: optionsFor(key),
          current: modelOf(key),
          recommended: recommendedFor(key),
          sizeOf,
          stateText: (id) => {
            const state = stateOf(id);
            return state === "installed" ? "on this Mac" : state === "builtin" ? "built in" : "";
          },
          onPick: (id) => pick(key, id),
          onBack: () => {
            browsing = undefined;
            deps.redraw(`.ob-vrow[data-row="${key}"] .ob-change`);
          },
        });
        body.appendChild(problemEl);
      } else {
        browsing = undefined;
        body.append(
          el("h1", "ob-title", "Which languages do we speak?"),
          el("p", "ob-text", "I understand any language, even mixed in one sentence. Add the ones I should answer in aloud."),
          tiles(),
        );
        if (adding) body.appendChild(languageList());
        box = el("div", "ob-dlbox");
        body.appendChild(box);
        const offer = nudge();
        if (offer !== null) body.appendChild(offer);
        body.appendChild(problemEl);
        const choose = el("button", "ob-choose");
        choose.type = "button";
        choose.setAttribute("aria-expanded", String(rowsOpen()));
        choose.append(icon("down", 12), "Choose models");
        choose.addEventListener("click", () => {
          choosing = !rowsOpen();
          changing = undefined;
          deps.redraw(".ob-choose");
        });
        const list = el("div", "ob-vrows");
        list.hidden = !rowsOpen();
        for (const key of ["stt", ...languages] as RowKey[]) list.append(...row(key));
        extrasRow = createExtrasRow();
        list.append(extrasRow.row);
        body.append(choose, list);
      }
      paint();
      const first = !onScreen;
      onScreen = true;
      if (first) {
        failures = 0;
        background(refresh(), "onboarding/language-step");
      } else {
        schedule();
      }
    },
    pause(): void {
      onScreen = false;
      browsing = undefined;
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
    choice,
    setStored(c: StoredVoices): void {
      const before = shownIds().join();
      stored = c;
      if (onScreen && shownIds().join() !== before) deps.redraw();
    },
    touched: () => touched,
    blocked,
  };
}
