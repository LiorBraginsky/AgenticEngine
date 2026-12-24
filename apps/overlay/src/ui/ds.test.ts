import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyTheme, button, dsRoot, group, icon, keycaps, popup, row, segments, sidebar, status, textField, toggle } from "./ds.js";

function fire(target: EventTarget, type: string, init: Record<string, unknown> = {}): void {
  target.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true }) as unknown as Event, init));
}

const TOKENS = readFileSync(join(import.meta.dir, "tokens.css"), "utf8");
const DS_CSS = readFileSync(join(import.meta.dir, "ds.css"), "utf8");

function block(css: string, selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  const out = new Map<string, string>();
  for (const m of css.slice(open + 1, close).matchAll(/(--ds-[a-z0-9-]+):\s*([^;]+);/g)) out.set(m[1] ?? "", (m[2] ?? "").trim());
  return out;
}

describe("redesign tokens (tokens.css)", () => {
  const light = block(TOKENS, ':root, :root[data-theme="light"]');
  const darkMedia = block(TOKENS, ':root:not([data-theme="light"])');
  const darkPinned = block(TOKENS, ':root[data-theme="dark"]');

  test("light and dark define the same colour tokens", () => {
    expect(light.size).toBeGreaterThan(15);
    expect([...darkMedia.keys()].sort()).toEqual([...light.keys()].sort());
  });

  test("pinned dark matches the system-dark block exactly", () => {
    expect(Object.fromEntries(darkPinned)).toEqual(Object.fromEntries(darkMedia));
  });

  test("board DS-01/02 values: warm neutrals, system blue fallback", () => {
    expect(light.get("--ds-win")).toBe("#f5f5f4");
    expect(light.get("--ds-text")).toBe("#1c1b1a");
    expect(light.get("--ds-accent-base")).toBe("#007aff");
    expect(darkMedia.get("--ds-win")).toBe("#1f1f1e");
    expect(darkMedia.get("--ds-accent-base")).toBe("#0a84ff");
  });

  test("accent follows the macOS system accent where WebKit exposes it", () => {
    expect(TOKENS).toMatch(/--ds-accent: var\(--ds-accent-base\);/);
    expect(TOKENS).toMatch(/@supports \(color: -apple-system-control-accent\)\s*\{\s*:root \{ --ds-accent: -apple-system-control-accent; \}/);
  });

  test("system font only: no Inter, no violet in the new tokens", () => {
    expect(TOKENS).not.toContain("Inter");
    const legacyStart = TOKENS.indexOf("--ui-");
    expect(legacyStart).toBeGreaterThan(TOKENS.indexOf("--ds-"));
    const ds = TOKENS.slice(0, legacyStart);
    expect(ds).not.toMatch(/8b7cff|139, 124, 255|5b4bd6/i);
  });

  test("three radii only: 12 / 10 / 6 (+5 keycap)", () => {
    const radii = [...TOKENS.matchAll(/--ds-radius-[a-z]+:\s*(\d+)px/g)].map((m) => m[1]);
    expect(radii).toEqual(["12", "10", "6", "5"]);
  });

  test("spacing is on the 4 px grid", () => {
    for (const m of TOKENS.matchAll(/--ds-space-\d:\s*(\d+)px/g)) expect(Number(m[1]) % 4).toBe(0);
  });
});

describe("ds.css uses tokens, not literals", () => {
  test("no hex colours except the white switch knob", () => {
    const hex = [...DS_CSS.matchAll(/#[0-9a-f]{3,8}\b/gi)].map((m) => m[0].toLowerCase());
    expect(hex.every((h) => h === "#ffffff")).toBe(true);
  });
  test("imports the tokens", () => {
    expect(DS_CSS).toContain('@import "./tokens.css";');
  });
});

describe("applyTheme", () => {
  test("pins light/dark with data-theme and clears it for system", () => {
    const root = document.documentElement;
    applyTheme("dark");
    expect(root.getAttribute("data-theme")).toBe("dark");
    applyTheme("light");
    expect(root.getAttribute("data-theme")).toBe("light");
    applyTheme("system");
    expect(root.hasAttribute("data-theme")).toBe(false);
  });
});

describe("components", () => {
  test("dsRoot kinds", () => {
    expect(dsRoot("window").className).toBe("ds ds-window");
    expect(dsRoot("glass").className).toBe("ds ds-glass");
  });

  test("icon is a hidden monochrome svg", () => {
    const svg = icon("mic", 15);
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("width")).toBe("15");
    expect(svg.childNodes.length).toBe(2);
  });

  test("group: titled section labelled by its heading, one body, footer", () => {
    const g = group({ title: "Voice", foot: "Used for every language." }, [row({ label: "A" }), row({ label: "B" })]);
    const title = g.querySelector(".ds-group-title");
    expect(title?.textContent).toBe("Voice");
    expect(g.getAttribute("aria-labelledby")).toBe(title?.id ?? "x");
    expect(g.querySelectorAll(".ds-group-body").length).toBe(1);
    expect(g.querySelectorAll(".ds-group-body > .ds-row").length).toBe(2);
    expect(g.querySelector(".ds-group-foot")?.textContent).toBe("Used for every language.");
  });

  test("group without title has no header", () => {
    expect(group({}, [row({ label: "A" })]).querySelector(".ds-group-head")).toBeNull();
  });

  test("row labels its control and shows a subtitle", () => {
    const sw = toggle({ checked: true });
    const r = row({ label: "Launch at login", sub: "Starts with macOS", lead: "gear", control: sw });
    const label = r.querySelector(".ds-row-label");
    expect(sw.getAttribute("aria-labelledby")).toBe(label?.id ?? "x");
    expect(r.querySelector(".ds-row-sub")?.textContent).toBe("Starts with macOS");
    expect(r.querySelector(".ds-row-lead svg")).not.toBeNull();
  });

  test("row keeps an explicit aria-label on its control", () => {
    const sw = toggle({ checked: false, label: "Mute" });
    row({ label: "Microphone", control: sw });
    expect(sw.getAttribute("aria-label")).toBe("Mute");
    expect(sw.hasAttribute("aria-labelledby")).toBe(false);
  });

  test("segments are one named radio group that shows a value and reports a choice", () => {
    const seen: string[] = [];
    const s = segments("Inner panel", [{ value: "off", label: "Off" }, { value: "glass", label: "Glass" }], (v) => seen.push(v));
    const [off, glass] = [...s.el.querySelectorAll("input")];
    s.show("glass");
    expect([s.el.getAttribute("role"), s.el.getAttribute("aria-label")]).toEqual(["radiogroup", "Inner panel"]);
    expect([off?.checked, glass?.checked, off?.name === glass?.name]).toEqual([false, true, true]);
    expect(segments("Another", [{ value: "off", label: "Off" }], () => undefined).el.querySelector("input")?.name).not.toBe(off?.name);
    expect(seen).toEqual([]);
    fire(off!, "change");
    expect(seen).toEqual(["off"]);
  });

  test("toggle is a checkbox switch and reports changes", () => {
    const seen: boolean[] = [];
    const sw = toggle({ checked: false, onChange: (v) => seen.push(v) });
    expect(sw.type).toBe("checkbox");
    expect(sw.getAttribute("role")).toBe("switch");
    sw.checked = true;
    fire(sw, "change");
    expect(seen).toEqual([true]);
  });

  test("popup is a select that reports the chosen value", () => {
    const seen: string[] = [];
    const s = popup({ options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta", disabled: true }], value: "a", onChange: (v) => seen.push(v), label: "Pick" });
    expect(s.value).toBe("a");
    expect(s.options[1]?.disabled).toBe(true);
    s.value = "b";
    fire(s, "change");
    expect(seen).toEqual(["b"]);
    expect(s.getAttribute("aria-label")).toBe("Pick");
  });

  test("textField reports input", () => {
    const seen: string[] = [];
    const f = textField({ value: "", type: "password", placeholder: "sk-…", onInput: (v) => seen.push(v) });
    expect(f.type).toBe("password");
    f.value = "x";
    fire(f, "input");
    expect(seen).toEqual(["x"]);
  });

  test("button kinds and click", () => {
    let clicks = 0;
    const b = button("Add", { kind: "primary", icon: "plus", onClick: () => clicks++ });
    expect(b.type).toBe("button");
    expect(b.className).toBe("ds-btn ds-btn-primary");
    expect(b.textContent).toBe("Add");
    b.click();
    expect(clicks).toBe(1);
    expect(button("Cancel").className).toBe("ds-btn");
  });

  test("text is set as text, never parsed as HTML", () => {
    const b = button("<img src=x onerror=alert(1)>");
    expect(b.querySelector("img")).toBeNull();
    const r = row({ label: "<b>x</b>" });
    expect(r.querySelector("b")).toBeNull();
  });

  test("keycaps render one kbd per key", () => {
    const k = keycaps(["⌥", "⇧", "Space"], true);
    expect([...k.querySelectorAll("kbd")].map((n) => n.textContent)).toEqual(["⌥", "⇧", "Space"]);
    expect(k.className).toContain("ds-keys-small");
  });

  test("status carries text and kind", () => {
    const s = status("Engine running", "ok");
    expect(s.textContent).toBe("Engine running");
    expect(s.dataset["kind"]).toBe("ok");
  });
});

describe("sidebar", () => {
  const items = [
    { id: "general", label: "General", icon: "gear" },
    { id: "model", label: "Model", icon: "brain" },
    { id: "voice", label: "Voice", icon: "mic" },
  ] as const;

  const current = (nav: HTMLElement): string | undefined =>
    (nav.querySelector('[aria-current="page"]') as HTMLElement | null)?.dataset["id"];

  test("marks the selected item and makes it the only tab stop", () => {
    const sb = sidebar({ label: "Settings", items, selected: "model" });
    expect(sb.el.tagName).toBe("NAV");
    expect(sb.el.getAttribute("aria-label")).toBe("Settings");
    expect(current(sb.el)).toBe("model");
    const tabbable = [...sb.el.querySelectorAll("button")].filter((b) => b.tabIndex === 0);
    expect(tabbable.map((b) => b.dataset["id"])).toEqual(["model"]);
  });

  test("click selects and reports once", () => {
    const seen: string[] = [];
    const sb = sidebar({ label: "Settings", items, selected: "general", onSelect: (id) => seen.push(id) });
    (sb.el.querySelector('[data-id="voice"]') as HTMLButtonElement).click();
    (sb.el.querySelector('[data-id="voice"]') as HTMLButtonElement).click();
    expect(sb.selected()).toBe("voice");
    expect(current(sb.el)).toBe("voice");
    expect(seen).toEqual(["voice"]);
  });

  test("arrow keys, Home and End move the selection and stop at the ends", () => {
    const seen: string[] = [];
    const sb = sidebar({ label: "Settings", items, selected: "general", onSelect: (id) => seen.push(id) });
    const key = (k: string): void => {
      fire(sb.el.querySelector('[aria-current="page"]') ?? sb.el, "keydown", { key: k });
    };
    key("ArrowDown");
    key("ArrowDown");
    key("ArrowDown");
    expect(sb.selected()).toBe("voice");
    key("Home");
    expect(sb.selected()).toBe("general");
    key("ArrowUp");
    key("End");
    expect(sb.selected()).toBe("voice");
    expect(seen).toEqual(["model", "voice", "general", "voice"]);
  });

  test("unknown selection falls back to the first item; select() ignores unknown ids", () => {
    const sb = sidebar({ label: "Settings", items, selected: "nope" });
    expect(sb.selected()).toBe("general");
    sb.select("missing");
    expect(sb.selected()).toBe("general");
  });

  test("keys from the footer and modified keys are left alone", () => {
    const field = textField({ value: "" });
    const sb = sidebar({ label: "Settings", items, selected: "general", footer: field });
    fire(field, "keydown", { key: "ArrowDown" });
    expect(sb.selected()).toBe("general");
    const first = sb.el.querySelector('[data-id="general"]') as HTMLElement;
    fire(first, "keydown", { key: "ArrowDown", metaKey: true });
    expect(sb.selected()).toBe("general");
    fire(first, "keydown", { key: "ArrowDown" });
    expect(sb.selected()).toBe("model");
  });

  test("footer goes at the bottom", () => {
    const sb = sidebar({ label: "Settings", items, selected: "general", footer: status("Engine running") });
    expect(sb.el.lastElementChild?.className).toBe("ds-side-foot");
  });
});
