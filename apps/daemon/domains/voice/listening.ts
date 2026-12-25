import { SpokenLang } from "@agentic/voice-wire";
import { identifyLang } from "./text.js";

export interface Heard {
  text: string;
  lang: string;
  away?: boolean;
}

export type ListenModels = Readonly<Partial<Record<SpokenLang, string>>>;

export async function hearAgain(first: Heard, opts: { listen: ListenModels; known: readonly SpokenLang[]; hear: (model: string, lang: SpokenLang) => Promise<Heard> }): Promise<Heard> {
  if (first.text.trim() === "" || Object.keys(opts.listen).length === 0) return first;
  const named = SpokenLang.safeParse(first.lang);
  const lang = named.success ? named.data : identifyLang(first.text, opts.known);
  const model = opts.listen[lang];
  if (model === undefined) return first;
  const second = await opts.hear(model, lang);
  return second.text.trim() === "" ? first : { text: second.text, lang: second.lang || lang };
}
