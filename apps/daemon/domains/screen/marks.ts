const IDS = String.raw`s\d+(?:\s*,\s*s?\d+|[\s;–-]+s\d+)*`;
const OPEN = String.raw`[\[{｛⟦⟧⟨⟩〚〛【】]`;
const CLOSE = String.raw`(?:[\p{Pe}\p{Pf}>｝⟦⟨〚【])`;
const MARK = new RegExp(String.raw`${OPEN}+\s*${IDS}(?!\p{L})[\s,]*${CLOSE}*|[(<«]\s*${IDS}\s*[)>»]`, "gu");
const CUT_AT_THE_END = /[[{⟦]\s*s?$/;
const CUT_AT_THE_START = /^[\s,]*(?:s?\d+[\s,]*)*[}⟧⟩〛】]+/;
const BARE_AT_THE_START = new RegExp(String.raw`^\s*${IDS}(?=[\s:,.–-]+\S)`);

export interface Marked {
  text: string;
  blocks: number[][];
}

const idsIn = (mark: string): number[] => (mark.match(/\d+/g) ?? []).map(Number);

export function takeMarks(raw: string): Marked {
  const blocks = [...raw.matchAll(MARK)].map(([mark]) => idsIn(mark));
  const cut = CUT_AT_THE_END.test(raw) || CUT_AT_THE_START.test(raw);
  if (blocks.length === 0 && !cut) return { text: raw, blocks };
  const text = raw
    .replace(MARK, " ")
    .replace(CUT_AT_THE_END, "")
    .replace(CUT_AT_THE_START, "")
    .replace(/[^\S\n]{2,}/g, " ")
    .replace(/[^\S\n]+(?=[.,!?;:…])/g, "")
    .replace(/^[^\S\n]+|[^\S\n]+$/gm, "");
  return { text, blocks };
}

export function takeSpokenMarks(sentence: string, known: (id: number) => boolean): Marked {
  const bare = BARE_AT_THE_START.exec(sentence)?.[0];
  const ids = bare === undefined ? [] : idsIn(bare);
  if (bare === undefined || !ids.some(known)) return takeMarks(sentence);
  const rest = takeMarks(sentence.slice(bare.length).replace(/^[\s:,.–-]+/, ""));
  return { text: rest.text, blocks: [ids, ...rest.blocks] };
}
