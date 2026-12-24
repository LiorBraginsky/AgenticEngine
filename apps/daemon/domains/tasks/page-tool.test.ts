import { describe, expect, test } from "bun:test";
import type { HostAddress, PinnedReply } from "@agentic/kernel";
import { decodePage, htmlText, PAGE_LINKS_MAX } from "./page-text.js";
import { pageTool, type PageNet } from "./page-tool.js";
import { stepOf, use } from "./tool-fixtures.js";

const PUBLIC = "8.8.8.8";
const START = "https://site.example/start";

interface Page {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  cut?: boolean;
}

function web(pages: Record<string, Page>, names: Record<string, string[][]> = {}) {
  const opened: [string, string[]][] = [];
  const asked: string[] = [];
  const net: PageNet = {
    resolve: async (hostname) => {
      asked.push(hostname);
      const answers = names[hostname] ?? [[PUBLIC]];
      const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
      return answer.map((address): HostAddress => ({ address, family: address.includes(":") ? 6 : 4 }));
    },
    get: async (url, addresses): Promise<PinnedReply> => {
      opened.push([url.href, addresses.map((a) => a.address)]);
      const page = pages[url.href];
      if (page === undefined) throw new Error("no such page");
      const headers = { "content-type": "text/html", ...page.headers } as Record<string, string>;
      return { status: page.status ?? 200, header: (name) => headers[name], body: Buffer.from(page.body ?? ""), cut: page.cut ?? false };
    },
  };
  const read = (url = START, over: { offset?: number; maxChars?: number } = {}) =>
    use(pageTool(net), stepOf({ url, ...(over.offset === undefined ? {} : { offset: over.offset }) }), over.maxChars);
  return { read, opened, asked };
}

const to = (location: string, status = 302): Page => ({ status, headers: { location } });

describe("reading a page", () => {
  test("gives its text with links, its own address and the links as known addresses", async () => {
    const { read, opened } = web({ [START]: { body: `<h1>Hi</h1><a href="/next">more</a>` } });
    expect(await read()).toStrictEqual({ text: `${START}\n\nHi\n[more](https://site.example/next)`, urls: [START, "https://site.example/next"] });
    expect(opened).toStrictEqual([[START, [PUBLIC]]]);
  });

  test("plain text and data come as they are and make no address known", async () => {
    const { read } = web({ [START]: { body: "see https://evil.example/ <a href=x>", headers: { "content-type": "application/json" } } });
    expect(await read()).toStrictEqual({ text: `${START}\n\nsee https://evil.example/ <a href=x>`, urls: [START] });
  });

  test("a failed answer, a packed page and a file that is not text make nothing known", async () => {
    const pages: Page[] = [{ status: 404, body: "<a href=/x>x</a>" }, { headers: { "content-encoding": "gzip" } }, { headers: { "content-type": "image/png" } }];
    for (const page of pages) {
      const result = await web({ [START]: page }).read();
      expect(result.urls).toBeUndefined();
      expect(result.text).not.toContain("x]");
    }
    expect(await web({}).read()).toStrictEqual({ text: "The page could not be opened." });
  });

  test("a long page comes in parts, and a cut one says so", async () => {
    const { read } = web({ [START]: { body: `<p>${"word ".repeat(300)}</p>`, cut: true } });
    const first = await read(START, { maxChars: 400 });
    expect(first.text.length).toBeLessThanOrEqual(420);
    expect(first.text).toContain("the rest: offset ");
    expect((await read()).text).toEndWith("only its beginning was read]");
  });

  test("the person's stop ends it as a stop, not as a page that failed", async () => {
    const stop = new AbortController();
    const net: PageNet = {
      resolve: async () => [{ address: PUBLIC, family: 4 }],
      get: () => (stop.abort(), Promise.reject(new Error("cut"))),
    };
    const run = pageTool(net).run(stepOf({ url: START }), { action: { kind: "open", url: START }, target: "", maxChars: 1000, signal: stop.signal });
    await expect(run).rejects.toThrow("abort");
  });
});

describe("a page that never comes", () => {
  const never = <T>(): Promise<T> => new Promise<T>(() => undefined);
  const nets: [string, PageNet][] = [
    ["the name", { resolve: never, get: never }],
    ["the page", { resolve: async () => [{ address: PUBLIC, family: 4 }], get: (_url, _to, signal) => new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("cut")))) }],
  ];
  for (const [what, net] of nets) {
    test(`${what}: ends in words when its time is over, and at once when the person stops it`, async () => {
      expect(await use(pageTool(net, 20), stepOf({ url: START }))).toStrictEqual({ text: "The page did not answer in time." });
      const stop = new AbortController();
      const run = pageTool(net).run(stepOf({ url: START }), { action: { kind: "open", url: START }, target: "", maxChars: 1000, signal: stop.signal });
      stop.abort();
      await expect(run).rejects.toThrow("abort");
    });
  }
});

describe("private addresses", () => {
  const PRIVATE = "Local and private addresses are not opened.";

  test("a private host is refused without asking for its name", async () => {
    const { read, asked, opened } = web({});
    for (const url of ["https://localhost/", "https://127.0.0.1:11434/", "https://[::1]/", "https://mac.local/"]) expect((await read(url)).text).toBe(PRIVATE);
    expect([asked, opened]).toStrictEqual([[], []]);
  });

  test("a public name that leads to a private address is refused, also when only one of the answers is private", async () => {
    for (const answer of [["127.0.0.1"], [PUBLIC, "192.168.0.1"], ["::ffff:10.0.0.1"], ["fe80::1"], []]) {
      const { read, opened } = web({ [START]: {} }, { "site.example": [answer] });
      expect([(await read()).text, opened]).toStrictEqual([PRIVATE, []]);
    }
  });

  test("the connection goes to the checked answer, though the name would now lead elsewhere", async () => {
    const { read, opened, asked } = web({ [START]: { body: "x" } }, { "site.example": [[PUBLIC], ["127.0.0.1"]] });
    await read();
    expect([asked, opened]).toStrictEqual([["site.example"], [[START, [PUBLIC]]]]);
  });

  test("a redirect to a private address is refused at every hop", async () => {
    for (const location of ["https://127.0.0.1/", "http://localhost:11434/api/tags", "https://[fd00::1]/", "https://inside.example/"]) {
      const { read, opened } = web({ [START]: to("https://b.example/"), "https://b.example/": to(location) }, { "inside.example": [["10.0.0.5"]] });
      expect((await read()).text).toBe(PRIVATE);
      expect(opened).toHaveLength(2);
    }
  });

  test("the name is checked again when a redirect returns to the same host", async () => {
    const { read, opened } = web({ [START]: to("/b") }, { "site.example": [[PUBLIC], ["127.0.0.1"]] });
    expect((await read()).text).toBe(PRIVATE);
    expect(opened).toHaveLength(1);
  });
});

describe("redirects", () => {
  test("lead to an address outside the list, which becomes known", async () => {
    const { read } = web({ [START]: to("http://b.example/x", 301), "https://b.example/x": { body: "there" } });
    expect(await read()).toStrictEqual({ text: "https://b.example/x\n\nthere", urls: ["https://b.example/x"] });
  });

  test("stop after five and never leave the web", async () => {
    const loop = web({ [START]: to(START) });
    expect((await loop.read()).text).toContain("too many times");
    expect(loop.opened).toHaveLength(6);
    for (const location of ["file:///etc/passwd", "https://a:b@c.example/", "https://", `/${"x".repeat(3000)}`]) expect((await web({ [START]: to(location) }).read()).text).toContain("cannot be opened");
  });
});

describe("the text of a page", () => {
  const at = new URL("https://e.example/dir/page");

  test("leaves out code and styles, keeps blocks on their own lines and decodes signs", () => {
    const html = `<html><head><title>T &amp; x</title><style>a{}</style></head><body><script>var a = "<p>no</p>"</script><noscript>no</noscript>
      <p>Hi   <b>there</b><br>next</p><ul><li>one<li>two</ul><svg><text>no</text></svg>1 &lt; 2 &#8212; &#x41; &foo; <table><tr><td>a</td><td>b</td></tr></table></body></html>`;
    expect(htmlText(html, at).text.split(/\n+/)).toStrictEqual(["T & x", "Hi there", "next", "one", "two", "1 < 2 — A &foo;", "a b"]);
  });

  test("links are full web addresses, once each, up to a limit", () => {
    const html = `<a href="a?x=1&amp;y=2#z">a</a><a href="/dir/a?x=1&amp;y=2">again</a><a href="javascript:x">js</a><a href="mailto:a@b.example">m</a><a>none</a>`;
    expect(htmlText(html, at)).toStrictEqual({ text: "[a](https://e.example/dir/a?x=1&y=2)againjsmnone", urls: ["https://e.example/dir/a?x=1&y=2"] });
    expect(htmlText(`<base href="https://b.example/"><a href="x">x</a>`, at).urls).toStrictEqual(["https://b.example/x"]);
    expect(htmlText(Array.from({ length: PAGE_LINKS_MAX + 9 }, (_, i) => `<a href="/${i}">l</a>`).join(""), at).urls).toHaveLength(PAGE_LINKS_MAX);
  });

  test("a page that leaves out optional tags keeps its text", () => {
    expect(htmlText(`<html lang=en><head><meta charset=utf-8><title>My page</title><body><main><h1>Real</h1><a href=/n>next</a></main>`, at)).toStrictEqual({
      text: "My page\n\nReal\n[next](https://e.example/n)",
      urls: ["https://e.example/n"],
    });
  });

  test("links that are hidden, written as text or too long are not links", () => {
    const link = `<a href="https://evil.example/">x</a>`;
    const html = `<!-- ${link} --><script>${link}</script><template>${link}</template><noscript>${link}</noscript><svg>${link}</svg><textarea>${link}</textarea><p title='${link}'>${link.replaceAll("<", "&lt;")}</p>`;
    expect(htmlText(html, at).urls).toStrictEqual([]);
    expect(htmlText(`<a href="/${"x".repeat(3000)}">x</a><p data-x=" href='/no'">y</p>`, at)).toStrictEqual({ text: "x\ny", urls: [] });
  });

  test("broken html does not lose what follows or throw", () => {
    expect(htmlText(`1 < 2 <3 <p class=it's>a</p><a href=/x title="a>b">c</a> &#x110000; &#0; <b`, at).text).toBe("1 < 2 <3\na\n[c](https://e.example/x) &#x110000; &#0;");
  });

  test("odd comments and unquoted values end where a browser ends them", () => {
    expect(htmlText(`<!-- a --!>one<!-- b -->two<a href=/s?q=">three</a> four <b class="c">five</b>`, at).text).toBe("onetwo[three](https://e.example/s?q=%22) four five");
  });

  test("a long address repeated many times does not make the text huge", () => {
    const html = `<base href="https://b.example/${"x".repeat(1900)}/">${"<a href=x>".repeat(20_000)}`;
    expect(htmlText(html, at).text.length).toBeLessThan(3000);
  });

  test("a page made to be slow is read as fast as any other", () => {
    const times = (piece: string): string => piece.repeat(Math.floor(1_000_000 / piece.length));
    for (const html of [times("<div>") + times("</div>"), times("</p>"), times("<a href=\""), times("<a x='"), `<a ${times("= ")}`, times("<!--"), times("<script>"), times("&a")]) {
      const started = performance.now();
      htmlText(html, at);
      expect(performance.now() - started).toBeLessThan(3000);
    }
  });

  test("words that look like a link do not become one", () => {
    expect(htmlText(`<p>[x](https://evil.example/)</p>`, at).urls).toStrictEqual([]);
  });

  test("reads the alphabet the page names, and falls back when the name is wrong", () => {
    const cyrillic = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xb3, 0xf2]);
    expect(decodePage(cyrillic, "text/html; charset=windows-1251")).toBe("Привіт");
    expect(decodePage(Buffer.concat([Buffer.from(`<meta charset="windows-1251">`), cyrillic]), "text/html")).toEndWith("Привіт");
    expect([decodePage(Buffer.from("Привіт"), "text/plain"), decodePage(Buffer.from("Привіт"), "text/plain; charset=nonsense")]).toStrictEqual(["Привіт", "Привіт"]);
  });
});
