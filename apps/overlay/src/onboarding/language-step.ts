/**
 * Onboarding's languages step (owner 2026-12-14): one row for the model that listens (any
 * language, never locked) and one row per language the user speaks, with the voice that speaks
 * it. Each row has Change (pick another model from the Engine's catalogue) and Download with
 * progress and size, so the models are on this Mac before the pill first opens. English is the
 * first row; "Add language" adds more.
 *
 * The model list, sizes and download states come from the same Engine routes the Settings
 * library uses (GET /settings/voice-models, POST …/download; settings/api.ts). The step polls
 * once a second while a download runs or the Engine has not answered yet, and only while it is
 * on screen. A poll repaints the state cells in place, so an open model picker and keyboard focus
 * survive it. Replies are numbered: an older, slower one never overwrites a newer one.
 *
 * It only reads and downloads. Which models are USED is written by main (usage.ts) from
 * `choice()`. DOM via createElement + textContent only.
 */
import type { VoiceModelsResult } from "../settings/api.js";
import { VOICE_LANGUAGES, type ModelState, type VoiceLanguage, type VoiceModel, type VoiceModelsView } from "../settings/types.js";
import { isBusy } from "../settings/voice-models-panel.js";
import { button } from "../ui/ds.js";
import { DEFAULT_LANGUAGE, formatSize, LANGUAGE_PACKS, recommendedVoices, VOICE_HELPER_IDS, type VoiceChoice } from "./language.js";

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
  /** Rebuild the card (a row was added, removed or its picker opened); then focus `focus`. */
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
  /** The user changed a row, a model, or started a download here. */
  touched(): boolean;
}

/** The Engine's current models: its STT and the voice that speaks each language. */
export interface StoredVoices {
  stt: string;
  voices: Partial<Record<VoiceLanguage, string>>;
}

type RowKey = "stt" | VoiceLanguage;

const MB = 1_000_000;
/** Polls in a row with no answer before the step stops asking (the next visit asks again). */
const MAX_FAILED_POLLS = 30;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function createLanguageStep(deps: LanguageStepDeps): LanguageStep {
  const api = deps.api;
  const setTimer = api?.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = api?.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let languages: VoiceLanguage[] = [DEFAULT_LANGUAGE];
  let sttPick: string | undefined;
  let voicePicks: Partial<Record<VoiceLanguage, string>> = {};
  let stored: StoredVoices | undefined;
  let changing: RowKey | undefined;
  let adding = false;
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
  let cells: { key: RowKey; id: string; cell: HTMLElement }[] = [];
  let hint: HTMLElement | undefined;
  let problemEl: HTMLElement | undefined;

  const choice = (): VoiceChoice => ({
    languages: [...languages],
    ...(sttPick !== undefined ? { stt: sttPick } : {}),
    voices: Object.fromEntries(languages.flatMap((l) => (voicePicks[l] !== undefined ? [[l, voicePicks[l]]] : []))),
  });
  /** What a row shows: the user's pick, else what the Engine uses now, else the recommended model. */
  const modelOf = (key: RowKey): string => {
    const rec = recommendedVoices(languages);
    return key === "stt" ? (sttPick ?? stored?.stt ?? rec.stt) : (voicePicks[key] ?? stored?.voices[key] ?? LANGUAGE_PACKS[key].tts);
  };
  const shownIds = (): string[] => [...new Set([modelOf("stt"), ...languages.map((l) => modelOf(l))])];
  const known = (id: string): VoiceModel | undefined => view?.models.find((m) => m.id === id);
  const optionsFor = (key: RowKey): VoiceModel[] =>
    (view?.models ?? []).filter((m) => (key === "stt" ? m.stage === "stt" : m.stage === "tts" && m.languages.includes(key)));
  const sizeOf = (m: VoiceModel): string => (m.source === undefined || m.sizeMb <= 0 ? "no download" : formatSize(m.sizeMb));

  function paintCell(key: RowKey, id: string, cell: HTMLElement): void {
    const s: ModelState | undefined = view?.states[id];
    const state = pending.has(id) && s?.state !== "downloading" ? "queued" : (s?.state ?? "unknown");
    cell.dataset["state"] = state;
    const download = (label: string): HTMLButtonElement => {
      const b = button(label, { onClick: () => void startDownload(key, id) });
      b.classList.add("ob-dl");
      b.dataset["download"] = id;
      if (view !== null && !view.canDownload) {
        b.disabled = true;
        b.title = "Downloads are available on macOS only";
      }
      return b;
    };
    const kids: HTMLElement[] = [];
    switch (state) {
      case "builtin":
        kids.push(el("span", "ob-vready", "Built in"));
        break;
      case "installed":
        kids.push(el("span", "ob-vready", "✓ On this Mac"));
        break;
      case "queued":
        kids.push(el("span", "ob-vnote", "Starting…"));
        break;
      case "downloading": {
        const total = (known(id)?.sizeMb ?? 0) * MB;
        const bytes = s?.state === "downloading" ? s.bytes : 0;
        if (total > 0) {
          const bar = el("progress", "ob-vbar");
          bar.max = total;
          bar.value = Math.min(bytes, total);
          bar.setAttribute("aria-label", `Downloading ${known(id)?.label ?? id}`);
          kids.push(bar);
        }
        const got = formatSize(Math.min(bytes, total > 0 ? total : bytes) / MB);
        kids.push(el("span", "ob-vnote", total > 0 ? `${got} of ${formatSize(total / MB)}` : got));
        break;
      }
      case "failed": {
        const retry = download("Retry");
        if (s?.state === "failed") retry.title = s.detail;
        kids.push(el("span", "ob-vnote ob-problem", "Failed"), retry);
        break;
      }
      case "missing":
        kids.push(download("Download"));
        break;
      default:
        kids.push(el("span", "ob-vnote", api === undefined ? "" : "Waiting for Engine…"));
    }
    // A repaint replaces the button the user may be on: keep keyboard focus on its successor.
    const hadFocus = cell.contains(document.activeElement);
    cell.replaceChildren(...kids);
    if (hadFocus) cell.querySelector<HTMLElement>("button")?.focus();
  }

  function paintHint(): void {
    if (hint === undefined) return;
    if (view === null) {
      hint.textContent = "You can still talk to me in any language, and mix them.";
      return;
    }
    const left = shownIds().reduce((sum, id) => {
      const s = view?.states[id]?.state;
      return s === "installed" || s === "builtin" || s === undefined ? sum : sum + (known(id)?.sizeMb ?? 0);
    }, 0);
    hint.textContent = left > 0
      ? `${formatSize(left)} still to download. What is not on this Mac yet downloads in the background when you continue.`
      : "All of these are on this Mac. I'm ready to talk.";
  }

  function paint(): void {
    for (const { key, id, cell } of cells) paintCell(key, id, cell);
    paintHint();
    if (problemEl !== undefined) {
      problemEl.textContent = problem;
      problemEl.hidden = problem === "";
    }
  }

  function row(key: RowKey): HTMLElement {
    const id = modelOf(key);
    const m = known(id);
    const r = el("div", "ob-vrow");
    r.dataset["row"] = key;
    const head = el("div", "ob-vhead");
    if (key === "stt") {
      head.append(el("span", "ob-mode-name", "Listening"), el("span", "ob-vkind", "any language, also mixed"));
    } else {
      const { name, english } = LANGUAGE_PACKS[key];
      const n = el("span", "ob-mode-name", name);
      n.lang = key;
      head.append(n, el("span", "ob-vkind", english !== name ? `${english} · my voice for it` : "my voice for it"));
    }
    let model: HTMLElement;
    if (changing === key) {
      const sel = el("select", "ob-vselect");
      sel.dataset["pick"] = key;
      sel.setAttribute("aria-label", key === "stt" ? "Listening model" : `Voice for ${LANGUAGE_PACKS[key].english}`);
      for (const o of optionsFor(key)) {
        const opt = document.createElement("option");
        opt.value = o.id;
        opt.textContent = `${o.label} · ${sizeOf(o)}`;
        opt.selected = o.id === id;
        sel.appendChild(opt);
      }
      sel.addEventListener("change", () => {
        if (key === "stt") sttPick = sel.value;
        else voicePicks = { ...voicePicks, [key]: sel.value };
        touched = true;
        changing = undefined;
        deps.redraw(`.ob-vrow[data-row="${key}"] .ob-change`);
      });
      model = sel;
    } else {
      model = el("span", "ob-mode-blurb ob-vmodel", m !== undefined ? `${m.label} · ${sizeOf(m)}` : id);
      model.dataset["model"] = id;
    }
    const cell = el("div", "ob-vstate");
    cell.dataset["model"] = id;
    cell.setAttribute("role", "status");
    cells.push({ key, id, cell });

    const actions = el("div", "ob-vactions");
    const change = button(changing === key ? "Done" : "Change", {
      kind: "plain",
      onClick: () => {
        changing = changing === key ? undefined : key;
        adding = false;
        deps.redraw(changing === key ? `.ob-vselect[data-pick="${key}"]` : `.ob-vrow[data-row="${key}"] .ob-change`);
      },
    });
    change.classList.add("ob-change");
    change.setAttribute("aria-label", key === "stt" ? "Change the listening model" : `Change the voice for ${LANGUAGE_PACKS[key].english}`);
    // Nothing to choose from until the Engine sent its catalogue, or when it lists one model only.
    change.disabled = optionsFor(key).length < 2;
    actions.appendChild(change);
    if (key !== "stt" && languages.length > 1) {
      const remove = button("Remove", {
        kind: "plain",
        onClick: () => {
          languages = languages.filter((l) => l !== key);
          voicePicks = Object.fromEntries(Object.entries(voicePicks).filter(([l]) => l !== key));
          if (changing === key) changing = undefined;
          touched = true;
          deps.redraw(adding ? ".ob-addlang" : ".ob-add");
        },
      });
      remove.classList.add("ob-remove");
      remove.setAttribute("aria-label", `Remove ${LANGUAGE_PACKS[key].english}`);
      actions.appendChild(remove);
    }
    // Two lines: who it is and its actions, then the model and its download.
    r.append(head, actions, model, cell);
    return r;
  }

  function addRow(): HTMLElement | null {
    const rest = VOICE_LANGUAGES.filter((l) => !languages.includes(l));
    if (rest.length === 0) return null;
    const box = el("div", "ob-addrow");
    if (!adding) {
      const add = button("Add language", {
        icon: "plus",
        onClick: () => {
          adding = true;
          changing = undefined;
          deps.redraw(".ob-addlang");
        },
      });
      add.classList.add("ob-add");
      box.appendChild(add);
      return box;
    }
    for (const l of rest) {
      const b = button(LANGUAGE_PACKS[l].name, {
        onClick: () => {
          languages = [...languages, l];
          // Adding a language is choosing a voice for it: the one the Engine already has for it,
          // else the one made for it. Left unnamed, it would speak with the stand-in voice.
          voicePicks = { ...voicePicks, [l]: modelOf(l) };
          adding = false;
          touched = true;
          deps.redraw(`.ob-vrow[data-row="${l}"] .ob-change`);
        },
      });
      b.classList.add("ob-addlang");
      b.dataset["language"] = l;
      b.lang = l;
      box.appendChild(b);
    }
    const cancel = button("Cancel", { kind: "plain", onClick: () => { adding = false; deps.redraw(".ob-add"); } });
    cancel.classList.add("ob-addcancel");
    box.appendChild(cancel);
    return box;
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

  async function startDownload(key: RowKey, id: string): Promise<void> {
    if (api === undefined) return;
    touched = true;
    // Downloading a model is choosing it: a later change of the rows must not swap it for another.
    if (key === "stt") sttPick = id;
    else voicePicks = { ...voicePicks, [key]: id };
    // The helpers every conversation needs come along with the first download.
    const ids = [id, ...VOICE_HELPER_IDS.filter((h) => view?.states[h]?.state === "missing" || view?.states[h]?.state === "failed")];
    pending.add(id);
    paint();
    for (const model of ids) {
      const hadView = view !== null;
      const n = ++seq;
      const r = await api.download(model);
      if (model === id) pending.delete(id);
      if (apply(n, r)) show(hadView);
    }
  }

  return {
    render(body: HTMLElement): void {
      cells = [];
      body.append(
        el("h1", "ob-title", "Which languages do we speak?"),
        el("p", "ob-text", "Get my voice ready now, so the first talk starts at once. You can change all of this later in Settings."),
      );
      const list = el("div", "ob-vrows");
      list.appendChild(row("stt"));
      for (const l of languages) list.appendChild(row(l));
      body.appendChild(list);
      const add = addRow();
      if (add !== null) body.appendChild(add);
      problemEl = el("p", "ob-hint ob-problem");
      problemEl.setAttribute("role", "status");
      body.appendChild(problemEl);
      hint = el("p", "ob-hint ob-vhint");
      body.appendChild(hint);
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
      if (timer !== null) clearTimer(timer);
      timer = null;
    },
    choice,
    setStored(c: StoredVoices): void {
      const before = shownIds().join();
      stored = c;
      // Only when a row's model changes: a redraw takes keyboard focus and closes an open picker.
      if (onScreen && shownIds().join() !== before) deps.redraw();
    },
    touched: () => touched,
  };
}
