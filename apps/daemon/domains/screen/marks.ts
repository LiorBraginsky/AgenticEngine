const SPECIAL = String.raw`⟦⟧⟨⟩⟪⟫〚〛【】《》「」`;
const BRACKETS = String.raw`{}｛｝\[\]()<>«»${SPECIAL}`;
const CLOSE = String.raw`(?:(?:\\?[\p{Pe}\p{Pf}>｝])+|[⟦⟨⟪〚【])`;
const WRAP = "\\*{1,3}|_{1,3}|`";
const ALSO = String.raw`(?:[^\d\n${BRACKETS}]{1,6}\d+)*`;
const IDS = String.raw`s\d+(?:\s*,\s*s?\d+|[\s;–-]+s\d+)*(?!\p{L})`;
const REST = String.raw`[^\p{L}\d\n${BRACKETS}]{0,3}`;
const START = String.raw`(?<![{｛⟦⟨⟪〚【《「])`;
const CLOSED = String.raw`${START}(?:[{｛]+[^\d\n${BRACKETS}]{0,5}|[${SPECIAL}]+[^\d\n${BRACKETS}]{0,4}s)\d+${ALSO}${REST}${CLOSE}`;
const UNCLOSED = String.raw`${START}[{｛${SPECIAL}]+\s*${IDS}`;
const PLAIN = String.raw`(?<![\p{L}\p{N}_)\]])[\[(<«]\s*${IDS}\s*[\])>»]+`;
const CUT = String.raw`(?:[{｛]\s*s|[⟦⟨⟪〚【《「]\s*s?)$`;
const BARE = String.raw`(?<=^\s*|\n\s*|[.!?…]\s+)${IDS}[:,.–-]*(?=\s+\S)`;
const CODE = "```[\\s\\S]*?(?:```|$)|`[^`\\n]*`";

const ANY = new RegExp(String.raw`(${WRAP})(?:(?<wrapped>${CLOSED})|(?<wrappedPlain>${PLAIN}))\1|${CODE}|(?<closed>${CLOSED}|${UNCLOSED})|(?<plain>${PLAIN})|(?<cut>${CUT})`, "giu");
const SAID = new RegExp(`${CODE}|(?<bare>${BARE})`, "gu");
const SETTLED = /([^\S\n]*)\uE000([\d,]+)\uE001([^\S\n]*)([:,.;–-]+(?=\s|$))?([^\S\n]*)/g;
const LISTED = /^[{｛]\s*\d+(?:\s*,\s*\d+)*\s*[}｝]$/;
const OPENS = /(?:^|[\n.!?…:])[\s*•>-]*$/;

export interface Marked {
  text: string;
  blocks: number[][];
}

export type Known = ReadonlySet<number>;

const idsIn = (mark: string): number[] => (mark.match(/\d+/g) ?? []).map(Number);
const settled = (ids: readonly number[]): string => (ids.length === 0 ? "" : `\uE000${ids.join()}\uE001`);

export function settleMarks(raw: string, known?: Known): string {
  const isKnown = (mark: string): boolean => idsIn(mark).some((id) => known?.has(id));
  const marked = raw.replace(/[\uE000\uE001]/g, "").replace(ANY, (all: string, ...rest: unknown[]) => {
    const { wrapped, wrappedPlain, closed, plain, cut } = rest.at(-1) as Record<string, string | undefined>;
    const at = rest.at(-3) as number;
    const mark = wrapped ?? closed;
    const taken = mark === undefined ? isKnown(wrappedPlain ?? plain ?? "") : /^[{｛]/.test(mark) ? known !== undefined && (/s\d/i.test(mark) || (LISTED.test(mark) && OPENS.test(raw.slice(Math.max(0, at - 20), at)) && isKnown(mark))) : true;
    if (cut !== undefined) return known || !/^[{｛]/.test(cut) ? "" : all;
    if (!taken) return all;
    return (/[.!?…]/.test(raw[at - 1] ?? "") ? " " : "") + settled(idsIn(all));
  });
  return known ? marked.replace(SAID, (all: string, ...rest: unknown[]) => ((rest.at(-1) as { bare?: string }).bare !== undefined && isKnown(all) ? settled(idsIn(all)) : all)) : marked;
}

export function liftMarks(text: string): Marked {
  const blocks: number[][] = [];
  let out = "";
  let from = 0;
  for (const found of text.matchAll(SETTLED)) {
    const [all, lead = "", ids = "", gap = "", stop = "", after = ""] = found;
    blocks.push(idsIn(ids));
    out += text.slice(from, found.index);
    from = found.index + all.length;
    const next = text[from] ?? "\n";
    if (out === "" || out.endsWith("\n")) out += lead;
    else if (OPENS.test(out.slice(-20))) out += next === "\n" || /\s$/.test(out) ? "" : " ";
    else if (stop !== "") out += stop + (next === "\n" ? "" : after);
    else out += /[\n.,!?;:…]/.test(next) || lead + gap === "" || /\s$/.test(out) ? "" : " ";
  }
  return { text: out + text.slice(from), blocks };
}

export const takeMarks = (raw: string, known?: Known): Marked => liftMarks(settleMarks(raw, known));
