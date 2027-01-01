import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ORB_WINDOW } from "../palette/corner-orb.js";

interface WindowConf { label: string; width?: number; height?: number; acceptFirstMouse?: boolean; focusable?: boolean; title?: string; decorations?: boolean; titleBarStyle?: string; hiddenTitle?: boolean; alwaysOnTop?: boolean; visibleOnAllWorkspaces?: boolean; visible?: boolean; backgroundThrottling?: string }
const conf = JSON.parse(readFileSync(join(import.meta.dir, "../../src-tauri/tauri.conf.json"), "utf8")) as { productName: string; identifier: string; app: { windows: WindowConf[] } };
const byLabel = (label: string): WindowConf | undefined => conf.app.windows.find((w) => w.label === label);

test("the main window (palette, voice pill) takes the first press while the app is inactive", () => {
  expect(byLabel("main")?.acceptFirstMouse).toBe(true);
});

test("cards, Settings and Memory keep the macOS default: the first click only brings them forward", () => {
  for (const label of ["widget", "settings", "memory"]) {
    expect(byLabel(label)).toBeDefined();
    expect(byLabel(label)?.acceptFirstMouse).toBeUndefined();
  }
});

test("the corner orb can never take the keyboard: showing it would blur the palette, and the palette hides on blur", () => {
  expect(byLabel("orb")).toBeDefined();
  expect(byLabel("orb")?.focusable).toBe(false);
});

test("the orb's window is as large as the code that places it by its centre believes", () => {
  expect({ width: byLabel("orb")?.width, height: byLabel("orb")?.height }).toEqual({ width: ORB_WINDOW, height: ORB_WINDOW });
});

test("the palette and the widget can take the keyboard: both have fields to type in", () => {
  for (const label of ["main", "widget"]) {
    expect(byLabel(label)).toBeDefined();
    expect(byLabel(label)?.focusable).not.toBe(false);
  }
});

test("the bundle tells macOS why it uses the microphone: without that text the first use ends the app", () => {
  const plist = readFileSync(join(import.meta.dir, "../../src-tauri/Info.plist"), "utf8");
  expect(plist).not.toContain("<!--");
  const reason = /<key>NSMicrophoneUsageDescription<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)?.[1] ?? "";
  expect(reason.trim()).not.toBe("");
});

test("the microphone question does not promise that the voice always stays here: a chosen service hears it", () => {
  const plist = readFileSync(join(import.meta.dir, "../../src-tauri/Info.plist"), "utf8");
  expect(plist).toContain("<string>Engine listens only while voice is on. Your voice stays on this Mac unless you choose a service to listen.</string>");
});

test("no window may register or drop a global hotkey: only the shell does", () => {
  const shell = join(import.meta.dir, "../../src-tauri");
  const files = ["capabilities/**/*", "permissions/**/*", "tauri*.conf.json*", "Tauri*.toml"].flatMap((glob) => [...new Bun.Glob(glob).scanSync({ cwd: shell, dot: true })]);
  expect(files).toEqual(expect.arrayContaining(["capabilities/default.json", "tauri.conf.json"]));
  expect(files.filter((f) => readFileSync(join(shell, f), "utf8").includes("global-shortcut:"))).toEqual([]);
});

test("a window of one task may only show, close, focus, place and size itself", () => {
  const rights = JSON.parse(readFileSync(join(import.meta.dir, "../../src-tauri/capabilities/task.json"), "utf8")) as { windows: string[]; permissions: string[] };
  expect(rights.windows).toEqual(["task-*"]);
  expect(rights.permissions.toSorted()).toEqual(["core:default", ...["close", "set-focus", "set-position", "set-size", "show"].map((p) => `core:window:allow-${p}`)]);
});

test("only Settings and Memory may be dragged by the shell, and they get nothing else for it", () => {
  const folder = join(import.meta.dir, "../../src-tauri/capabilities");
  const rights = [...new Bun.Glob("**/*").scanSync({ cwd: folder, dot: true })].map((file) => JSON.parse(readFileSync(join(folder, file), "utf8")) as { windows: string[]; permissions: string[] });
  const dragging = rights.filter(({ permissions }) => permissions.some((p) => p.includes("dragging")));
  expect(dragging.map(({ windows, permissions }) => ({ windows, permissions }))).toEqual([{ windows: ["settings", "memory"], permissions: ["core:window:allow-start-dragging"] }]);
});

test("Settings and Memory start with the standard title bar and a title", () => {
  for (const label of ["settings", "memory"]) {
    const { title, decorations, titleBarStyle, hiddenTitle } = byLabel(label) ?? {};
    expect({ named: title !== undefined && title !== "", decorations, titleBarStyle, hiddenTitle }).toStrictEqual({ named: true, decorations: true, titleBarStyle: undefined, hiddenTitle: undefined });
  }
});

test("a window that floats asks to be on all Spaces: Mission Control does not show it, so nobody could carry it to another one", () => {
  const floating = conf.app.windows.filter((w) => w.alwaysOnTop === true);
  expect(floating.map((w) => w.label)).toEqual(["main", "widget", "orb", "tasks"]);
  expect(floating.filter((w) => w.visibleOnAllWorkspaces !== true)).toEqual([]);
  const taskWindow = readFileSync(join(import.meta.dir, "../../src-tauri/src/task_window.rs"), "utf8");
  expect(taskWindow.match(/\.always_on_top\(true\)/g)).toHaveLength(1);
  expect(taskWindow.match(/\.visible_on_all_workspaces\(true\)/g)).toHaveLength(1);
});

test("Settings and Memory are ordinary windows: they stay on their Space and are moved in Mission Control", () => {
  for (const label of ["settings", "memory"]) {
    expect(byLabel(label)?.alwaysOnTop).toBe(false);
    expect(byLabel(label)?.visibleOnAllWorkspaces).toBeUndefined();
  }
});

test("everything the Mac shows about the app calls it Engine: windows, the microphone question, the menu bar tooltips", () => {
  const overlay = join(import.meta.dir, "../..");
  const read = (path: string): string => readFileSync(join(overlay, path), "utf8");
  expect(byLabel("memory")?.title).toBe("Engine \u2014 Memory");
  expect(byLabel("settings")?.title).toBe("Engine \u2014 Settings");
  for (const [page, title] of [["memory.html", "Engine — Memory"], ["settings.html", "Engine — Settings"]] as const) {
    expect(/<title>([^<]*)<\/title>/.exec(read(page))?.[1]).toBe(title);
  }
  expect(read("src-tauri/Info.plist")).toContain("<string>Engine listens only while voice is on");
  const shown = ["src-tauri/tauri*.json", "src-tauri/Info.plist", "src-tauri/src/**/*.rs", "*.html"].flatMap((glob) => [...new Bun.Glob(glob).scanSync({ cwd: overlay })]);
  expect(shown).toEqual(expect.arrayContaining(["src-tauri/tauri.conf.json", "src-tauri/Info.plist", "src-tauri/src/lib.rs", "settings.html"]));
  expect(shown.filter((path) => /agentic ?engine/i.test(read(path)))).toEqual([]);
});

test("the app is called Engine, and keeps the identifier that its permissions and login item hang on", () => {
  expect({ name: conf.productName, id: conf.identifier }).toEqual({ name: "Engine", id: "com.agentic.overlay" });
});

test("the menu bar opens Engine with its first item, the same way as the shortcut", () => {
  const rust = readFileSync(join(import.meta.dir, "../../src-tauri/src/lib.rs"), "utf8");
  const first = /Menu::with_items\(app, &\[&(\w+),/.exec(rust)?.[1];
  expect(rust).toContain(`let ${first} = MenuItem::with_id(app, "open_engine", "Open Engine", true`);
  expect(rust).toContain('"open_engine" => show_palette(app),');
  expect(rust.match(/show_palette\(app\)/g)).toHaveLength(3);
  expect(rust.match(/"panel-shown"/g)).toHaveLength(1);
});

test("opening Engine while it already runs shows the palette, as the menu bar does", () => {
  const rust = readFileSync(join(import.meta.dir, "../../src-tauri/src/lib.rs"), "utf8");
  expect(rust).toContain("RunEvent::Reopen { .. } => reopen(app),");
  expect(/fn reopen\(app[^]*?\n\}/.exec(rust)?.[0]).toContain("None => show_palette(app),");
});

test("the windows that look for news while hidden are not put to sleep by macOS", () => {
  for (const label of ["main", "tasks"]) {
    expect([label, byLabel(label)?.visible, byLabel(label)?.backgroundThrottling]).toEqual([label, false, "disabled"]);
  }
});
