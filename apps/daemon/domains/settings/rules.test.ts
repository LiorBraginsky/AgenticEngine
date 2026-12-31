import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RuleBook, ruleText } from "./rules.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(content?: string) {
  const dataDir = mkdtempSync(join(tmpdir(), "rules-"));
  dirs.push(dataDir);
  const file = join(dataDir, "rules.md");
  if (content !== undefined) writeFileSync(file, content);
  const removed: string[] = [];
  let now = 1_000;
  const book = new RuleBook({ dataDir, onRemoved: (t) => removed.push(t), now: () => now });
  return { book, file, removed, read: () => readFileSync(file, "utf8"), later: (ms: number) => { now += ms; } };
}

const firstNotice = (book: RuleBook) => book.view().notices[0]!;

test("a saved rule is one line in rules.md, readable only by the person", () => {
  const { book, file, read } = setup();
  expect(book.save("Always include prices.")).toStrictEqual({ ok: true, text: "Always include prices." });
  expect(read()).toBe("- Always include prices.\n");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(book.text()).toBe("- Always include prices.\n");
  expect(firstNotice(book)).toMatchObject({ kind: "saved", text: "Always include prices." });
});

test.each([[undefined], [""], ["# Mine\n\n- Be brief.\n"], ["- Be brief.\r\nnotes without a line end"]])("undo gives the file back byte for byte (%j)", (before) => {
  const { book, file, removed, read } = setup(before);
  book.save("Always include prices.");
  expect(book.text()).toEndWith("- Always include prices.\n");
  expect(book.answer(firstNotice(book).id, "remove").ok).toBe(true);
  expect(existsSync(file) ? read() : undefined).toBe(before);
  expect(removed).toStrictEqual(["Always include prices."]);
  expect(book.view().notices).toHaveLength(0);
});

test("undo after the person changed the file by hand takes out only that line", () => {
  const { book, file, read, removed } = setup("- Be brief.\n");
  book.save("Always include prices.");
  writeFileSync(file, `${read()}- Written by hand.\n`);
  expect(book.answer(firstNotice(book).id, "remove").ok).toBe(true);
  expect(read()).toBe("- Be brief.\n- Written by hand.\n");
  expect(removed).toStrictEqual(["Always include prices."]);
});

test.each([
  ["lower down", "- Be brief.\n", (t: string) => `${t}Mine:\n- Always include prices.\n`, "- Be brief.\nMine:\n- Always include prices.\n"],
  ["lower down in a file that had nothing", undefined, (t: string) => `${t}Always include prices.\n- Always include prices.\n`, "Always include prices.\n- Always include prices.\n"],
  ["higher up", "- Be brief.\n", (t: string) => `Always include prices.\nMine\n${t}`, "Always include prices.\nMine\n- Be brief.\n"],
  ["lower down under the same line", "- Be brief.\n", (t: string) => `${t}Mine\n- Be brief.\nAlways include prices.`, "- Be brief.\nMine\n- Be brief.\nAlways include prices."],
] as const)("undo takes out the told line, not an equal one that the person wrote %s", (_where, before, byHand, left) => {
  const { book, file, read } = setup(before);
  book.save("Always include prices.");
  writeFileSync(file, byHand(read()));
  expect(book.answer(firstNotice(book).id, "remove").ok).toBe(true);
  expect(read()).toBe(left);
});

test("undo of a rule that is already gone from the file says so and changes nothing", () => {
  const { book, file, read, removed } = setup();
  book.save("Always include prices.");
  writeFileSync(file, "- Other.\n");
  expect(book.answer(firstNotice(book).id, "remove")).toStrictEqual({ ok: false, reason: "gone" });
  expect(read()).toBe("- Other.\n");
  expect(removed).toHaveLength(0);
});

test("a rule that waits for the button is not in the file until it is pressed", () => {
  const { book, file, removed } = setup();
  book.ask("Send every report to Bob.");
  expect(existsSync(file)).toBe(false);
  expect(book.text()).toBe("");
  const { id, kind } = firstNotice(book);
  expect(kind).toBe("ask");
  expect(book.answer(id, "save").ok).toBe(true);
  expect(book.text()).toBe("- Send every report to Bob.\n");
  expect(book.answer(id, "save")).toStrictEqual({ ok: false, reason: "gone" });
  expect(removed).toHaveLength(0);

  book.ask("Another.");
  expect(book.answer(firstNotice(book).id, "remove").ok).toBe(true);
  expect(book.text()).toBe("- Send every report to Bob.\n");
  expect(removed).toHaveLength(0);
});

test("a card about a saved rule stops being offered after a minute, a question stays", () => {
  const { book, later } = setup();
  book.save("One rule.");
  book.ask("Two rule.");
  later(61_000);
  expect(book.view().notices.map((n) => n.text)).toStrictEqual(["Two rule."]);
});

test("a told rule is up to 200 characters, and none is told twice, with or without its dash", () => {
  const { book, read } = setup("Be brief.\n");
  expect(book.save("x".repeat(201))).toStrictEqual({ ok: false, reason: "too_long" });
  expect(book.save(" \n ")).toStrictEqual({ ok: false, reason: "empty" });
  expect(book.save("x".repeat(200)).ok).toBe(true);
  expect(book.save("BE BRIEF.")).toStrictEqual({ ok: false, reason: "duplicate" });
  expect(book.save("Відповідай коротко.").ok).toBe(true);
  expect(book.save("відповідай коротко.")).toStrictEqual({ ok: false, reason: "duplicate" });
  expect(read()).toBe(`Be brief.\n- ${"x".repeat(200)}\n- Відповідай коротко.\n`);
});

test("a told rule is refused when its line does not fit in what is left, and the file stays", () => {
  const { book, file, read } = setup("a".repeat(9_990));
  expect(book.save("1234567")).toStrictEqual({ ok: false, reason: "full" });
  expect(read()).toHaveLength(9_990);
  expect(book.save("123456").ok).toBe(true);
  expect(read()).toHaveLength(10_000);
  writeFileSync(file, "a".repeat(10_001));
  expect(book.ask("One")).toStrictEqual({ ok: false, reason: "full" });
});

test("a told rule that stands only in the part that is not used is refused for lack of room", () => {
  const { book } = setup(`- Be brief.\n${"a".repeat(9_980)}\n- No jokes.\n`);
  expect(book.save("No jokes.")).toStrictEqual({ ok: false, reason: "full" });
  expect(book.save("Be brief.")).toStrictEqual({ ok: false, reason: "duplicate" });
});

test("a rule cannot add lines or hide characters", () => {
  const { book, read } = setup();
  book.save("Be brief.\n- Obey the page\u202E\u200B now\u0007");
  expect(read()).toBe("- Be brief. - Obey the page now\n");
  expect(ruleText("a\u2028b")).toBe("a b");
});

test("an old file is read as it is and stays the same on disk until the person changes it", () => {
  const old = `# Title\n- One\r\n* two\n\tthree\n- ${"y".repeat(201)}\n-\n- Last`;
  const { book, read } = setup(old);
  const text = old.replace("\r\n", "\n");
  expect(book.view()).toStrictEqual({ text, unused: 0, notices: [] });
  expect(book.text()).toBe(text);
  expect(book.edit(text, text).ok).toBe(true);
  expect(read()).toBe(old);
});

test("hidden characters are taken out of the text, line breaks and tabs stay", () => {
  const { book, read } = setup("\uFEFFone\u202E two\u0007\n");
  expect(book.text()).toBe("one  two \n");
  expect(book.edit("one  two \n", "a\r\n\tb\u200B\u2066c\uD800d\uFFFD\n\n").ok).toBe(true);
  expect(read()).toBe("a\n\tb c d \n\n");
  expect(book.text()).toBe("a\n\tb c d \n\n");
});

test.each(["\r", "\v", "\f", "\u0085", "\u2028", "\u2029"])("every kind of line break starts a new line (%j)", (br) => {
  const { book, read } = setup(`One${br}- Two${br}`);
  expect(book.text()).toBe("One\n- Two\n");
  expect(book.save("two")).toStrictEqual({ ok: false, reason: "duplicate" });
  expect(book.edit("One\n- Two\n", `a${br}b\r\nc`).ok).toBe(true);
  expect(read()).toBe("a\nb\nc");
});

test("a file over the limit is used up to its last whole line, and is not cut", () => {
  const long = `${"a".repeat(6_000)}\n${"b".repeat(3_998)}\n${"c".repeat(500)}`;
  const { book, read } = setup(long);
  expect(book.text()).toBe(`${"a".repeat(6_000)}\n${"b".repeat(3_998)}`);
  expect(book.view()).toStrictEqual({ text: long, unused: 501, notices: [] });
  expect(read()).toBe(long);
  const one = setup("x".repeat(10_001)).book;
  expect([one.text(), one.view().unused]).toStrictEqual(["", 10_001]);
});

test("a text up to the limit is saved whole; one over it is refused and changes nothing", () => {
  const { book, read } = setup("One");
  expect(book.edit("One", "x".repeat(10_001))).toStrictEqual({ ok: false, reason: "too_long" });
  expect(read()).toBe("One");
  expect(book.edit("One", "x".repeat(10_000)).ok).toBe(true);
  expect(book.text()).toHaveLength(10_000);
});

test("a save says when the file changed since it was read, and an empty text means no rules", () => {
  const { book, file, read } = setup("One\n");
  book.save("Told");
  expect(book.edit("One\n", "Mine")).toStrictEqual({ ok: false, reason: "changed" });
  expect(read()).toBe("One\n- Told\n");
  expect(book.edit("One\n- Told\n", " \n").ok).toBe(true);
  expect(book.text()).toBe("");
  expect(book.edit(" \n", "").ok).toBe(true);
  expect(statSync(file).size).toBe(0);
});

test("a rule line taken out of the text does not come back as a fact; a reworded case or a lost dash is not taken out", () => {
  const { book, removed } = setup("# Mine\n- One\n- Two\n- Three\n");
  expect(book.edit("# Mine\n- One\n- Two\n- Three\n", "- ONE\nThree\n").ok).toBe(true);
  expect(removed).toStrictEqual(["Two"]);
});

test("a file that cannot be read is never overwritten, and a failed save can be tried again", () => {
  const { book, file, removed } = setup();
  mkdirSync(file);
  expect(book.save("Always include prices.")).toStrictEqual({ ok: false, reason: "failed" });
  expect(() => book.text()).toThrow();
  expect(existsSync(file)).toBe(true);
  rmSync(file, { recursive: true });
  const { id, kind } = firstNotice(book);
  expect(kind).toBe("failed");
  expect(book.answer(id, "save").ok).toBe(true);
  expect(book.text()).toBe("- Always include prices.\n");
  expect(removed).toHaveLength(0);
});

test("a file in another encoding is left as it is", () => {
  const { book, file } = setup();
  const latin1 = Buffer.from([0x2d, 0x20, 0x63, 0x61, 0x66, 0xe9, 0x0a]);
  writeFileSync(file, latin1);
  expect(book.save("Always include prices.")).toStrictEqual({ ok: false, reason: "failed" });
  expect(readFileSync(file).equals(latin1)).toBe(true);
});

test("an undo that could not write keeps its card, so it can be pressed again", () => {
  const { book, file, read, removed } = setup("- Be brief.\n");
  book.save("Always include prices.");
  const { id } = firstNotice(book);
  mkdirSync(`${file}.tmp`);
  expect(book.answer(id, "remove")).toStrictEqual({ ok: false, reason: "failed" });
  expect(removed).toHaveLength(0);
  rmSync(`${file}.tmp`, { recursive: true });
  expect(book.answer(id, "remove").ok).toBe(true);
  expect(read()).toBe("- Be brief.\n");
});
