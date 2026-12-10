import { afterEach, expect, test } from "bun:test";
import { closeButton, isDarkTheme } from "./card-chrome.js";

afterEach(() => document.documentElement.removeAttribute("data-theme"));

const media = (dark: boolean) => () => ({ matches: dark });

test("isDarkTheme: a pinned data-theme wins over macOS appearance", () => {
  document.documentElement.setAttribute("data-theme", "light");
  expect(isDarkTheme(document, media(true))).toBe(false);
  document.documentElement.setAttribute("data-theme", "dark");
  expect(isDarkTheme(document, media(false))).toBe(true);
});

test("isDarkTheme: without a pin it follows prefers-color-scheme", () => {
  expect(isDarkTheme(document, media(true))).toBe(true);
  expect(isDarkTheme(document, media(false))).toBe(false);
});

test("closeButton: an icon button named Close that calls back", () => {
  let n = 0;
  const b = closeButton(() => { n += 1; });
  expect(b.getAttribute("aria-label")).toBe("Close");
  expect(b.classList.contains("cp-close")).toBe(true);
  b.click();
  expect(n).toBe(1);
});
