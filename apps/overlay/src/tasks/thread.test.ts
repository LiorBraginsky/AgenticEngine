import { expect, test } from "bun:test";
import type { TaskRow, TaskStepLine, TaskViewReply } from "@agentic/contracts";
import { task } from "./fixtures.test-util.js";
import { foldedGroups } from "./list.js";
import { httpsSources, partsOf, renderThread } from "./thread.js";

const step = (n: number, over: Partial<TaskStepLine>): TaskStepLine => ({ n, kind: "tool", status: "done", tool: null, target: null, text: null, ...over });
const said = (n: number, text: string): TaskStepLine => step(n, { kind: "user", text });
const model = (n: number, text: string | null): TaskStepLine => step(n, { kind: "model", text });
const search = (n: number, target: string): TaskStepLine => step(n, { tool: "web_search", target });

function render(row: Partial<TaskRow>, steps: TaskStepLine[], over: Partial<TaskViewReply> = {}) {
  let saved: string | null = null;
  const storage = { getItem: () => saved, setItem: (_: string, v: string) => { saved = v; } };
  const opened: string[] = [];
  const reply: TaskViewReply = { task: task(1, row), result: null, steps, ...over };
  const el = document.createElement("article");
  el.append(...renderThread({ reply, box: undefined, folded: foldedGroups(storage), openLink: (u) => opened.push(u) }).filter((n) => n !== null));
  return { el, opened, storage };
}

test("each message of the person starts a part with its steps and the answer that came before the next one", () => {
  const parts = partsOf([said(1, "compare"), model(2, "I will look"), search(3, "bear"), model(4, "Bear wins"), said(5, "and price?"), model(6, null), search(7, "price")]);
  expect(parts.map((p) => [p.said, p.tools.map((t) => t.target), p.answer])).toEqual([["compare", ["bear"], "Bear wins"], ["and price?", ["price"], null]]);
});

test("the thread tells what was done and what is being done, and remembers folded steps", () => {
  const { el, storage } = render({}, [said(1, "compare"), search(2, "bear app"), step(3, { status: "started", tool: "read_page", target: "bear.app" })]);
  expect([...el.querySelectorAll("li")].map((li) => [li.dataset["status"], li.textContent])).toEqual([["done", "Searched for bear app"], ["started", "Reading bear.app"]]);
  const box = el.querySelector("details");
  expect(box?.open).toBe(true);
  expect(el.querySelector(".tk-when-folded")?.textContent).toBe("Reading bear.app · show steps");
  if (box) box.open = false;
  box?.dispatchEvent(new window.Event("toggle") as unknown as Event);
  expect(foldedGroups(storage).has("steps")).toBe(true);
});

test("the result is shown once the task is done, and a failed one says what helps", () => {
  expect(render({ status: "done" }, [said(1, "x")], { result: "Saved to `notes.md`.\n```\na `b` c\n```\n~~~\n`d`\n~~~" }).el.querySelector(".tk-result")?.textContent).toBe("Saved to notes.md.\n```\na `b` c\n```\n~~~\n`d`\n~~~");
  expect(render({ status: "done" }, [said(1, "x")], { result: "Bear wins." }).el.querySelector(".tk-result")?.textContent).toBe("Bear wins.");
  expect(render({ status: "failed", reason: "credit" }, [said(1, "x")]).el.textContent).toContain("Your account needs credit. Add credit with your provider, then continue.");
  expect(render({ pausedBy: "away", awayFrom: "Notion" }, [said(1, "x")]).el.textContent).toContain("Can’t reach Notion. Engine tries again by itself.");
  expect(render({ pausedBy: "files", awayFrom: "Documents" }, [said(1, "x")]).el.textContent).toContain("macOS has not opened Documents for Engine yet.");
  expect(render({ pausedBy: "offline" }, [said(1, "x")]).el.textContent).toContain("No internet. It goes on by itself when you are back online.");
});

test("words of a model are text, never markup or hidden characters", () => {
  const { el } = render({ status: "done", title: "<b>t</b>" }, [said(1, "<i>x</i>")], { result: "<img src=x>\u202Eend" });
  expect(el.querySelector("b, i, img")).toBeNull();
  expect(el.querySelector(".tk-result")?.textContent).toBe("<img src=x>\uFFFDend");
});

test("only https sources are links, each once, and they open on a press", () => {
  const sources = ["https://bear.app/pricing", "http://a.example/", "javascript:alert(1)", "https://bear.app/pricing", "https://user:pw@b.example/", "not a url"];
  expect(httpsSources(sources).map((u) => u.href)).toEqual(["https://bear.app/pricing"]);
  const { el, opened } = render({ status: "done" }, [said(1, "x")], { result: "r", sources });
  const links = [...el.querySelectorAll<HTMLButtonElement>(".tk-sources button")];
  expect(links.map((l) => l.textContent)).toEqual(["bear.app/pricing"]);
  expect(opened).toEqual([]);
  links[0]?.click();
  expect(opened).toEqual(["https://bear.app/pricing"]);
  expect(render({}, [said(1, "x")], { sources: [] }).el.querySelector(".tk-sources")).toBeNull();
});

test("a step the person denied or that did not work is never shown as done", () => {
  const { el } = render({}, [said(1, "x"), step(2, { tool: "write_file", target: "a.md", notDone: "denied" }), step(3, { tool: "read_page", target: "b.example", notDone: "refused" }), step(4, { kind: "user", text: "from a page", notDone: "denied" })]);
  expect([...el.querySelectorAll("li")].map((li) => [li.dataset["status"], li.textContent])).toEqual([["denied", "Not allowed: Saving a.md"], ["refused", "Not done: Reading b.example"]]);
  expect(el.textContent).toContain("Not added: you didn’t allow it.");
});
