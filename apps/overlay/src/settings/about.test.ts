import { test, expect, afterEach } from "bun:test";
import { mountAbout } from "./about.js";
import { openLogs as askForLogs } from "./api.js";
import { LOGS_FAILED } from "./logs-row.js";

let host: HTMLElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

function mount(version: () => Promise<string>, openAdvanced = () => {}, openLogs = () => Promise.resolve(true)) {
  host = document.createElement("section");
  document.body.appendChild(host);
  return mountAbout(host, { version, openLogs, openAdvanced });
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

test("the Advanced row opens the Advanced page and does not promise servers, which live in Models", async () => {
  let opened = 0;
  await mount(() => Promise.resolve("0.1.0"), () => { opened += 1; });
  expect(host!.querySelector('[data-setting="advanced"]')?.textContent).not.toContain("servers");
  host!.querySelector<HTMLButtonElement>('[data-setting="advanced"] button')!.click();
  expect(opened).toBe(1);
});

const logs = () => host!.querySelector<HTMLElement>('[data-setting="logs"]')!;
const note = () => host!.querySelector('[data-note="failed"]')?.textContent;

test("Show logs says under its own row that the folder did not open, and a good try clears it", async () => {
  let opens = false;
  await mount(() => Promise.resolve("0.1.0"), undefined, () => Promise.resolve(opens));
  expect(note()).toBeUndefined();
  logs().querySelector<HTMLButtonElement>("button")!.click();
  await Promise.resolve();
  expect(note()).toBe(LOGS_FAILED);
  opens = true;
  logs().querySelector<HTMLButtonElement>("button")!.click();
  await Promise.resolve();
  expect(note()).toBeUndefined();
});

test("the page names only the kind of place, never a path", async () => {
  const sent: [string, unknown][] = [];
  const answer = (status: number) => askForLogs({
    baseUrl: "http://127.0.0.1:1",
    token: "t",
    fetchFn: (url, init) => {
      sent.push([url, init?.body]);
      return Promise.resolve(new Response(null, { status }));
    },
  });
  expect(await answer(204)).toBe(true);
  expect(await answer(500)).toBe(false);
  expect(sent[0]).toEqual(["http://127.0.0.1:1/settings/open", '{"what":"logs"}']);
});
