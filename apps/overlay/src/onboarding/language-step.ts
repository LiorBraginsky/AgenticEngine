import { DEFAULT_STT, recommendedVoice, type VoiceChoices } from "@agentic/contracts";
import { VOICE_LANGUAGES, type VoiceLanguage, type VoiceModelsView } from "../settings/types.js";
import { tableLanguages } from "../settings/voice/choices.js";
import { icon } from "../ui/ds.js";
import { byEnglishName, DEFAULT_LANGUAGE, formatSize, LANGUAGE_PACKS } from "./language.js";
import { chosenModels, withLanguages, type VoiceChoice } from "./voice-choice.js";
import { isGone } from "../settings/voice/load.js";
import { allHere, sizeMb } from "./voice-load.js";
import { band, el, row } from "./voice-rows.js";

export interface LanguageStepDeps {
  view(): VoiceModelsView | null;
  redraw(focus?: string): void;
  onResize(): void;
}

export interface LanguageStep {
  render(body: HTMLElement, orb: HTMLElement): void;
  update(): void;
  choice(): VoiceChoice;
  voice(): VoiceChoices;
  models(): string[];
  setStored(stored: VoiceChoices): void;
  touched(): boolean;
}

const FRESH: VoiceChoices = { stt: DEFAULT_STT, tts: { default: recommendedVoice(DEFAULT_LANGUAGE), languages: {} } };
const ADD = "Add a language";
const FIND = "Find a language";

export function createLanguageStep(deps: LanguageStepDeps): LanguageStep {
  const added = new Set<VoiceLanguage>();
  const removed = new Set<VoiceLanguage>();
  let stored = FRESH;
  let adding = false;
  let search = "";
  let touched = false;
  let note: HTMLElement | undefined;

  const choice = (): VoiceChoice => ({ add: [...added], remove: [...removed] });
  const voice = (): VoiceChoices => withLanguages(stored, choice());
  const models = (): string[] => [...chosenModels(voice()), ...(deps.view()?.helpers ?? []).map((x) => x.id)];

  function add(l: VoiceLanguage): void {
    removed.delete(l);
    added.add(l);
    touched = true;
    close();
  }

  function remove(l: VoiceLanguage): void {
    added.delete(l);
    removed.add(l);
    touched = true;
    deps.redraw(".ob-add");
  }

  function close(): void {
    adding = false;
    search = "";
    deps.redraw(".ob-add");
  }

  function noteText(): string {
    const view = deps.view();
    if (view?.canDownload === false) return "Voice models download on macOS only.";
    if (view !== null && allHere(view, models())) return "My voice for these languages is already on this Mac.";
    const mb = view === null ? 0 : models().filter((id) => view.states[id]?.state !== "installed" && !isGone(view, id)).reduce((sum, id) => sum + sizeMb(view, id), 0);
    return `I set up the voice myself: ${mb > 0 ? `${formatSize(mb)}, ` : ""}free, stays on this Mac. It downloads while you go on.`;
  }

  function update(): void {
    if (note?.isConnected !== true || note.textContent === noteText()) return;
    note.textContent = noteText();
    deps.onResize();
  }

  function languageRow(l: VoiceLanguage): HTMLElement {
    const { english } = LANGUAGE_PACKS[l];
    const line = row(english);
    line.dataset["language"] = l;
    if (l === DEFAULT_LANGUAGE) return line;
    const x = el("button", "ob-remove");
    x.type = "button";
    x.appendChild(icon("x", 13));
    x.setAttribute("aria-label", `Remove ${english}`);
    x.addEventListener("click", () => remove(l));
    line.append(x);
    return line;
  }

  function addButton(): HTMLElement {
    const b = el("button", "ob-row ob-add");
    b.type = "button";
    b.append(icon("plus", 14), ADD);
    b.addEventListener("click", () => {
      adding = true;
      deps.redraw(".ob-langsearch");
    });
    return b;
  }

  function finder(addable: readonly VoiceLanguage[]): HTMLElement {
    const box = el("div", "ob-find");
    const field = el("input", "ob-search ob-langsearch");
    field.type = "search";
    field.placeholder = FIND;
    field.setAttribute("aria-label", FIND);
    field.value = search;
    const list = el("div", "ob-langlist");
    const none = el("p", "ob-hint", "No voice for that language yet.");
    none.setAttribute("role", "status");
    const items = byEnglishName(addable).map((l) => {
      const { name, english } = LANGUAGE_PACKS[l];
      const b = el("button", "ob-addlang");
      b.type = "button";
      b.dataset["language"] = l;
      const own = el("span", "ob-row-end", english === name ? "" : name);
      own.lang = l;
      b.append(el("span", "ob-row-name", english), own);
      b.addEventListener("click", () => add(l));
      list.append(b);
      return { l, b, words: `${english} ${name}`.toLowerCase() };
    });
    const filter = (): void => {
      const q = search.trim().toLowerCase();
      for (const { b, words } of items) b.hidden = !words.includes(q);
      none.hidden = items.some(({ b }) => !b.hidden);
      list.hidden = !none.hidden;
    };
    field.addEventListener("input", () => {
      search = field.value;
      filter();
      deps.onResize();
    });
    box.addEventListener("keydown", (e) => {
      const first = items.find(({ b }) => !b.hidden);
      if (e.key === "Escape") close();
      else if (e.key === "Enter" && !e.isComposing && e.target === field && search.trim() !== "" && first !== undefined) add(first.l);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    filter();
    box.append(field, list, none);
    return box;
  }

  return {
    render(body, orb) {
      const shown = tableLanguages(voice());
      const addable = VOICE_LANGUAGES.filter((l) => !shown.includes(l));
      body.append(band(orb, "Which languages do we speak?", "I listen for these and answer aloud in them."), ...shown.map(languageRow));
      note = undefined;
      if (adding) {
        body.append(finder(addable));
        return;
      }
      note = el("p", "ob-row ob-note", noteText());
      body.append(...(addable.length > 0 ? [addButton()] : []), note);
    },
    update,
    choice,
    voice,
    models,
    setStored(v) {
      stored = v;
    },
    touched: () => touched,
  };
}
