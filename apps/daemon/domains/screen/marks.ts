const MARK = /⟦\s*s\d+(?:[\s,]+s\d+)*\s*⟧/g;
const OPEN_MARK = /⟦[s\d,\s]*$/;

export interface Marked {
  text: string;
  blocks: number[][];
}

export function takeMarks(raw: string): Marked {
  const blocks = [...raw.matchAll(MARK)].map(([mark]) => (mark.match(/\d+/g) ?? []).map(Number));
  if (blocks.length === 0 && !OPEN_MARK.test(raw)) return { text: raw, blocks };
  const text = raw
    .replace(MARK, " ")
    .replace(OPEN_MARK, "")
    .replace(/[^\S\n]{2,}/g, " ")
    .replace(/[^\S\n]+(?=[.,!?;:…])/g, "")
    .replace(/^[^\S\n]+|[^\S\n]+$/gm, "");
  return { text, blocks };
}
