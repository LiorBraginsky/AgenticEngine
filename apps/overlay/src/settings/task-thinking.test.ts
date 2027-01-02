import { afterEach, expect, test } from "bun:test";
import { sampleView } from "./fixtures.test-util.js";
import { taskThinking } from "./task-thinking.js";

let shown: HTMLElement | undefined;
afterEach(() => shown?.remove());

test("Quick is chosen until the person chooses; a choice changes only how hard tasks think, and the line under the name follows", () => {
  const { settings } = sampleView();
  settings.tasks = { mode: "auto" };
  const draw = (): HTMLElement => {
    shown?.remove();
    shown = taskThinking(settings, { edit: (change) => change(settings) });
    document.body.append(shown);
    return shown;
  };
  const picks = (): [string, boolean][] => [...draw().querySelectorAll<HTMLInputElement>("input")].map((i) => [i.value, i.checked]);
  const line = (): string | null | undefined => draw().querySelector(".hint")?.textContent;
  expect(picks()).toEqual([["quick", true], ["balanced", false], ["careful", false]]);
  expect(line()).toBe("For background tasks. As it works today");
  draw().querySelector<HTMLInputElement>("input[value=careful]")!.click();
  expect(settings.tasks).toEqual({ mode: "auto", thinking: "careful" });
  expect(picks()).toEqual([["quick", false], ["balanced", false], ["careful", true]]);
  expect(line()).toBe("For background tasks. Slowest, costs most");
});
