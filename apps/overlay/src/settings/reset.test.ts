import { afterEach, expect, test } from "bun:test";
import { mountReset, refusalText } from "./reset.js";

let host: HTMLElement | null = null;
afterEach(() => { host?.remove(); host = null; });

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function mount(reset: () => Promise<unknown>) {
  host = document.createElement("section");
  document.body.appendChild(host);
  let calls = 0;
  let cleared = 0;
  let restarts = 0;
  mountReset(host, {
    reset: () => { calls++; return reset(); },
    clearLocal: () => { cleared++; },
    restart: () => { restarts++; return new Promise(() => {}); },
  });
  const click = (action: string) => host!.querySelector<HTMLButtonElement>(`[data-action=${action}]`)!.click();
  return { click, calls: () => calls, cleared: () => cleared, restarts: () => restarts, host: host };
}

test("nothing is erased by the first click: it only shows what goes and what stays", () => {
  const m = mount(async () => ({ failed: [] }));
  expect(m.host.textContent).toContain("API keys in the Keychain and downloaded models stay.");
  m.click("reset-start");
  expect(m.calls()).toBe(0);
  expect(m.cleared()).toBe(0);
  expect(m.host.querySelector("[data-action=reset-confirm]")).not.toBeNull();
  m.click("reset-cancel");
  expect(m.calls()).toBe(0);
  expect(m.host.querySelector("[data-action=reset-start]")).not.toBeNull();
});

test("Erase and restart asks the shell once and disables the buttons; local data waits for the wipe", async () => {
  let finish: (v: unknown) => void = () => undefined;
  const m = mount(() => new Promise((res) => { finish = res; }));
  m.click("reset-start");
  m.click("reset-confirm");
  await flush();
  expect(m.calls()).toBe(1);
  expect(m.cleared()).toBe(0);
  expect(m.host.querySelector<HTMLButtonElement>("[data-action=reset-confirm]")!.disabled).toBe(true);
  expect(m.host.querySelector("[data-reset-note]")?.textContent).toBe("Erasing…");
  finish({ failed: [] });
  await flush();
  expect(m.cleared()).toBe(1);
  expect(m.restarts()).toBe(1);
  expect(m.host.querySelector("[data-reset-note]")?.textContent).toBe("Restarting…");
});

test("a refusal is explained and nothing else happens", async () => {
  const m = mount(() => Promise.reject("foreign-daemon"));
  m.click("reset-start");
  m.click("reset-confirm");
  await flush();
  expect(m.host.querySelector("[data-reset-note]")?.textContent).toBe(refusalText("foreign-daemon"));
  expect(m.host.querySelector("[data-action=reset-start]")).not.toBeNull();
  expect(m.cleared()).toBe(0);
  expect(m.restarts()).toBe(0);
  m.click("reset-start");
  expect(m.host.querySelector("[data-reset-note]")?.className).toBe("hint");
  expect(refusalText(new Error("x"))).toBe("The reset did not run. Nothing was deleted.");
  expect(refusalText("failed")).toContain("stopped partway");
});

test("a partway failure: no retry button (the app restarts), and this page's data goes too", async () => {
  const m = mount(() => Promise.reject("failed"));
  m.click("reset-start");
  m.click("reset-confirm");
  await flush();
  expect(m.host.querySelector("[data-action=reset-start]")).toBeNull();
  expect(m.cleared()).toBe(1);
  expect(m.host.querySelector("[data-reset-note]")?.textContent).toBe(refusalText("failed"));
});

test("the Engine did not stop in time: no way to retry from here, and this page's data stays", async () => {
  const m = mount(() => Promise.reject("still-running"));
  m.click("reset-start");
  m.click("reset-confirm");
  await flush();
  expect(m.host.querySelector("[data-reset-note]")?.textContent).toBe(refusalText("still-running"));
  expect([...m.host.querySelectorAll("button")].filter((b) => !b.disabled).map((b) => b.textContent)).toEqual([]);
  expect(m.calls()).toBe(1);
  expect(m.cleared()).toBe(0);
  expect(m.restarts()).toBe(0);
});

test("items the shell could not remove are named", async () => {
  const m = mount(async () => ({ failed: ["keychain connector.notion.oauth"] }));
  m.click("reset-start");
  m.click("reset-confirm");
  await flush();
  expect(m.host.querySelector("[data-reset-note]")?.textContent).toBe("Restarting. Could not remove: keychain connector.notion.oauth.");
});

test("a refused data folder is not described by a path that may be wrong", () => {
  expect(refusalText("no-data-dir")).toBe("Engine's data folder is not the usual one, so nothing was deleted.");
});
