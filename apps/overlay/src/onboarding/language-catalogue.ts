import type { VoiceLanguage, VoiceModel } from "../settings/types.js";
import { button, icon } from "../ui/ds.js";
import { LANGUAGE_PACKS } from "./language.js";
import { madeFor } from "@agentic/contracts";
import { isForOthers, tunedCount, type RowKey } from "./model-rank.js";

export interface CatalogueOptions {
  key: RowKey;
  languages: readonly VoiceLanguage[];
  options: readonly VoiceModel[];
  current: string;
  recommended: string | undefined;
  sizeOf(m: VoiceModel): string;
  stateText(id: string): string;
  onPick(id: string): void;
  onBack(): void;
}

interface Section {
  title: string;
  models: VoiceModel[];
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const names = (languages: readonly VoiceLanguage[]): string => languages.map((l) => LANGUAGE_PACKS[l].name).join(" + ");

export function catalogueSections(o: Pick<CatalogueOptions, "key" | "languages" | "options">): Section[] {
  const { key, languages, options } = o;
  const split = (title: string, fits: (m: VoiceModel) => boolean, restTitle: string): Section[] =>
    [
      { title, models: options.filter(fits) },
      { title: restTitle, models: options.filter((m) => !fits(m)) },
    ].filter((s) => s.models.length > 0);
  if (key === "stt") return split(`Best for ${names(languages)}`, (m) => languages.every((l) => m.languages.includes(l)) && !isForOthers(m, languages), "Other models");
  return split(`Made for ${LANGUAGE_PACKS[key].name}`, (m) => madeFor(m, key), "Speak any language");
}

function meta(m: VoiceModel, o: CatalogueOptions): string {
  const tuned = (m.tunedFor ?? []).filter((l) => o.languages.includes(l));
  const fit = o.key === "stt" && tunedCount(m, o.languages) > 0 ? `Tuned for ${names(tuned)}` : "";
  return [fit, o.sizeOf(m), o.stateText(m.id), m.id === o.current ? "in use now" : ""].filter((x) => x !== "").join(" · ");
}

export function renderCatalogue(body: HTMLElement, o: CatalogueOptions): void {
  const back = button("Languages", { kind: "plain", icon: "back", onClick: o.onBack });
  back.classList.add("ob-catback");
  const search = el("input", "ob-search");
  search.type = "search";
  search.placeholder = "Search models";
  search.setAttribute("aria-label", "Search models");
  const list = el("div", "ob-cat");
  const paint = (): void => {
    const q = search.value.trim().toLowerCase();
    const shown = o.options.filter((m) => q === "" || m.label.toLowerCase().includes(q));
    const kids: HTMLElement[] = [];
    for (const s of catalogueSections({ key: o.key, languages: o.languages, options: shown })) {
      const group = el("div", "ob-vrows");
      group.setAttribute("role", "radiogroup");
      group.setAttribute("aria-label", s.title);
      for (const m of s.models) {
        const item = el("button", "ob-catrow");
        item.type = "button";
        item.dataset["model"] = m.id;
        item.setAttribute("role", "radio");
        item.setAttribute("aria-checked", String(m.id === o.current));
        const mark = el("span", "ob-catmark");
        if (m.id === o.current) mark.appendChild(icon("check", 11));
        const text = el("span", "ob-tile-text");
        const name = el("span", "ob-mode-name", m.label);
        if (m.id === o.recommended) name.append(" ", el("span", "em-badge", "Recommended"));
        text.append(name, el("span", "ob-mode-blurb", meta(m, o)));
        item.append(mark, text);
        item.addEventListener("click", () => o.onPick(m.id));
        group.appendChild(item);
      }
      kids.push(el("h2", "ob-cathead", s.title), group);
    }
    if (kids.length === 0) kids.push(el("p", "ob-hint", "No model with that name."));
    list.replaceChildren(...kids);
  };
  search.addEventListener("input", paint);
  body.append(
    back,
    el("h1", "ob-title", o.key === "stt" ? "Listening model" : `Voice for ${LANGUAGE_PACKS[o.key].name}`),
    el("p", "ob-text", o.key === "stt"
      ? "One model hears everything you say. The best fits for your languages are first."
      : "The voices made for this language are first."),
    search,
    list,
  );
  paint();
}
