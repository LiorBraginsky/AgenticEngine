/**
 * Onboarding's languages step (owner 2026-12-19): a tile per language the user speaks, English
 * alone at first, every other language added by hand with "Add language". One box downloads
 * everything the listed languages need, with one progress for all of it, so the models are on
 * this Mac before the pill first opens.
 *
 * Which model listens and which voice speaks each language sits behind "Choose models": a row
 * per model, a short menu of the best fits for the user's languages, and the whole catalogue
 * behind "Browse all models…" (language-catalogue.ts; the order comes from model-rank.ts). When a
 * language is added and a listening model tuned for it exists, the step offers it; it never
 * switches by itself.
 *
 * The model list, sizes and download states come from the same Engine routes the Settings
 * library uses (GET /settings/voice-models, POST …/download; settings/api.ts). The step polls
 * once a second while a download runs or the Engine has not answered yet, and only while it is
 * on screen. A poll repaints the state cells and the download box in place, so an open menu and
 * keyboard focus survive it. Replies are numbered: an older, slower one never overwrites a newer.
 *
 * It only reads and downloads. Which models are USED is written by main (usage.ts) from
 * `choice()`. DOM via createElement + textContent only.
 */
import type { VoiceModelsResult } from "../settings/api.js";
import { VOICE_LANGUAGES, type ModelState, type VoiceLanguage, type VoiceModel, type VoiceModelsView } from "../settings/types.js";
import { isBusy } from "../settings/voice-models-panel.js";
import { button, icon } from "../ui/ds.js";
import { DEFAULT_LANGUAGE, formatSize, LANGUAGE_PACKS, RECOMMENDED_STT, VOICE_HELPER_IDS, type VoiceChoice } from "./language.js";
import { renderCatalogue } from "./language-catalogue.js";
import { betterListening, rankFor, suggestions, type RowKey } from "./model-rank.js";

export interface VoiceModelsApi {
  load(): Promise<VoiceModelsResult>;
  download(model: string): Promise<VoiceModelsResult>;
  pollMs?: number;
  /** Timer seams for tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface LanguageStepDeps {
  /** Absent (tests, an old shell): rows show the recommended models, nothing can be downloaded here. */
  api?: VoiceModelsApi;
  /** Rebuild the card (a language was added or removed, a menu opened); then focus `focus`. */
  redraw(focus?: string): void;
}

export interface LanguageStep {
  /** Build the step into `body` and start following the downloads. */
  render(body: HTMLElement): void;
  /** The step left the screen: stop polling. `render` starts it again. */
  pause(): void;
  /** The languages listed and the models the user picked here; rows left alone name none. */
  choice(): VoiceChoice;
  /** The models the Engine uses now: rows show them until the user picks others. */
  setStored(stored: StoredVoices): void;
  /** The user changed a language, a model, or started a download here. */
  touched(): boolean;
}

/** The Engine's current models: its STT and the voice each language has of its own. */
export interface StoredVoices {
  stt: string;
  voices: Partial<Record<VoiceLanguage, string>>;
}

const MB = 1_000_000;
/** Polls in a row with no answer before the step stops asking (the next visit asks again). */
const MAX_FAILED_POLLS = 30;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** "English", "English and Українська", "English, Українська and Русский". */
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
  /** "Choose models" is open. */
  let choosing = false;
  /** The row whose short menu is open. */
  let changing: RowKey | undefined;
  /** The row whose whole catalogue is on screen, in place of the step. */
  let browsing: RowKey | undefined;
  let adding = false;
  /** Listening models the user said "Keep" to: not offered again. */
  const declined = new Set<string>();
  let touched = false;
  let view: VoiceModelsView | null = null;
  let problem = "";
  const pending = new Set<string>();
  let timer: unknown = null;
  let onScreen = false;
  let seq = 0;
  let applied = 0;
  let failures = 0;
  /** The cells on screen, by model: repainted in place when a poll answers. */
  let cells: { id: string; cell: HTMLElement }[] = [];
  let box: HTMLElement | undefined;
  let problemEl: HTMLElement | undefined;

  const choice = (): VoiceChoice => ({
    languages: [...languages],
    ...(sttPick !== undefined ? { stt: sttPick } : {}),
    voices: Object.fromEntries(languages.flatMap((l) => (voicePicks[l] !== undefined ? [[l, voicePicks[l]]] : []))),
  });
  /** What a row shows: the user's pick, else what the Engine uses now, else the recommended model. */
  const modelOf = (key: RowKey): string =>
    key === "stt" ? (sttPick ?? stored?.stt ?? RECOMMENDED_STT) : (voicePicks[key] ?? stored?.voices[key] ?? LANGUAGE_PACKS[key].tts);
  const shownIds = (): string[] => [...new Set([modelOf("stt"), ...languages.map((l) => modelOf(l))])];
  const known = (id: string): VoiceModel | undefined => view?.models.find((m) => m.id === id);
  const optionsFor = (key: RowKey): VoiceModel[] => rankFor(view?.models ?? [], key, languages);
  const sizeOf = (m: VoiceModel): string => (m.source === undefined || m.sizeMb <= 0 ? "no download" : formatSize(m.sizeMb));
  /** A model's state as the step shows it: asked for here and not yet confirmed counts as queued. */
  const stateOf = (id: string): ModelState["state"] | "queued" | "unknown" => {
    const s = view?.states[id]?.state;
    return pending.has(id) && s !== "downloading" ? "queued" : (s ?? "unknown");
  };
  const rowLabel = (key: RowKey): string => (key === "stt" ? "Listening model" : `Voice for ${LANGUAGE_PACKS[key].name}`);

  function pick(key: RowKey, id: string): void {
    if (key === "stt") sttPick = id;
    else voicePicks = { ...voicePicks, [key]: id };
    touched = true;
    changing = undefined;
    browsing = undefined;
    deps.redraw(`.ob-vrow[data-row="${key}"] .ob-change`);
  }

  function paintCell(id: string, cell: HTMLElement): void {
    const state = stateOf(id);
    cell.dataset["state"] = state;
    const s = view?.states[id];
    const text: Record<typeof state, string> = {
      builtin: "Built in",
      installed: "✓ On this Mac",
      queued: "Starting…",
      downloading: s?.state === "downloading" ? `${formatSize(s.bytes / MB)} of ${formatSize(known(id)?.sizeMb ?? 0)}` : "",
      failed: "Failed",
      missing: "Not on this Mac",
      unknown: api === undefined ? "" : "Waiting for Engine…",
    };
    cell.textContent = text[state];
    cell.classList.toggle("ob-vready", state === "installed" || state === "builtin");
    cell.classList.toggle("ob-problem", state === "failed");
    if (s?.state === "failed") cell.title = s.detail;
    else cell.removeAttribute("title");
  }

  /** The one download box: what is missing with its size, the progress of all of it, or ready. */
  function paintBox(): void {
    if (box === undefined) return;
    const ids = shownIds();
    const states = ids.map((id) => stateOf(id));
    const sized = ids.filter((id) => known(id)?.source !== undefined);
    const total = sized.reduce((sum, id) => sum + (known(id)?.sizeMb ?? 0), 0);
    const have = sized.reduce((sum, id) => {
      const s = view?.states[id];
      const size = known(id)?.sizeMb ?? 0;
      return sum + (s?.state === "installed" ? size : s?.state === "downloading" ? Math.min(s.bytes / MB, size) : 0);
    }, 0);
    const kind = view === null ? "waiting"
      : states.some((s) => s === "downloading" || s === "queued") ? "busy"
      : states.includes("failed") ? "failed"
      : states.includes("missing") ? "missing"
      : "ready";
    box.dataset["state"] = kind;
    const text = el("div", "ob-dltext");
    const kids: HTMLElement[] = [text];
    const start = (label: string): HTMLButtonElement => {
      const b = button(label, { onClick: () => void downloadAll() });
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
      text.append(head, bar, el("span", "ob-mode-blurb", "You can continue. It keeps downloading in the background."));
      // A language added meanwhile: its voice is not being downloaded yet.
      if (states.includes("missing") || states.includes("failed")) kids.push(start("Download the rest"));
    } else if (kind === "failed") {
      const failed = ids.map((id) => view?.states[id]).find((s) => s?.state === "failed");
      const retry = start("Retry");
      if (failed?.state === "failed") retry.title = failed.detail;
      text.append(el("span", "ob-mode-name ob-problem", "A download failed"), el("span", "ob-mode-blurb", "What is on this Mac stays. Try again, or continue and try later in Settings."));
      kids.push(retry);
    } else if (kind === "missing") {
      text.append(
        el("span", "ob-mode-name", `My voice for ${listNames(languages)}`),
        el("span", "ob-mode-blurb", `${formatSize(total - have)} · runs on this Mac. Or just continue: it downloads in the background.`),
      );
      kids.push(start("Download now"));
    } else {
      text.append(el("span", "ob-mode-name ob-vready", "✓ My voice is on this Mac"), el("span", "ob-mode-blurb", "I'm ready to talk."));
    }
    // A repaint replaces the button the user may be on: keep keyboard focus on its successor.
    const hadFocus = box.contains(document.activeElement);
    box.replaceChildren(...kids);
    if (hadFocus) box.querySelector<HTMLElement>("button")?.focus();
  }

  function paint(): void {
    for (const { id, cell } of cells) paintCell(id, cell);
    paintBox();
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
          deps.redraw(adding ? ".ob-addlang" : ".ob-add");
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
        changing = undefined;
        deps.redraw(adding ? ".ob-addlang" : ".ob-add");
      });
      wrap.appendChild(add);
    }
    return wrap;
  }

  /** The languages not listed yet, in alphabetical order: none is offered ahead of another. */
  function languageList(): HTMLElement {
    const list = el("div", "ob-langlist");
    const rest = VOICE_LANGUAGES.filter((l) => !languages.includes(l)).sort((a, b) => LANGUAGE_PACKS[a].name.localeCompare(LANGUAGE_PACKS[b].name));
    for (const l of rest) {
      const { name, english } = LANGUAGE_PACKS[l];
      const b = el("button", "ob-addlang");
      b.type = "button";
      b.dataset["language"] = l;
      const n = el("span", "ob-mode-name", name);
      n.lang = l;
      b.append(n, el("span", "ob-mode-blurb", english !== name ? english : ""));
      b.addEventListener("click", () => {
        languages = [...languages, l];
        // Adding a language is choosing a voice for it: the one the Engine already has for it,
        // else the one made for it. Left unnamed, it would speak with the stand-in voice.
        voicePicks = { ...voicePicks, [l]: modelOf(l) };
        adding = false;
        touched = true;
        deps.redraw(".ob-add");
      });
      list.appendChild(b);
    }
    return list;
  }

  /** Offers a listening model tuned for a language the user has, when the one in use is not. */
  function nudge(): HTMLElement | null {
    const better = betterListening(view?.models ?? [], languages, modelOf("stt"));
    if (better === undefined || declined.has(better.id)) return null;
    const tuned = (better.tunedFor ?? []).filter((l) => languages.includes(l));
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
    n.append(el("span", "ob-nudge-text", `There is a listening model tuned for ${listNames(tuned)}: ${better.label} · ${sizeOf(better)}`), use, keep);
    return n;
  }

  function row(key: RowKey): HTMLElement[] {
    const id = modelOf(key);
    const m = known(id);
    const r = el("div", "ob-vrow");
    r.dataset["row"] = key;
    const head = el("div", "ob-vhead");
    const size = m !== undefined ? ` · ${sizeOf(m)}` : "";
    if (key === "stt") head.append(el("span", "ob-mode-name", "Listening"), el("span", "ob-vkind", `all languages${size}`));
    else {
      const n = el("span", "ob-mode-name", LANGUAGE_PACKS[key].name);
      n.lang = key;
      head.append(n, el("span", "ob-vkind", `voice${size}`));
    }
    const change = el("button", "ob-change");
    change.type = "button";
    change.setAttribute("aria-label", `${rowLabel(key)}: ${m?.label ?? id}. Change`);
    change.setAttribute("aria-expanded", String(changing === key));
    const model = el("span", "ob-vmodel", m?.label ?? id);
    model.dataset["model"] = id;
    change.append(model, icon("down", 11));
    // Nothing to choose from until the Engine sent its catalogue, or when it lists one model only.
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

  /** The row's short menu: the best fits for the user's languages, then the way to all of them. */
  function menu(key: RowKey, current: string): HTMLElement {
    const all = optionsFor(key);
    const short = suggestions(all, current);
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
      item.append(el("span", "ob-menu-name", o.label), el("span", "ob-vnote", sizeOf(o)));
      item.addEventListener("click", () => pick(key, o.id));
      list.appendChild(item);
    }
    // Always offered: the catalogue also says why a model fits, and can be searched.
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

  /** Apply reply number `n`; false when a newer reply is already shown. */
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
    if (api === undefined || !onScreen || timer !== null || failures >= MAX_FAILED_POLLS) return;
    if (view !== null && !isBusy(view) && pending.size === 0) return;
    timer = setTimer(() => {
      timer = null;
      void refresh();
    }, api.pollMs ?? 1000);
  }

  /** Show a reply: the first catalogue changes the rows' text, later ones only the state cells. */
  function show(hadView: boolean): void {
    if (!onScreen) return;
    if (!hadView && view !== null) deps.redraw();
    else paint();
    schedule();
  }

  async function refresh(): Promise<void> {
    if (api === undefined || !onScreen) return;
    const hadView = view !== null;
    const n = ++seq;
    const r = await api.load();
    if (apply(n, r)) show(hadView);
  }

  /** Download what the listed languages need and this Mac lacks, with the helpers every talk needs. */
  async function downloadAll(): Promise<void> {
    if (api === undefined) return;
    touched = true;
    // Downloading a model is choosing it: a later change of the languages must not swap it for another.
    sttPick = modelOf("stt");
    voicePicks = Object.fromEntries(languages.map((l) => [l, modelOf(l)]));
    const lacking = (id: string): boolean => view?.states[id]?.state === "missing" || view?.states[id]?.state === "failed";
    const wanted = shownIds().filter(lacking);
    const ids = [...wanted, ...VOICE_HELPER_IDS.filter(lacking)];
    for (const id of wanted) pending.add(id);
    paint();
    for (const model of ids) {
      const hadView = view !== null;
      const n = ++seq;
      const r = await api.download(model);
      pending.delete(model);
      if (apply(n, r)) show(hadView);
    }
  }

  return {
    render(body: HTMLElement): void {
      cells = [];
      box = undefined;
      problemEl = el("p", "ob-hint ob-problem");
      problemEl.setAttribute("role", "status");
      if (browsing !== undefined && view !== null) {
        const key = browsing;
        renderCatalogue(body, {
          key,
          languages,
          options: optionsFor(key),
          current: modelOf(key),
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
        choose.setAttribute("aria-expanded", String(choosing));
        choose.append(icon("down", 12), "Choose models");
        choose.addEventListener("click", () => {
          choosing = !choosing;
          changing = undefined;
          deps.redraw(".ob-choose");
        });
        const list = el("div", "ob-vrows");
        list.hidden = !choosing;
        for (const key of ["stt", ...languages] as RowKey[]) list.append(...row(key));
        body.append(choose, list);
      }
      paint();
      const first = !onScreen;
      onScreen = true;
      // Coming (back) to the step: ask at once, and again while the Engine does not answer; a
      // redraw of the step on screen keeps its timer.
      if (first) {
        failures = 0;
        void refresh();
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
      // Only when a row's model changes: a redraw takes keyboard focus and closes an open menu.
      if (onScreen && shownIds().join() !== before) deps.redraw();
    },
    touched: () => touched,
  };
}
