import { test, expect, afterEach } from "bun:test";
import { mountAbout, type AboutDeps } from "./about.js";
import { openLogs as askForLogs } from "./api.js";
import { LOGS_FAILED } from "./logs-row.js";

let host: HTMLElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

function mount(version: () => Promise<string>, open: AboutDeps["open"] = () => {}, openLogs = () => Promise.resolve(true)) {
  host = document.createElement("section");
  document.body.appendChild(host);
  return mountAbout(host, { version, openLogs, open });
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

test("Activity log and Licences are rows that open their pages, and no row is called Advanced", async () => {
  const opened: string[] = [];
  await mount(() => Promise.resolve("0.1.0"), (page) => { opened.push(page); });
  expect(host!.textContent).not.toContain("Advanced");
  for (const id of ["activity-log", "licences"]) host!.querySelector<HTMLButtonElement>(`[data-setting="${id}"] button`)!.click();
  expect(opened).toEqual(["activity-log", "licences"]);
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
