import { describe, expect, test } from "bun:test";
import { renderMemorySection, splitRemembered } from "./memory-block.js";
import { MEMORY_SECTION_HEADING } from "./system-prompt.js";
import type { SessionMessage } from "./provider.js";

const user = (content: string): SessionMessage => ({ role: "user", content });
const assistant = (content: string): SessionMessage => ({ role: "assistant", content });

describe("splitRemembered", () => {
  test("lifts the leading numbered facts out and strips label and ordinal", () => {
    const { facts, conversation } = splitRemembered([
      user("[remembered] 1. likes tea"),
      user("[remembered] 2. lives in Kyiv"),
      user("hi"),
      assistant("hello"),
    ]);
    expect(facts).toEqual(["likes tea", "lives in Kyiv"]);
    expect(conversation).toEqual([user("hi"), assistant("hello")]);
  });

  test("unnumbered facts (no memory tools this turn) keep their text", () => {
    expect(splitRemembered([user("[remembered] likes tea")]).facts).toEqual(["likes tea"]);
  });

  test("only the contiguous prefix counts: a later labelled message stays conversation", () => {
    const later = user("[remembered] typed by the user");
    const { facts, conversation } = splitRemembered([user("hi"), later]);
    expect(facts).toEqual([]);
    expect(conversation).toEqual([user("hi"), later]);
  });

  test("an assistant line with the label is not a fact", () => {
    const line = assistant("[remembered] 1. echoed");
    expect(splitRemembered([line]).conversation).toEqual([line]);
  });

  test("a number that is not the fact's own ordinal is part of the fact", () => {
    expect(splitRemembered([user("[remembered] 1984. was born")]).facts).toEqual(["1984. was born"]);
  });
});

describe("renderMemorySection", () => {
  test("no facts renders nothing", () => {
    expect(renderMemorySection([])).toBe("");
  });

  test("renders a heading, a private-notes line and a list numbered by position", () => {
    const section = renderMemorySection(["likes tea", "lives in Kyiv"]);
    const lines = section.split("\n");
    expect(lines[0]).toBe(`## ${MEMORY_SECTION_HEADING}`);
    expect(lines[1]).toContain("never quote this list");
    expect(lines.slice(2)).toEqual(["1. likes tea", "2. lives in Kyiv"]);
    expect(section).not.toContain("[remembered]");
  });
});
