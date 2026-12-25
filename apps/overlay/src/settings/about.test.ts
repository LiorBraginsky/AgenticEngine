import { test, expect, afterEach } from "bun:test";
import { mountAbout } from "./about.js";

let host: HTMLElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

function mount(version: () => Promise<string>, openAdvanced = () => {}) {
  host = document.createElement("section");
  document.body.appendChild(host);
  return mountAbout(host, { version, openAdvanced });
}

test("shows the installed version in a grouped row", async () => {
  await mount(() => Promise.resolve("0.1.0"));
  expect(host!.querySelector(".card .field")?.textContent).toContain("Version");
  expect(host!.querySelector("[data-version]")?.textContent).toBe("0.1.0");
});

test("an older shell without the command shows unknown, not an error", async () => {
  await mount(() => Promise.reject(new Error("not allowed")));
  expect(host!.querySelector("[data-version]")?.textContent).toBe("unknown");
});

test("the Advanced row opens the Advanced page", async () => {
  let opened = 0;
  await mount(() => Promise.resolve("0.1.0"), () => { opened += 1; });
  host!.querySelector<HTMLButtonElement>('[data-setting="advanced"] button')!.click();
  expect(opened).toBe(1);
});
