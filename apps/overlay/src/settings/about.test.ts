/** About section (happy-dom): shows the app version, "unknown" when the shell cannot say. */
import { test, expect, afterEach } from "bun:test";
import { mountAbout } from "./about.js";

let host: HTMLElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

function mount(version: () => Promise<string>) {
  host = document.createElement("section");
  document.body.appendChild(host);
  return mountAbout(host, { version });
}

test("shows the installed version in a grouped row", async () => {
  await mount(() => Promise.resolve("0.1.0"));
  expect(host!.querySelector(".ds-group .ds-row")?.textContent).toContain("Version");
  expect(host!.querySelector("[data-version]")?.textContent).toBe("0.1.0");
});

test("an older shell without the command shows unknown, not an error", async () => {
  await mount(() => Promise.reject(new Error("not allowed")));
  expect(host!.querySelector("[data-version]")?.textContent).toBe("unknown");
});
