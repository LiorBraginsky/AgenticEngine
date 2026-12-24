import { pageAddress } from "./addresses.js";

export const PAGE_LINKS_MAX = 300;

const ADDRESS_CHARS_MAX = 2000;
const HIDDEN = new Set(["script", "style", "noscript", "template", "svg", "iframe", "object", "noembed", "noframes"]);
const ONLY_TEXT = new Set(["title", "textarea", "xmp"]);
const CELLS = new Set(["td", "th"]);
const BLOCKS = new Set(
  ("address article aside blockquote body br dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 " +
    "head header hr li main nav ol option p pre section table textarea title tr ul").split(" "),
);
const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  euro: "€",
  pound: "£",
  deg: "°",
  times: "×",
};

function decodeEntities(raw: string): string {
  return raw.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi, (whole, hex?: string, decimal?: string, name?: string) => {
    if (name !== undefined) return NAMED[name] ?? whole;
    const code = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const CHARSET = /charset\s*=\s*["']?([\w-]+)/i;

export function decodePage(body: Uint8Array, contentType: string): string {
  const start = new TextDecoder("latin1").decode(body.subarray(0, 2048));
  const label = CHARSET.exec(contentType)?.[1] ?? (contentType.includes("html") ? CHARSET.exec(start)?.[1] : undefined) ?? "utf-8";
  try {
    return new TextDecoder(label as ConstructorParameters<typeof TextDecoder>[0]).decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}

export interface PageText {
  text: string;
  urls: string[];
}

interface Tag {
  name: string;
  closing: boolean;
  attributes: string;
  end: number;
}

function tagAt(html: string, start: number): Tag | undefined {
  const closing = html[start + 1] === "/";
  const from = start + (closing ? 2 : 1);
  if (!/[a-z]/i.test(html[from] ?? "")) return undefined;
  let inside: "name" | "value starts" | "value" | '"' | "'" = "name";
  let at = from;
  for (; at < html.length; at++) {
    const c = html[at]!;
    if (inside === '"' || inside === "'") {
      if (c === inside) inside = "name";
    } else if (c === ">") break;
    else if (inside === "name") {
      if (c === "=") inside = "value starts";
    } else if (c.trim() === "") {
      if (inside === "value") inside = "name";
    } else if (inside === "value starts") inside = c === '"' || c === "'" ? c : "value";
  }
  const [name = ""] = /^[^\s/>]+/.exec(html.slice(from, Math.min(at, from + 40))) ?? [];
  return { name: name.toLowerCase(), closing, attributes: html.slice(from + name.length, at), end: at + 1 };
}

function hrefOf(attributes: string): string | undefined {
  for (const [, name, double, single, bare] of attributes.matchAll(/([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S*)))?/g)) {
    if (name?.toLowerCase() === "href") return double ?? single ?? bare;
  }
  return undefined;
}

function closingOf(html: string, name: string, from: number): number {
  const closing = new RegExp(`</${name}(?=[\\s/>])`, "gi");
  closing.lastIndex = from;
  return closing.exec(html)?.index ?? html.length;
}

export function htmlText(html: string, address: URL): PageText {
  const out: string[] = [];
  const urls = new Set<string>();
  let base = address;
  let link: string | undefined;
  const closeLink = (): void => {
    if (link !== undefined) out.push(`](${link})`);
    link = undefined;
  };

  for (let at = 0; at < html.length; ) {
    const next = html.indexOf("<", at);
    if (next === -1) {
      out.push(decodeEntities(html.slice(at)));
      break;
    }
    out.push(decodeEntities(html.slice(at, next)));
    if (html[next + 1] === "!" || html[next + 1] === "?") {
      const closing = html.startsWith("<!--", next) ? /--!?>/g : />/g;
      closing.lastIndex = next + 2;
      at = closing.exec(html) === null ? html.length : closing.lastIndex;
      continue;
    }
    const tag = tagAt(html, next);
    if (tag === undefined) {
      out.push("<");
      at = next + 1;
      continue;
    }
    at = tag.end;
    if (BLOCKS.has(tag.name)) out.push("\n");
    else if (CELLS.has(tag.name)) out.push(" ");
    if (tag.name === "a") {
      closeLink();
      const to = tag.closing ? undefined : linkTo(hrefOf(tag.attributes), base)?.href;
      if (to !== undefined && !urls.has(to) && urls.size < PAGE_LINKS_MAX) {
        urls.add(to);
        link = to;
        out.push("[");
      }
    } else if (tag.name === "base" && !tag.closing) {
      base = linkTo(hrefOf(tag.attributes), address) ?? base;
    }
    const hidden = HIDDEN.has(tag.name);
    if (tag.closing || !(hidden || ONLY_TEXT.has(tag.name)) || (tag.name === "svg" && tag.attributes.endsWith("/"))) continue;
    const end = closingOf(html, tag.name, at);
    if (!hidden) out.push(decodeEntities(html.slice(at, end)));
    at = end;
  }
  closeLink();

  const lines = out
    .join("")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim());
  return { text: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), urls: [...urls] };
}

export function linkTo(href: string | undefined, base: URL): URL | undefined {
  if (href === undefined || href.length > ADDRESS_CHARS_MAX) return undefined;
  try {
    const url = pageAddress(new URL(decodeEntities(href), base).href);
    return url !== undefined && url.href.length <= ADDRESS_CHARS_MAX ? url : undefined;
  } catch {
    return undefined;
  }
}
