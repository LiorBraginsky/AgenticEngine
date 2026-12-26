import { expect, test } from "bun:test";
import { taskPrompt } from "./task-prompt.js";
import type { ModelClient } from "../models/index.js";
import { webSearchTool } from "./web-search.js";

const ASKED = new Date(2026, 11, 24, 23, 56).getTime();
const NEXT_DAY = new Date(2026, 11, 25, 0, 27).getTime();

test("a task knows when it was asked, also after midnight, so it can tell old data from data of now", () => {
  const prompt = taskPrompt(NEXT_DAY, ASKED, "");
  expect(prompt).toContain("Today is Friday, December 25, 2026, time zone ");
  expect(prompt).toEndWith("The user last wrote to you on Thursday, December 24, 2026 at 23:56.");
  expect(prompt).toContain("say which date and time the data is from");
});

test("only an opened page is a source, in the task's prompt and in the search tool", () => {
  expect(taskPrompt(ASKED, ASKED, "")).toContain("Name as a source only a page you opened and read");
  const { description } = webSearchTool({} as ModelClient).def;
  expect(description).toContain("open the listed sources that you rely on with read_page, and name only those as your sources");
});

test("a mistake the task finds in its own file is corrected there", () => {
  expect(taskPrompt(ASKED, ASKED, "")).toContain("When you find a mistake in a file you saved, correct the file.");
});
