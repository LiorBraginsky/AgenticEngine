import { blank, CONTROLS, DESIGN_ROOT, lineAt, setsTokens, short, TOKEN, type DesignFinding, type DesignKind } from "./design-kinds.js";

const RAW_COLOUR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*(?:[-+]?[\d.]|none\b)|(?<![\w-])color\(\s*(?!from\b)[a-z]/gi;
const COLOUR_NAMES = `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate
coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred
darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen
fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue
lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue
lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise
mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred
papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue
slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen`.split(/\s+/);
const NAMED_COLOUR = new RegExp(`(?<![\\w-])(?:${COLOUR_NAMES.join("|")})(?![\\w(-])`, "gi");
const TAKES_FREE_NAMES = /^(?:grid|animation|font|content|will-change|counter)|-name$/i;

const amount = (units: string): RegExp => new RegExp(`(?<![\\w.-])[-+]?((?:\\d*\\.)?\\d+)(?:${units})(?![\\w%-])`, "gi");
const LENGTH = amount("px|r?em|pt|pc|in|cm|mm|q|r?ch|r?ex|r?lh|[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max)");
const TIME = amount("m?s");
const RELATIVE_SIZE = /%|(?<![\w-])(?:x{1,2}-small|x{1,3}-large|small|medium|large|smaller|larger)(?![\w-])/i;
const RING = /^(?:inset\s+)?(?:0(?:px)?\s+){3}[\d.]+px\s+var\(.*\)(?:\s+inset)?$/is;

const CSS_FUNCTION = /(?:gradient|color-mix|light-dark|drop-shadow|var)\(/i;
const CSS_DECLARATION = /(?:^|[;\s])(?:--[\w-]+|(?:[\w-]+-)?(?:color|shadow)|background(?:-image)?|border(?:-\w+)*|outline|fill|stroke|filter)\s*:/;
const CSS_WORD = /^(?:#[\da-f]+|[-+]?[\d.]+(?:%|[a-z]+)?|rgba?|hsla?|solid|dashed|dotted|double|inset|none|transparent|currentcolor|!important|)$/i;

const has = (measure: RegExp, value: string): boolean => [...value.matchAll(measure)].some((m) => Number(m[1]) !== 0);
const withoutLineHeight = (property: string, value: string): string => (property === "font" ? value.replace(/\/\s*[\w.%-]*(?:\((?:[^()]|\([^()]*\))*\))?/g, " ") : value);
const withoutVarNames = (value: string): string => value.replace(/var\(\s*--[\w-]+\s*,?/gi, "(");

export function rawColours(value: string): number[] {
  return [...value.matchAll(RAW_COLOUR)].map((m) => m.index);
}

export function coloursInText(text: string): number[] {
  const onlyCss = /[a-z]/i.test(text) && text.split(/[\s,;/()[\]"']+/).every((word) => CSS_WORD.test(word));
  const hexCounts = onlyCss || /^\s*#[\da-f]+\s*$/i.test(text) || CSS_FUNCTION.test(text) || CSS_DECLARATION.test(text);
  return rawColours(text).filter((index) => hexCounts || text[index] !== "#");
}

export const hasRawAmount = (value: string): boolean => has(LENGTH, withoutVarNames(value)) || has(TIME, withoutVarNames(value));

export function namedColours(value: string): number[] {
  return [...value.matchAll(NAMED_COLOUR)].map((m) => m.index);
}

function splitOutside(text: string, separator: RegExp): string[] {
  const parts = [""];
  let depth = 0;
  for (const char of text) {
    if (char === "(" || char === "[") depth += 1;
    if (char === ")" || char === "]") depth -= 1;
    if (depth === 0 && separator.test(char)) parts.push("");
    else parts.push((parts.pop() ?? "") + char);
  }
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

function selectsControl(selector: string): boolean {
  return splitOutside(selector, /,/).some((one) => {
    const last = splitOutside(one, /[\s>+~]/).at(-1) ?? "";
    if (CONTROLS.has(/^[a-z]+/i.exec(last)?.[0].toLowerCase() ?? "")) return true;
    return [...last.matchAll(/:(?:is|where)\(((?:[^()]|\([^()]*\))*)\)/gi)].some((m) => selectsControl(m[1] ?? ""));
  });
}

const selectsPart = (selector: string): boolean => /\.(?:ds|dd)(?=-|\b)|\[\s*class\s*[~|^$*]?=\s*["']?[^"'\]]*\b(?:ds|dd)(?:-|\b)/i.test(selector);

interface Declaration {
  property: string;
  value: string;
  at: number;
  valueAt: number;
}

type Sized = Extract<DesignKind, "text size" | "radius" | "shadow" | "motion">;

function sizedLook(property: string): Sized | null {
  if (/^font(?:-size|-family)?$/.test(property)) return "text size";
  if (/^border(?:-\w+){0,2}-radius$/.test(property)) return "radius";
  if (/^(?:box-shadow|text-shadow|filter|backdrop-filter)$/.test(property)) return "shadow";
  return /^(?:transition|animation)(?:-duration)?$/.test(property) ? "motion" : null;
}

function rawLook(property: string, value: string): Sized | null {
  const look = sizedLook(property);
  const raw = withoutVarNames(value);
  const sized = withoutLineHeight(property, raw);
  const found = ((): boolean => {
    if (look === "motion") return has(TIME, raw);
    if (look === "radius") return has(LENGTH, raw);
    if (property === "font-family") return raw.replace(/!important|\b(?:inherit|initial|unset|revert)\b|[(),\s]/gi, "") !== "";
    if (look === "text size") return has(LENGTH, sized) || RELATIVE_SIZE.test(sized);
    if (property.endsWith("filter")) return /drop-shadow\(/i.test(raw) && has(LENGTH, raw.slice(raw.search(/drop-shadow\(/i)));
    return look === "shadow" && splitOutside(value, /,/).some((layer) => !RING.test(layer) && has(LENGTH, withoutVarNames(layer)));
  })();
  return found ? look : null;
}

const variable = (name: string): RegExp => new RegExp(`var\\(\\s*${name}\\s*(?:,[^()]*)?\\)`, "g");

function hidesSize(hidden: Declaration, all: readonly Declaration[]): boolean {
  const use = variable(hidden.property);
  const users = all.filter((d) => d !== hidden && d.value.search(use) >= 0);
  const isLook = users.some((d) => !/calc\(/i.test(d.value) && rawLook(d.property, d.value) === null && rawLook(d.property, d.value.replace(use, hidden.value)) !== null);
  const aliases = users.filter((d) => d.property.startsWith("--") && d.value.replace(use, "").trim() === "");
  return isLook || aliases.some((d) => hidesSize({ ...d, value: hidden.value }, all.filter((other) => other !== hidden)));
}

function takesUnknownSize({ property, value }: Declaration, all: readonly Declaration[]): boolean {
  const look = sizedLook(property);
  if (look === null || property.endsWith("filter")) return false;
  const places = look === "shadow" ? splitOutside(value, /,/).filter((layer) => /^var\([^()]*\)$/.test(layer)) : [withoutLineHeight(property, value)];
  const names = places.flatMap((place) => [...place.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1] ?? ""));
  return names.some((name) => !TOKEN.test(name) && !all.some((d) => d.property === name));
}

function declarations(text: string): Declaration[] {
  return [...text.matchAll(/(?<=[{};]\s*)([\w-]+)\s*:\s*([^;{}]+)(?=[;}])/g)].map((m) => {
    const [whole, name = "", value = ""] = m;
    const property = name.startsWith("--") ? name : name.toLowerCase().replace(/^-(?:webkit|moz)-/, "");
    return { property, value: value.trim(), at: m.index, valueAt: m.index + whole.length - value.length };
  });
}

export function themeFindings(path: string, source: string): DesignFinding[] {
  const text = source.replace(/\/\*[\s\S]*?\*\/|url\((?:"[^"]*"|'[^']*'|[^)]*)\)/gi, blank);
  return declarations(text)
    .filter((d) => !TOKEN.test(d.property) && d.property !== "color-scheme")
    .map((d) => ({ path, kind: "stray css", line: lineAt(text, d.at), what: short(`${d.property}: ${d.value}`) }));
}

export function cssFindings(path: string, source: string): DesignFinding[] {
  const text = source.replace(/\/\*[\s\S]*?\*\/|url\((?:"[^"]*"|'[^']*'|[^)]*)\)/gi, blank);
  const unquoted = text.replace(/"[^"\n]*"|'[^'\n]*'/g, (quoted) => `"${"_".repeat(quoted.length - 2)}"`);
  const out: DesignFinding[] = [];
  const add = (kind: DesignKind, index: number, what: string): void => void out.push({ path, kind, line: lineAt(text, index), what: short(what) });

  for (const m of unquoted.matchAll(/[^{};]+(?=\{)/g)) {
    const selector = text.slice(m.index, m.index + m[0].length);
    if (selector.trim().startsWith("@") || path.startsWith(DESIGN_ROOT)) continue;
    const start = m.index + (selector.length - selector.trimStart().length);
    if (selectsPart(selector)) add("part of ui", start, selector);
    if (selectsControl(selector)) add("control", start, selector);
  }
  const all = declarations(unquoted);
  for (const declaration of all) {
    const { property, value, at, valueAt } = declaration;
    const what = `${property}: ${text.slice(valueAt, valueAt + value.length)}`;
    if (!/^mask(?:-|$)/.test(property)) {
      const names = TAKES_FREE_NAMES.test(property) ? [] : namedColours(value);
      for (const index of [...rawColours(value), ...names]) add("colour", valueAt + index, what);
    }
    if (TOKEN.test(property) && !setsTokens(path)) add("token", at, what);
    else if (property.startsWith("--") && hidesSize(declaration, all)) add("hidden size", at, what);
    const look = rawLook(property, value);
    if (look !== null) add(look, at, what);
    else if (takesUnknownSize(declaration, all)) add("hidden size", at, what);
  }
  return out;
}
