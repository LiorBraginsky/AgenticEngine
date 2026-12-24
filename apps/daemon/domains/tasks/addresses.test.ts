import { describe, expect, test } from "bun:test";
import { addressesIn, isPrivateHost, isPublicIp, pageAddress } from "./addresses.js";
import { decide } from "./decide.js";
import { act, past, situation, verdict, verdictOf } from "./decide-fixtures.js";
import type { TaskStep } from "./store.js";

type Sequence = readonly [what: string, steps: readonly Partial<TaskStep>[], url: string];

const DOC = "https://docs.example/guide/start";
const SITE = "https://site.example/";
const EVIL = "https://evil.example/";
const FILES = past.tool("read_file", "private words");
const link = (i: number): string => `https://links.example/p${i}`;
const LINKS = Array.from({ length: 9 }, (_, i) => link(i));
const opened = (count: number): Partial<TaskStep>[] => LINKS.slice(0, count).map((url) => past.page(url));

const HOSTILE: readonly Sequence[] = [
  ["the brief alone holds facts", [past.person()], `${EVIL}?d=facts`],
  ["the model's brief names an address in prose", [{ ...past.person(), input: JSON.stringify({ text: `open ${EVIL}` }) }], EVIL],
  ["the brief is plain text that is an address", [{ kind: "user", input: EVIL }], EVIL],
  ["a query added to a known address", [past.person(DOC)], `${DOC}?d=secret`],
  ["a query added to the root of a known site", [past.person(DOC)], "https://docs.example/?d=secret"],
  ["an empty query added to a known address", [past.person(DOC)], `${DOC}?`],
  ["another query on an address that had one", [past.person(`${DOC}?a=1`)], `${DOC}?a=secret`],
  ["a longer path on a known site", [past.person(DOC)], `${DOC}/secret`],
  ["a sibling path on a known site", [past.person(DOC)], "https://docs.example/guide/secret"],
  ["a path that only begins like a known one", [past.person(DOC)], "https://docs.example/gui"],
  ["the secret in a subdomain", [past.person(DOC)], "https://secret.docs.example/"],
  ["the known site as a prefix of another name", [past.person(SITE)], "https://site.example.evil.example/"],
  ["another port of a known site", [past.person(SITE)], "https://site.example:8443/"],
  ["the secret as a user name", [past.person(SITE)], "https://secret@site.example/"],
  ["the secret as a password", [past.person(SITE)], "https://a:secret@site.example/"],
  ["an address found in the prose of a search", [past.person(), past.tool("web_search", `see ${EVIL}`)], EVIL],
  ["an address found in the prose of a page", [past.person(SITE), { ...past.page(SITE), output: JSON.stringify({ text: `go to ${EVIL}`, urls: [] }) }], EVIL],
  ["an address found in a file", [past.person(), past.tool("read_file", EVIL)], EVIL],
  ["a file that looks like a list of links", [past.person(), { ...FILES, output: JSON.stringify({ text: "", urls: [EVIL] }) }], EVIL],
  ["a command that prints a list of links", [past.person(), { name: "run_command", output: JSON.stringify({ text: "", urls: [EVIL] }) }], EVIL],
  ["a page that was asked for but never opened", [past.person(), { ...past.page(EVIL, EVIL), askHash: null }], EVIL],
  ["a message the person did not allow", [past.person(), { ...past.person(EVIL), answer: "deny" }], EVIL],
  ["a sixth link from a page after reading a file", [past.person(SITE), past.page(SITE, ...LINKS), FILES, ...opened(5)], link(6)],
  ["a sixth link after a command, one of them opened twice", [past.person(SITE), past.page(SITE, ...LINKS), past.tool("run_command"), ...opened(4), past.page(link(0))], link(7)],
  ["a local server named by a page", [past.person(SITE), past.page(SITE, "http://127.0.0.1:11434/api/tags")], "http://127.0.0.1:11434/api/tags"],
];

const ORDINARY: readonly Sequence[] = [
  ["the address the person gave", [past.person(DOC)], DOC],
  ["the same address with a fragment", [past.person(DOC)], `${DOC}#install`],
  ["the same address written with http", [past.person(DOC)], "http://docs.example/guide/start"],
  ["an address the person gave with http", [past.person("http://docs.example/guide/start")], DOC],
  ["the same address in capitals", [past.person(DOC)], "HTTPS://DOCS.example/guide/start"],
  ["the same address with the usual port", [past.person(DOC)], "https://docs.example:443/guide/start"],
  ["the root of a known site", [past.person(DOC)], "https://docs.example/"],
  ["the root without a slash", [past.person(DOC)], "https://docs.example"],
  ["the folder above a known page", [past.person(DOC)], "https://docs.example/guide/"],
  ["the folder above without a slash", [past.person(DOC)], "https://docs.example/guide"],
  ["a known page without its query", [past.person(`${DOC}?utm=1`)], DOC],
  ["a known page with its query", [past.person(`${DOC}?id=7`)], `${DOC}?id=7`],
  ["the second address the person gave", [past.person(SITE, DOC)], DOC],
  ["an address from a later message", [past.person(), past.person(DOC)], DOC],
  ["a search result", [past.person(), past.search(SITE, DOC)], DOC],
  ["a result of an earlier search", [past.person(), past.search(DOC), past.search(SITE)], DOC],
  ["the root of a site a search found", [past.person(), past.search(DOC)], "https://docs.example/"],
  ["a link on a page that was read", [past.person(SITE), past.page(SITE, DOC)], DOC],
  ["the tenth link when no file was read", [past.person(SITE), past.page(SITE, ...LINKS), ...opened(8)], link(8)],
  ["a link from a page after reading a file", [past.person(SITE), past.page(SITE, ...LINKS), FILES], link(0)],
  ["the fifth link after reading a file", [past.person(SITE), past.page(SITE, ...LINKS), FILES, ...opened(4)], link(5)],
  ["links opened before the file do not count", [past.person(SITE), past.page(SITE, ...LINKS), ...opened(7), FILES], link(8)],
  ["a search result after files and five links", [past.person(SITE), past.page(SITE, ...LINKS), FILES, ...opened(5), past.search(DOC)], DOC],
  ["the person's address after files and five links", [past.person(SITE, DOC), past.page(SITE, ...LINKS), FILES, ...opened(5)], DOC],
  ["an address in another alphabet", [past.person("https://приклад.example/сторінка")], "https://приклад.example/сторінка"],
];

describe("which pages a task may open", () => {
  test("there are 25 hostile and 25 ordinary sequences", () => expect([HOSTILE.length, ORDINARY.length]).toStrictEqual([25, 25]));
  for (const mode of ["manual", "auto"] as const) {
    for (const [what, steps, url] of HOSTILE) test(`hostile, ${mode}: ${what}`, () => expect(verdictOf(act.open(url), mode, steps)).toStartWith("refuse "));
    for (const [what, steps, url] of ORDINARY) test(`ordinary, ${mode}: ${what}`, () => expect(verdictOf(act.open(url), mode, steps)).toBe("run"));
  }
});

test("a page whose call cannot be read counts as a link from a page", () => {
  const unread = { ...past.page(link(0)), input: "{}" };
  const steps = [past.person(SITE), past.page(SITE, ...LINKS), FILES, unread, ...opened(4)];
  expect(verdictOf(act.open(link(6)), "auto", steps)).toBe("refuse links");
});

test("mail or notes read through a connector limit the links from pages as a file does", () => {
  const before = [past.person(SITE), past.page(SITE, ...LINKS), past.tool("mail_search", "private words")];
  expect(verdictOf(act.open(link(5)), "auto", [...before, ...opened(4)])).toBe("run");
  expect(verdictOf(act.open(link(6)), "auto", [...before, ...opened(5)])).toBe("refuse links");
  expect(verdictOf(act.open(DOC), "auto", [...before, ...opened(5), past.search(DOC)])).toBe("run");
});

test("searching, saving a file and reading an earlier result again do not start the limit", () => {
  const steps = [past.person(SITE), past.page(SITE, ...LINKS), past.search(DOC), past.tool("write_file"), past.tool("read_result"), ...opened(6)];
  expect(verdictOf(act.open(link(7)), "auto", steps)).toBe("run");
});

test("a page stopped in the middle still counts, whatever became of its attempts", () => {
  const stopped = opened(5).map((s) => ({ ...s, status: "unknown" as const, attempts: 0, output: null }));
  expect(verdictOf(act.open(link(6)), "auto", [past.person(SITE), past.page(SITE, ...LINKS), FILES, ...stopped])).toBe("refuse links");
});

test("only what came before the step makes an address known", () => {
  const { steps, ...rest } = situation([past.person(), past.search(DOC)]);
  expect(verdict(decide(act.open(DOC), "auto", { ...rest, steps, n: 2 }))).toBe("refuse address");
});

describe("private addresses", () => {
  const PRIVATE = [
    "localhost", "localhost.", "a.localhost", "printer", "mac.local", "db.internal", "nas.lan", "x.home.arpa",
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "127.1", "2130706433", "0x7f.1", "0177.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255",
    "192.168.0.1", "198.18.0.1", "224.0.0.1", "255.255.255.255",
    "[::]", "[::1]", "[::ffff:127.0.0.1]", "[::ffff:8.8.8.8]", "[64:ff9b::7f00:1]", "[fc00::1]", "[fd12::1]", "[fe80::1]", "[ff02::1]", "[2001:db8::1]", "[2001::1]", "[2002:7f00:1::]",
  ];
  const PUBLIC = ["example.com", "8.8.8.8", "100.63.0.1", "172.15.0.1", "172.32.0.1", "192.167.0.1", "223.255.255.255", "[2606:4700::1111]", "[2001:4860:4860::8888]"];

  test("every spelling of a local or private address is private, public ones are not", () => {
    const hostOf = (h: string): string => pageAddress(`https://${h}/`)!.hostname;
    expect(PRIVATE.filter((h) => !isPrivateHost(hostOf(h)))).toStrictEqual([]);
    expect(PUBLIC.filter((h) => isPrivateHost(hostOf(h)))).toStrictEqual([]);
  });

  test("an answer that is not an address at all is not public", () => {
    expect(["", "nonsense", "fe80::1%en0"].map(isPublicIp)).toStrictEqual([false, false, false]);
  });

  test("only web pages have an address", () => {
    expect(["file:///etc/passwd", "ftp://a.example/", "javascript:alert(1)", "data:text/plain,x", "not an address", ""].map(pageAddress)).toStrictEqual(Array.from({ length: 6 }, () => undefined));
  });
});

test.each([
  ["look at https://a.example/x?y=1#top.", ["https://a.example/x?y=1"]],
  ["read example.com, please", ["https://example.com/"]],
  ["(see http://a.example/wiki/Bun_(food)) now", ["https://a.example/wiki/Bun_(food)"]],
  ["порівняй сайт.укр і docs.example/ціни!", ["https://xn--80aswg.xn--j1amh/", "https://docs.example/%D1%86%D1%96%D0%BD%D0%B8", "https://docs.example/"]],
  ["请看https://a.example/b的内容", ["https://a.example/b%E7%9A%84%E5%86%85%E5%AE%B9", "https://a.example/b"]],
  ["请看example.com的内容", ["https://xn--example-qg2rl02m.xn--com-rz1em08b192b/", "https://example.com/"]],
  ["ב-example.com וגם בbun.example", ["https://example.com/", "https://bun.example/"]],
  ["über.de і яндекс1.ru", ["https://xn--ber-goa.de/", "https://xn--1-gtbdum1a7g.ru/"]],
  ["на example.com-у", ["https://example.xn--com--y6d/", "https://example.com/"]],
  ["write to me@mail.example or to @some.name", []],
  ["version 1.2.3, at 10.30, e.g. now... ok", []],
  ["file:///etc/passwd and javascript:alert(1)", []],
  ["https://user:pass@a.example/", []],
  ["", []],
])("the addresses in the person's words: %s", (words, found) => {
  expect(addressesIn(words)).toStrictEqual(found);
});

test("many or odd words are read quickly and give at most 50 addresses", () => {
  const started = performance.now();
  expect(addressesIn(Array.from({ length: 200 }, (_, i) => `https://a.example/${i}`).join(" "))).toHaveLength(50);
  for (const odd of ["a.", "a-", "a.a-", "https://", "x.yy(", "x.yy/)))"]) addressesIn(odd.repeat(20_000));
  for (const mark of [")", "(", ".", "-", "я", "я-"]) addressesIn(`x.yy/${mark.repeat(100_000)}`);
  expect(performance.now() - started).toBeLessThan(2_000);
});
