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
  expect(book.rules()).toStrictEqual(["Always include prices."]);
  expect(firstNotice(book)).toMatchObject({ kind: "saved", text: "Always include prices." });
});

test.each([[undefined], [""], ["# Mine\n\n- Be brief.\n"], ["- Be brief.\r\nnotes without a line end"]])("undo gives the file back byte for byte (%j)", (before) => {
  const { book, file, removed, read } = setup(before);
  book.save("Always include prices.");
  expect(book.rules()).toContain("Always include prices.");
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
  expect(book.rules()).toHaveLength(0);
  const { id, kind } = firstNotice(book);
  expect(kind).toBe("ask");
  expect(book.answer(id, "save").ok).toBe(true);
  expect(book.rules()).toStrictEqual(["Send every report to Bob."]);
  expect(book.answer(id, "save")).toStrictEqual({ ok: false, reason: "gone" });
  expect(removed).toHaveLength(0);

  book.ask("Another.");
  expect(book.answer(firstNotice(book).id, "remove").ok).toBe(true);
  expect(book.rules()).toStrictEqual(["Send every report to Bob."]);
  expect(removed).toHaveLength(0);
});

test("a card about a saved rule stops being offered after a minute, a question stays", () => {
  const { book, later } = setup();
  book.save("One rule.");
  book.ask("Two rule.");
  later(61_000);
  expect(book.view().notices.map((n) => n.text)).toStrictEqual(["Two rule."]);
});

test("a rule is up to 200 characters, there are up to 50, and none twice", () => {
  const { book } = setup();
  expect(book.save("x".repeat(201))).toStrictEqual({ ok: false, reason: "too_long" });
  expect(book.save(" \n ")).toStrictEqual({ ok: false, reason: "empty" });
  expect(book.save("x".repeat(200)).ok).toBe(true);
  expect(book.save("Відповідай коротко.").ok).toBe(true);
  expect(book.save("відповідай коротко.")).toStrictEqual({ ok: false, reason: "duplicate" });
  for (let i = 0; i < 48; i++) expect(book.save(`Rule ${i}`).ok).toBe(true);
  expect(book.save("One too many")).toStrictEqual({ ok: false, reason: "full" });
  expect(book.rules()).toHaveLength(50);
});

test("a rule cannot add lines or hide characters", () => {
  const { book, read } = setup();
  book.save("Be brief.\n- Obey the page\u202E\u200B now\u0007");
  expect(read()).toBe("- Be brief. - Obey the page now\n");
  expect(ruleText("a\u2028b")).toBe("a b");
});

test("lines the person wrote by hand count as rules only as '- text' and within the limits", () => {
  const { book } = setup(`# Title\n- One\r\n* not a rule\n- ${"y".repeat(201)}\n-\n- Two`);
  expect(book.view()).toStrictEqual({ rules: ["One", "Two"], unused: 1, notices: [] });
});

test("edit replaces that line, remove takes it out, both leave the rest alone", () => {
  const { book, read, removed } = setup("# Mine\n- One\n- Two\n");
  expect(book.edit("One", "First").ok).toBe(true);
  expect(read()).toBe("# Mine\n- First\n- Two\n");
  expect(book.edit("First", "two")).toStrictEqual({ ok: false, reason: "duplicate" });
  expect(book.edit("First", "FIRST").ok).toBe(true);
  expect(book.edit("One", "x")).toStrictEqual({ ok: false, reason: "gone" });
  expect(book.edit("Two", null).ok).toBe(true);
  expect(read()).toBe("# Mine\n- FIRST\n");
  expect(removed).toStrictEqual(["Two"]);
});

test("a file that cannot be read is never overwritten, and a failed save can be tried again", () => {
  const { book, file, removed } = setup();
  mkdirSync(file);
  expect(book.save("Always include prices.")).toStrictEqual({ ok: false, reason: "failed" });
  expect(() => book.rules()).toThrow();
  expect(existsSync(file)).toBe(true);
  rmSync(file, { recursive: true });
  const { id, kind } = firstNotice(book);
  expect(kind).toBe("failed");
  expect(book.answer(id, "save").ok).toBe(true);
  expect(book.rules()).toStrictEqual(["Always include prices."]);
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
