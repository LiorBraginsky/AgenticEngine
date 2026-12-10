/**
 * L1 behavioural e2e: the real daemon (mock model) + the real overlay pages in Chromium.
 * Each test replays a bug Lior hit live on 2026-12-10 (PRs 182, 199, 200) end to end, through
 * the same HTTP/WebSocket path the app uses. What stays unproven here (it needs the Mac shell):
 * global hotkey registration in hotkeys.rs, the shell's wipe in reset.rs, WKWebView quirks.
 * Screenshots land in packages/e2e/artifacts (E2E_SCREENSHOT_DIR).
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";
import { Engine, closeBrowser, waitFor } from "./harness.js";

const T = 60_000;
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    // No page may have thrown while the test ran.
    const errors = [...e.pageErrors].flatMap(([w, errs]) => errs.map((x) => `${w}: ${x}`));
    await e.stop();
    expect(errors).toEqual([]);
  }
});
afterAll(async () => { await closeBrowser(); });

async function start(opts?: Parameters<typeof Engine.start>[0]): Promise<Engine> {
  engine = await Engine.start(opts);
  return engine;
}

function settingsJson(e: Engine): Record<string, unknown> {
  const raw = e.readData("settings.json");
  return raw === undefined ? {} : (JSON.parse(raw) as Record<string, unknown>);
}

async function tab(page: Page, label: string): Promise<void> {
  await page.locator("#settings-sidebar").getByText(label, { exact: true }).click();
}

describe("palette + widget (a whole turn)", () => {
  test("a turn runs end to end, and New conversation is never a silent no-op", async () => {
    const e = await start();
    const widget = await e.open("widget", "widget.html");
    const main = await e.open("main", "index.html");
    const input = main.getByPlaceholder("Ask Engine anything…");
    await input.fill("hello engine");
    await input.press("Enter");
    // The mock model answers through the real daemon with a picker, shown in the widget window.
    await widget.getByRole("button", { name: "Azure" }).waitFor();
    await e.shot(widget, "widget-picker");

    // Live bug (PR 182): "New conversation" did nothing. While an answer is on its way it must
    // say why it waits instead.
    await main.keyboard.press("Escape");
    await main.getByText("New conversation", { exact: true }).first().click();
    await main.locator(".pl-note", { hasText: "Engine is still answering." }).waitFor();
    await e.shot(main, "palette-new-conversation-busy");

    // Answer the picker: the turn completes through the daemon.
    await widget.getByRole("button", { name: "Azure" }).click();
    await waitFor("the turn to end", async () => (await main.locator("body").innerText()).includes("Thinking…") ? undefined : true);
    await e.shot(widget, "widget-after-pick");

    await e.shot(main, "palette-after-answer");
    // Now New conversation (⌘N) really starts over: a fresh, empty chat. The picker's
    // confirmation holds the turn for ~1.2 s (main.ts), so ask again until it is let go.
    const field = main.locator("#palette-host input").first();
    const fresh = main.locator(".pl-note", { hasText: "New conversation. Type a question and press ↵." });
    await waitFor("New conversation to start over", async () => {
      await field.press("Control+n");
      return (await fresh.count()) > 0 || undefined;
    });
    expect(await main.locator("body").innerText()).not.toContain("hello engine");
    await waitFor("the widget told to reset", () => e.calls.some((c) => c.cmd === "plugin:event|emit_to" && c.args.event === "conversation-reset") || undefined);
    await e.shot(main, "palette-new-conversation");
  }, T);
});

describe("settings: keyboard shortcuts", () => {
  test("recording a shortcut works when the button does not keep focus (WebKit on macOS)", async () => {
    const e = await start();
    const s = await e.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    const rec = s.locator('[data-hotkey="palette"]');
    await rec.click();
    await s.getByText("Press the new shortcut…").waitFor();
    // WKWebView does not focus a <button> on click, so the keys reach the document, not the
    // button (PR 199). Send them there, as WebKit does, not to the focused element.
    await s.evaluate(() => {
      const g = globalThis as unknown as { document: { body: { dispatchEvent(e: unknown): boolean } }; KeyboardEvent: new (t: string, i: object) => unknown };
      g.document.body.dispatchEvent(new g.KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
    });
    await waitFor("the new shortcut saved", () => {
      const hk = settingsJson(e).hotkeys as { palette?: string } | undefined;
      return hk?.palette?.includes("K") === true ? hk.palette : undefined;
    });
    // The shell is asked to re-apply hotkeys after this save (the first call is the page load).
    await waitFor("the shell asked to re-apply hotkeys", () => e.callsOf("apply_hotkeys").length >= 2 || undefined);
    await e.shot(s, "settings-shortcut-recorded");
  }, T);

  test("Talk as the main way keeps the command-window shortcut (no lock-out)", async () => {
    const e = await start();
    const s = await e.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    await s.locator('select[name="usage"]').selectOption("voice");
    await waitFor("usage saved", () => settingsJson(e).usage === "voice" || undefined);
    // Live bug (PR 199): the palette shortcut was released in this mode, so nothing opened Engine.
    // The section re-renders after the save: wait until it shows voice-only, then check.
    await waitFor("the voice-only view", async () => (await s.locator('select[name="usage"]').inputValue()) === "voice" || undefined);
    await s.locator('[data-hotkey="palette"]').waitFor();
    expect(await s.locator('[data-hotkey="palette"]').isEnabled()).toBe(true);
    expect(await s.locator('[data-hotkey-off="palette"]').count()).toBe(0);
    await e.shot(s, "settings-voice-only");
  }, T);
});

describe("onboarding: main way (ONB-04)", () => {
  // Producer → consumer across windows: the widget's onboarding hands the picks to main, main
  // writes them through the real daemon, then asks the shell to re-read the hotkeys.
  test("Talk + a shortcut changed on the card are saved, voice turns on, the shell re-applies hotkeys", async () => {
    const e = await start();
    const main = await e.open("main", "index.html");
    const widget = await e.open("widget", "widget.html");
    await widget.locator(".ob-next").click();
    await widget.getByText("How will you mostly use me?").waitFor();
    // No "Both" any more: two ways, each with its own shortcut.
    expect(await widget.locator(".ob-way").count()).toBe(2);
    await widget.locator('.ob-mode[data-usage="voice"]').click();
    await widget.locator('.ob-key[data-hotkey="voice"]').click();
    await widget.evaluate(() => {
      const g = globalThis as unknown as { document: { body: { dispatchEvent(e: unknown): boolean } }; KeyboardEvent: new (t: string, i: object) => unknown };
      g.document.body.dispatchEvent(new g.KeyboardEvent("keydown", { key: "j", code: "KeyJ", altKey: true, bubbles: true, cancelable: true }));
    });
    await widget.locator('.ob-way[data-usage="voice"] .ds-key', { hasText: "J" }).waitFor();
    await e.shot(widget, "onboarding-main-way");
    const applied = e.callsOf("apply_hotkeys").length;
    await widget.locator(".ob-skip").click();
    const saved = await waitFor("the picks saved by main", () => {
      const s = settingsJson(e) as { usage?: string; hotkeys?: { voice?: string; palette?: string }; voice?: { enabled?: boolean } };
      return s.usage === "voice" && s.hotkeys?.voice === "Alt+J" ? s : undefined;
    });
    expect(saved.voice?.enabled).toBe(true);
    // Talk took the main shortcut from the window, which got ⌥⇧Space (PageUp can't open it).
    expect(saved.hotkeys?.palette).toBe("Alt+Shift+Space");
    await waitFor("the shell asked to re-apply hotkeys", () => e.callsOf("apply_hotkeys").length > applied || undefined);
    expect(main.isClosed()).toBe(false);
  }, T);
});

describe("settings: model", () => {
  test("a key the engine already has is offered, not asked for again", async () => {
    const e = await start({ savedAnthropicKey: true });
    const s = await e.open("settings", "settings.html");
    await s.getByText("Engine connected").waitFor();
    await tab(s, "Model");
    await s.locator('[data-choice="anthropic"]').click();
    // Live bug (PR 199): the saved key showed as saved, yet this screen asked to paste it.
    await s.locator('[data-note="key-saved"]').waitFor();
    await e.shot(s, "settings-saved-key");
    await s.locator('[data-action="use-saved-key"]').click();
    await s.getByText("Engine thinks with Claude (Anthropic).").waitFor();
    await waitFor("the brain saved as the cloud model", () => settingsJson(e).agent === "llm" || undefined);
  }, T);
});

describe("settings: reset", () => {
  test("Reset Engine asks first, then wipes through the shell and restarts", async () => {
    const e = await start();
    e.handlers.set("reset_engine", () => ({ ok: true, failed: [] }));
    const s = await e.open("settings", "settings.html");
    await s.evaluate(() => { (globalThis as unknown as { localStorage: { setItem(k: string, v: string): void } }).localStorage.setItem("e2e-marker", "1"); });
    await tab(s, "About");
    await s.getByRole("button", { name: "Reset Engine…" }).click();
    // First click only explains; nothing is erased yet.
    expect(e.callsOf("reset_engine")).toHaveLength(0);
    await e.shot(s, "settings-reset-confirm");
    await s.getByRole("button", { name: "Erase and restart" }).click();
    await waitFor("finish_reset", () => e.callsOf("finish_reset").length === 1 || undefined);
    expect(e.callsOf("reset_engine")).toHaveLength(1);
    expect(e.callsOf("reset_engine")[0]?.args).toEqual({});
    const marker = await s.evaluate(() => (globalThis as unknown as { localStorage: { getItem(k: string): string | null } }).localStorage.getItem("e2e-marker"));
    expect(marker).toBeNull();
  }, T);
});
