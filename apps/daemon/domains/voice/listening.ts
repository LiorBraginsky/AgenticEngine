import { SpokenLang } from "@agentic/voice-wire";
import { identifyLang, isWholePhrase, joinText } from "./text.js";

export interface Heard {
  text: string;
  lang: string;
  foreign?: SpokenLang | undefined;
}

export interface ListenOptions {
  caption?: boolean;
  lang?: SpokenLang;
  offered?: readonly SpokenLang[];
}

export type ListenModels = Readonly<Partial<Record<SpokenLang, string>>>;

export async function hearAgain(first: Heard, opts: { listen: ListenModels; known: readonly SpokenLang[]; hear: (model: string, lang: SpokenLang) => Promise<Heard> }): Promise<Heard> {
  if (first.text.trim() === "" || Object.keys(opts.listen).length === 0) return first;
  const named = SpokenLang.safeParse(first.lang);
  const lang = named.success ? named.data : identifyLang(first.text, opts.known);
  const model = opts.listen[lang];
  if (model === undefined) return first;
  const second = await opts.hear(model, lang);
  return second.text.trim() === "" ? first : { text: second.text, lang: second.lang || lang, foreign: first.foreign ?? second.foreign };
}

export function foreignByText(heard: Heard, added: readonly SpokenLang[]): Heard {
  if (heard.foreign !== undefined || SpokenLang.safeParse(heard.lang).success || heard.text.trim() === "" || added.length === 0) return heard;
  const lang = identifyLang(heard.text, added);
  return added.includes(lang) ? heard : { ...heard, foreign: lang };
}

export function asOnePhrase(parts: readonly Heard[]): Heard {
  const said = parts.filter((p) => p.text.trim() !== "");
  const whole = said.filter((p) => isWholePhrase(p.text));
  const [first, ...others] = whole.length > 0 ? whole : said;
  const last = parts.at(-1);
  return {
    text: joinText(...parts.map((p) => p.text.trim())),
    lang: last === undefined || last.text.trim() === "" ? "" : last.lang,
    foreign: others.every((p) => p.foreign === first?.foreign) ? first?.foreign : undefined,
  };
}
