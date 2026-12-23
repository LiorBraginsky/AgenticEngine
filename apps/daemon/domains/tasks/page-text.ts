import { pageAddress } from "./addresses.js";

export const PAGE_LINKS_MAX = 300;

const SKIPPED = "script,style,noscript,template,svg,iframe,object,head > :not(title)";
const BLOCKS = "p,div,section,article,header,footer,nav,main,aside,ul,ol,li,table,tr,blockquote,pre,h1,h2,h3,h4,h5,h6,br,hr,title,dt,dd,form,figure";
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
  return raw.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]+));/gi, (whole, hex?: string, decimal?: string, name?: string) => {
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

export function htmlText(html: string, address: URL): PageText {
  let text = "";
  let skipping = 0;
  let base = address;
  const links: (string | undefined)[] = [];
  const urls = new Set<string>();

  new HTMLRewriter()
    .on(SKIPPED, {
      element(el) {
        if (el.selfClosing || !el.canHaveContent) return;
        skipping++;
        el.onEndTag(() => void skipping--);
      },
    })
    .on("base[href]", {
      element(el) {
        base = linkTo(el.getAttribute("href"), address) ?? base;
      },
    })
    .on(BLOCKS, {
      element(el) {
        text += "\n";
        if (el.canHaveContent && !el.selfClosing) el.onEndTag(() => void (text += "\n"));
      },
    })
    .on("td,th", {
      element() {
        text += " ";
      },
    })
    .on("a[href]", {
      element(el) {
        if (skipping > 0) return;
        const link = linkTo(el.getAttribute("href"), base);
        const known = link !== undefined && (urls.has(link.href) || urls.size < PAGE_LINKS_MAX);
        if (known) urls.add(link.href);
        links.push(known ? link.href : undefined);
        if (known) text += "[";
        el.onEndTag(() => {
          const href = links.pop();
          if (href !== undefined) text += `](${href})`;
        });
      },
    })
    .onDocument({
      text(chunk) {
        if (skipping === 0) text += chunk.text;
      },
    })
    .transform(html);

  const lines = decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim());
  return { text: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), urls: [...urls] };
}

function linkTo(href: string | null, base: URL): URL | undefined {
  try {
    return pageAddress(new URL(decodeEntities(href ?? ""), base).href);
  } catch {
    return undefined;
  }
}
