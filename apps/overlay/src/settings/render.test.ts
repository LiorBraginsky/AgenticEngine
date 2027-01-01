import { afterEach, expect, test } from "bun:test";
import { updateToast } from "./render.js";

const ui = (text: string): Parameters<typeof updateToast>[1] => ({ conn: "connected", saving: false, dirty: false, issues: [], toast: { kind: "saved", text }, hotkeyNotes: {} });
const nothing = (): void => undefined;
const cb = { undo: nothing, discard: nothing } as unknown as Parameters<typeof updateToast>[2];

afterEach(() => document.body.replaceChildren());

test("a shorter notice after a taller one gives no room back, so the page under the pointer stays; a taller one takes more", () => {
  const pane = document.createElement("main");
  const root = document.createElement("div");
  pane.append(root);
  document.body.append(pane);
  const room = (): string => pane.style.getPropertyValue("--st-notice");
  const say = (text: string, height: number): void => {
    const real = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "offsetHeight")!;
    Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => height });
    try {
      updateToast(root, ui(text), cb);
    } finally {
      Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", real);
    }
  };
  say("Use its voice too", 142);
  say("Saved", 38);
  expect(room()).toBe("142px");
  say("Three lines", 180);
  expect(room()).toBe("180px");
});
