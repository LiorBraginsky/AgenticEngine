import { afterAll, afterEach, expect, test } from "bun:test";
import type { EngineModelsView, SettingsView, SpeechState, VoiceModelsView } from "@agentic/contracts";
import type { Locator, Page, Route } from "playwright-core";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";
import { engineApi } from "../verify/instances.js";
import { openInner, startFull } from "./full-settings.js";
import { fakeVoice, installed } from "./voice-fixture.js";

const T = 60_000;
let engine: Engine | undefined;

afterEach(async () => {
  const e = engine;
  engine = undefined;
  if (e) {
    const errors = [...e.pageErrors.values()].flat();
    await e.stop();
    expect(errors).toStrictEqual([]);
  }
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

async function modelsPage(e: Engine): Promise<Page> {
  const s = await e.open("settings", "settings.html");
  await s.setViewportSize({ width: 720, height: 520 });
  await s.getByText("Engine connected").waitFor();
  await s.locator("#settings-sidebar").getByText("Models", { exact: true }).click();
  await s.locator('[data-service="On this Mac"]').waitFor();
  return s;
}

const words = (row: Locator): Promise<string[]> => row.locator(".ds-job-label, .ds-job-name, .ds-status").allInnerTexts();

test("the band on top follows one click on another model, and the row of this Mac opens a page with its models", async () => {
  const e = (engine = await startFull());
  const s = await modelsPage(e);
  const thinks = s.locator('[data-job="thinks"]');
  expect(await words(thinks)).toEqual(["Thinks", "House model", "studio"]);
  await s.locator('[data-job="speaks"]').getByText("On this Mac").waitFor();
  const listens = await words(s.locator('[data-job="listens"]'));
  expect([listens[0], listens[2], (await words(s.locator('[data-job="speaks"]')))[0]]).toEqual(["Listens", "On this Mac", "Speaks"]);
  const { catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  expect(catalog.voiceModels.find((m) => m.isDefault && m.stage === "stt")?.label).toBe(listens[1]!);
  await openInner(s, "thinks");
  const other = s.getByRole("radio").nth(1);
  const name = await other.locator(".ml-name").innerText();
  await other.click();
  await other.getByText("Answers you").waitFor();
  await s.locator("#settings-back").click();
  await waitFor("the band to follow", async () => (await words(thinks))[1] === name || undefined);

  const block = s.locator("#installed-models-root");
  expect(await block.isVisible()).toBe(false);
  const mac = s.locator('[data-service="On this Mac"]');
  await waitFor("the size on the row", async () => /^Downloaded models take \d+\.\d GB$/.test(await mac.locator(".ds-press-sub").innerText()) || undefined);
  await mac.click();
  await s.locator("#settings-title").getByText("On this Mac").waitFor();
  expect(await block.locator('[data-kind="think"] .em-row[data-model]').count()).toBe(1);
  await block.getByRole("button", { name: "Get more" }).first().click();
  await s.locator("#settings-title").getByText("Get more models").waitFor();
  expect([await s.locator("#settings-back").innerText(), await s.locator('[data-place="mac"]').getAttribute("aria-pressed")]).toEqual(["On this Mac", "true"]);
  await s.locator('.mm-add [data-action="engine-download"]').first().waitFor();
  await s.locator("#settings-back").click();
  expect(await s.locator("#settings-main").evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  await s.locator("#settings-back").click();
  await waitFor("the row focused again", async () => (await mac.evaluate((n) => n === n.ownerDocument.activeElement)) || undefined);
}, T);

test("Delete of a download asks in a window over the page: Escape keeps the model and the place, only a yes frees it", async () => {
  const e = (engine = await startFull());
  const s = await modelsPage(e);
  await s.locator('[data-service="On this Mac"]').click();
  const removed: unknown[] = [];
  await e.context.route((u) => u.pathname === "/settings/engine-models/remove", (route) => {
    removed.push(route.request().postDataJSON());
    return route.fulfill({ status: 500, body: "" });
  });
  const row = s.locator('#installed-models-root [data-kind="think"] .em-row[data-model]');
  const id = await row.getAttribute("data-model");
  const press = row.getByRole("button", { name: /^Delete/ });
  const window = s.getByRole("alertdialog", { name: /^Delete .+\?$/ });
  await press.click();
  await window.getByText(/This frees \d+\.\d GB\./).waitFor();
  expect(await window.getByRole("button", { name: "Cancel" }).evaluate((n) => n === n.ownerDocument.activeElement)).toBe(true);
  await s.keyboard.press("Escape");
  await window.waitFor({ state: "detached" });
  expect([removed, await s.locator("#settings-title").innerText(), await press.evaluate((n) => n === n.ownerDocument.activeElement)]).toEqual([[], "On this Mac", true]);
  await press.click();
  await window.getByRole("button", { name: "Delete", exact: true }).click();
  await waitFor("the request", () => removed.length > 0 || undefined);
  expect(removed).toEqual([{ model: id }]);
}, T);

const isFocused = (at: Locator) => async (): Promise<true | undefined> => (await at.evaluate((n) => n === n.ownerDocument.activeElement)) || undefined;

test("Back from every Get more page of this Mac returns to the button that was pressed, also after a look at the other kind", async () => {
  const e = (engine = await startFull());
  const s = await modelsPage(e);
  await s.locator('[data-service="On this Mac"]').click();
  for (const [kind, title] of [["think", "Get more models"], ["stt", "Get more voice models"], ["tts", "Get more voice models"]] as const) {
    const more = s.locator(`[data-action="more-${kind}"]`);
    await more.click();
    await s.getByRole("heading", { name: title, level: 1 }).waitFor();
    if (kind === "stt") await s.locator("label:visible", { hasText: "Speaking" }).click();
    await s.locator("#settings-back").click();
    await waitFor(`Get more, ${kind}, focused`, isFocused(more));
  }
}, T);

test("a voice delete that Engine refuses keeps the model, and its row says why, also after the next look at the disk", async () => {
  const e = (engine = await startFull());
  const { catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  const ears = catalog.voiceModels.find((m) => m.stage === "stt" && m.sizeMb > 0 && !m.isDefault)!;
  await fakeVoice(e, { states: { [ears.id]: installed(ears.sizeMb) } });
  await e.context.route((u) => u.pathname === "/settings/voice-models/remove", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 409, headers: { "access-control-allow-origin": "*" }, json: { error: "busy", detail: "this model is downloading" } }) : route.fallback()));
  const s = await modelsPage(e);
  await s.locator('[data-service="On this Mac"]').click();
  const row = s.locator(`#installed-models-root [data-model="${ears.id}"]`);
  await row.getByRole("button", { name: /^Delete/ }).click();
  await s.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
  await row.getByRole("alert").getByText("this model is downloading").waitFor();
  await s.waitForResponse((r) => r.url().endsWith("/settings/voice-models") && r.request().method() === "GET");
  await s.waitForResponse((r) => r.url().endsWith("/settings/voice-models") && r.request().method() === "GET");
  expect(await row.getByRole("alert").innerText()).toBe("this model is downloading");
}, T);

test("a chosen voice service that lost its key stays on Listens, and leads to its own page and back", async () => {
  const e = (engine = await startFull());
  const { settings, catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  const paid = catalog.providers.find((p) => p.connection === "api-key" && p.keyProvider !== undefined)!;
  await fakeVoice(e, { services: [{ id: "northwind", label: "Northwind", hears: true, speaks: true, listsVoices: true, key: "missing", connected: true, keyProvider: paid.keyProvider! }] });
  await engineApi(e, "PUT", "/settings", { ...settings, voice: { ...settings.voice, mode: "cloud", cloud: { services: ["northwind"], hear: { service: "northwind" } } } });
  const s = await modelsPage(e);
  await openInner(s, "listens");
  const chosen = s.locator('[data-item="service northwind"]:visible');
  await chosen.getByText("Chosen. Its key is missing").waitFor();
  expect(await chosen.getAttribute("aria-pressed")).toBe("true");
  const fix = s.locator('[name="fix northwind"]:visible');
  await fix.click();
  await waitFor("the way back to Listens", async () => (await s.locator("#settings-back").innerText()) === "Listens" || undefined);
  expect(await s.locator('.st-page[data-tab="service"]').isVisible()).toBe(true);
  await s.locator("#settings-back").click();
  await waitFor("the button it came from focused", isFocused(fix));
}, T);

test("a service chosen on Listens offers its voice in the same notice, and one Undo puts both jobs back", async () => {
  const e = (engine = await startFull({ voice: { enabled: true, mode: "easy", tts: { default: "macos-say", languages: {} } } }));
  await fakeVoice(e, { services: [{ id: "northwind", label: "Northwind", hears: true, speaks: true, listsVoices: true, key: "present", connected: false, starter: { id: "v1", name: "Ada", languages: ["en"] } }] });
  const s = await modelsPage(e);
  await openInner(s, "listens");
  const voice = async () => (await engineApi<SettingsView>(e, "GET", "/settings")).body.settings.voice;
  const before = await voice();
  await s.locator('[data-item="service northwind"]:visible').click();
  await s.getByText("Northwind listens now.").waitFor();
  await s.getByRole("button", { name: "Use its voice too" }).press("Enter");
  await s.getByText("Northwind listens and speaks now.").waitFor();
  expect((await voice()).cloud).toMatchObject({ hear: { service: "northwind" }, speak: { service: "northwind", voice: "v1" } });
  await waitFor("Undo focused", isFocused(s.getByRole("button", { name: "Undo" })));
  await s.keyboard.press("Enter");
  await s.getByText("Undone").waitFor();
  await waitFor("the chosen service focused again", isFocused(s.locator('[data-item="service northwind"]:visible')));
  expect(await voice()).toEqual(before);
}, T);

test("a server renamed with the keyboard leaves the keyboard where it was, renames the page, and Back leads to its row", async () => {
  const e = (engine = await startFull());
  const { settings } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  await engineApi(e, "PUT", "/settings", { ...settings, endpoints: { studio: { baseUrl: "http://127.0.0.1:1234/v1", profile: "generic" } } });
  const s = await modelsPage(e);
  await s.locator('[name="open compat:studio"]').click();
  await s.locator('[name="endpoint-name-studio"]').fill("My Shed");
  await s.keyboard.press("Tab");
  await waitFor("Remove focused", isFocused(s.locator('[name="endpoint-remove-my-shed"]')));
  expect(await s.locator("#settings-title").innerText()).toEndWith("my-shed");
  const name = s.locator('[name="endpoint-name-my-shed"]');
  await name.fill("barn");
  await s.keyboard.press("Enter");
  await waitFor("its name focused", isFocused(s.locator('[name="endpoint-name-barn"]')));
  await s.locator('[name="endpoint-name-barn"]').fill("attic");
  await s.locator("#settings-back").click();
  await waitFor("its row focused", isFocused(s.locator('[name="open compat:attic"]')));
}, T);

test("a switch on the page of a service saves at once and keeps the focus, Undo restores what was there, and after Back the same switch turns it off", async () => {
  const e = (engine = await startFull({ voice: { enabled: true, mode: "easy", tts: { default: "macos-say", languages: {} } } }));
  const { catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  const paid = catalog.providers.find((p) => p.connection === "api-key" && p.suggestedModels.length > 1)!.keyProvider!;
  await fakeVoice(e, { services: [{ id: "northwind", label: "Northwind", keyProvider: paid, hears: true, speaks: false, listsVoices: false, key: "present", connected: false }] });
  const s = await modelsPage(e);
  await s.setViewportSize({ width: 640, height: 480 });
  const saved = async () => (await engineApi<SettingsView>(e, "GET", "/settings")).body.settings;
  const before = await saved();
  const service = s.locator(`[name="open ${paid}"]`);
  await service.click();
  const listens = s.locator('[name="one-key listens"]');
  await listens.focus();
  await s.keyboard.press("Space");
  await s.getByText(/listens now\.$/).waitFor();
  expect((await saved()).voice).toMatchObject({ mode: "cloud", cloud: { hear: { service: "northwind" } } });
  expect([await listens.isChecked(), await isFocused(listens)()]).toEqual([true, true]);
  expect(await s.locator("#settings-main").evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  await s.locator('[name="toast-undo"]').press("Enter");
  await s.getByText("Undone").waitFor();
  expect([await saved(), await listens.isChecked()]).toEqual([before, false]);
  await waitFor("the switch focused", isFocused(listens));
  await s.keyboard.press("Space");
  await s.getByText(/listens now\.$/).waitFor();
  await s.locator("#settings-back").click();
  await s.locator('[name="toast-undo"]').waitFor({ state: "hidden" });
  await service.click();
  await listens.waitFor();
  expect(await listens.isChecked()).toBe(true);
  await listens.click();
  await waitFor("the job back where it was", async () => (await saved()).voice.mode === "easy" || undefined);
  await waitFor("the switch off", async () => !(await listens.isChecked()) || undefined);
}, T);

const overlap = (one: Locator, other: Locator) => async (): Promise<boolean> => {
  const [a, b] = [await one.boundingBox(), await other.boundingBox()];
  if (a === null || b === null) throw new Error("not in the page");
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
};

test.each([[640, 480], [960, 640]])("at %i x %i the notice after a press covers neither the switch that was pressed nor the download it brought", async (width, height) => {
  const e = (engine = await startFull({ voice: { enabled: true, mode: "easy", tts: { default: "macos-say", languages: {} } } }));
  const { catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  const paid = catalog.providers.find((p) => p.connection === "api-key" && p.suggestedModels.length > 1)!.keyProvider!;
  await fakeVoice(e, { services: [{ id: "northwind", label: "Northwind", keyProvider: paid, hears: true, speaks: true, listsVoices: false, key: "present", connected: false, starter: { id: "v1", name: "Ada", languages: ["en"] } }] });
  const s = await modelsPage(e);
  await s.setViewportSize({ width, height });
  await s.locator(`[name="open ${paid}"]`).click();
  const notice = s.locator("[data-toast]");
  for (const [part, said] of [["thinks", "thinks"], ["listens", "listens"], ["speaks", "speaks"], ["listens", "listens"], ["speaks", "speaks"]] as const) {
    const flip = s.locator(`[name="one-key ${part}"]`);
    await flip.evaluate((n) => { n.closest(".sp-row")!.scrollIntoView({ block: "end" }); });
    await flip.click();
    await notice.getByText(new RegExp(` ${said}( and remembers)? now`)).waitFor();
    await waitFor("the switch free", async () => (await flip.getAttribute("aria-busy")) === null || undefined);
    await notice.locator("button").waitFor();
    expect([part, await overlap(notice, flip)()]).toEqual([part, false]);
    for (const button of await s.locator("[data-missing] button").all()) expect([part, await overlap(notice, button)()]).toEqual([part, false]);
  }
}, T);

interface Frames { requestAnimationFrame(next: () => void): void }
interface Watched { seen: Set<string>; stop: boolean }

test.each([[640, 480], [840, 560], [960, 640]])("at %i x %i nothing under the pointer moves when a switch is pressed, taken back or refused", async (width, height) => {
  const e = (engine = await startFull({ voice: { enabled: true, mode: "easy", tts: { default: "macos-say", languages: { uk: "macos-say" } } } }));
  const { catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  const paid = catalog.providers.find((p) => p.connection === "api-key" && p.suggestedModels.length > 1)!.keyProvider!;
  await fakeVoice(e, { services: [{ id: "northwind", label: "Northwind", keyProvider: paid, hears: true, speaks: true, listsVoices: false, key: "present", connected: false, starter: { id: "v1", name: "Ada", languages: ["en"] } }] });
  let isRefusing = false;
  await e.context.route((u) => u.pathname === "/settings", (route) => (isRefusing && route.request().method() === "PUT" ? route.fulfill({ status: 400, headers: { "access-control-allow-origin": "*" }, json: { issues: ["voice.cloud: this service did not accept the change, so nothing was saved"] } }) : route.fallback()));
  const s = await modelsPage(e);
  await s.setViewportSize({ width, height });
  await s.locator(`[name="open ${paid}"]`).click();
  const places = async (act: () => Promise<void>): Promise<string[]> => {
    const watched = await s.locator("[data-one-key]").evaluateHandle((box) => {
      const page = globalThis as unknown as Frames;
      const w: Watched = { seen: new Set(), stop: false };
      const look = (): void => {
        w.seen.add([...box.querySelectorAll('[role="switch"]')].map((n) => `${(n.getAttribute("name") ?? "").replace("one-key ", "")} ${Math.round(n.getBoundingClientRect().top)}`).join(", "));
        if (!w.stop) page.requestAnimationFrame(look);
      };
      look();
      return w;
    });
    await act();
    return watched.evaluate(async (w) => {
      const page = globalThis as unknown as Frames;
      await new Promise<void>((resolve) => { page.requestAnimationFrame(() => { page.requestAnimationFrame(() => { resolve(); }); }); });
      w.stop = true;
      return [...w.seen];
    });
  };
  const press = async (part: string, said: string | RegExp): Promise<void> => {
    const { x, y, width: w, height: h } = (await s.locator(`[name="one-key ${part}"]`).boundingBox())!;
    await s.mouse.click(x + w / 2, y + h / 2);
    await s.locator("[data-one-key], [data-toast]").getByText(said).first().waitFor();
    await waitFor("the switch free", async () => (await s.locator("[data-one-key] [aria-busy]").count()) === 0 || undefined);
  };
  await s.locator('[name="one-key listens"]').waitFor();
  for (const part of ["thinks", "listens", "speaks", "listens", "speaks"]) {
    await s.locator(`[name="one-key ${part}"]`).evaluate((n) => { n.closest(".sp-row")!.scrollIntoView({ block: "end" }); });
    const [, ...moved] = await places(() => press(part, new RegExp(` ${part}( and remembers)? now\\.`)));
    expect([part, ...moved]).toEqual([part]);
  }
  await s.locator('[name="toast-undo"]').focus();
  const [, ...afterUndo] = await places(async () => { await s.keyboard.press("Enter"); await s.getByText("Undone").waitFor(); });
  expect(afterUndo).toEqual([]);
  for (const part of ["listens", "speaks", "listens"]) {
    await s.locator(`[name="one-key ${part}"]`).evaluate((n) => { n.closest(".sp-row")!.scrollIntoView({ block: "start" }); });
    const [, ...moved] = await places(() => press(part, new RegExp(` ${part}( and remembers)? now\\.`)));
    expect(["at the top of the window", part, ...moved]).toEqual(["at the top of the window", part]);
  }
  isRefusing = true;
  const [, ...refused] = await places(() => press("listens", "Not saved. voice.cloud"));
  expect(refused).toEqual([]);
}, T);

test("search finds services and models by name, and each leads to its own page", async () => {
  const e = (engine = await startFull());
  const s = await modelsPage(e);
  const { catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  const own = (await engineApi<EngineModelsView>(e, "GET", "/settings/engine-models")).body.models;
  const here = own.find((m) => m.recommended) ?? own[0]!;
  const elsewhere = own.find((m) => m.id !== here.id)!;
  const paid = catalog.providers.find((p) => p.connection === "api-key" && p.keyProvider !== undefined && p.name !== undefined && p.endpoint === undefined)!;
  const ears = catalog.voiceModels.find((m) => m.stage === "stt" && m.sizeMb > 0 && m.isDefault)!;
  const system = catalog.voiceModels.find((m) => m.stage === "tts" && m.sizeMb === 0)!;
  const lead = { [paid.name!]: paid.name!, "House model": "Thinks", [here.name]: "On this Mac", [elsewhere.name]: "Get more models", [ears.label]: "Get more voice models", [system.label]: "Speaks" };
  for (const [typed, title] of Object.entries(lead)) {
    await s.locator('#settings-sidebar .ds-side-item[data-id="look"]').click();
    await s.getByPlaceholder("Find a setting").fill(typed.toUpperCase());
    const found = s.getByRole("option").filter({ hasText: typed }).first();
    await found.click();
    expect({ typed, title: await s.getByRole("heading", { level: 1 }).innerText() }).toEqual({ typed, title });
  }
  await waitFor("the voice of macOS focused", async () => (await s.locator(`[data-item="voice ${system.id}"]:visible`).evaluate((n) => n === n.ownerDocument.activeElement)) || undefined);
}, T);

test("Listens and Speaks open from the band: a choice says beforehand that Voice leaves Easy, is saved, and shows in the Voice tab; the old link to the voice models lands on the new page", async () => {
  const e = (engine = await startFull({ voice: { enabled: true, mode: "easy", tts: { default: "macos-say", languages: {} } } }));
  const s = await modelsPage(e);
  await s.setViewportSize({ width: 640, height: 480 });
  await openInner(s, "speaks");
  await s.getByText("Choosing a model turns Easy off").and(s.locator(":visible")).waitFor();
  await s.locator('[data-item="voice macos-say"]:visible').click();
  const voice = async () => (await engineApi<SettingsView>(e, "GET", "/settings")).body.settings.voice;
  await waitFor("Manual saved", async () => (await voice()).mode === "manual" || undefined);
  expect((await voice()).tts.languages.en).toBe("macos-say");
  expect(await s.locator("#settings-main").evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  await s.locator("#settings-back").click();
  await waitFor("the row it came from focused", async () => (await s.locator('[data-job="speaks"]').evaluate((n) => n.contains(n.ownerDocument.activeElement))) || undefined);
  await s.locator('#settings-sidebar .ds-side-item[data-id="voice"]').click();
  await openInner(s, "languages");
  expect(await s.locator('[name="menu speak en"]').innerText()).toContain("macOS system voice");
  await s.evaluate(`window.__TAURI_INTERNALS__.invoke("plugin:event|emit_to", { target: { kind: "AnyLabel", label: "settings" }, event: "settings://focus", payload: { section: "voice-models" } })`);
  await s.getByRole("heading", { name: "Get more voice models", level: 1 }).waitFor();
}, T);

test("the page of this Mac, opened before Engine has read what is here, lists the models once it has", async () => {
  const e = (engine = await startFull());
  const { promise: read, resolve: hasRead } = Promise.withResolvers<undefined>();
  await e.context.route((u) => u.pathname === "/settings/engine-models", async (route) => {
    await read;
    await route.fallback();
  });
  const s = await modelsPage(e);
  await s.locator('[data-service="On this Mac"]').click();
  await s.locator("#settings-title").getByText("On this Mac").waitFor();
  const here = s.locator('#installed-models-root [data-kind="think"] .em-row[data-model]');
  expect(await here.count()).toBe(0);
  hasRead(undefined);
  await here.first().waitFor();
}, T);

test("Change key is its own page: it saves through the key route, the page never keeps the key, and it leads back to the service", async () => {
  const e = (engine = await startFull());
  const bodies: unknown[] = [];
  await e.context.route((u) => u.pathname === "/settings/key", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    bodies.push(route.request().postDataJSON());
    const view = await (await route.fetch({ url: `http://127.0.0.1:${e.port}/settings`, method: "GET" })).json() as SettingsView;
    const keys = view.status.keys.map((k) => (k.provider === "compat:studio" ? { ...k, state: "present" } : k));
    return route.fulfill({ json: { ...view, status: { ...view.status, keys } }, headers: { "access-control-allow-origin": "*" } });
  });
  const s = await modelsPage(e);
  await s.locator('[data-service="studio"]').click();
  await s.getByRole("button", { name: "Change key" }).click();
  await s.getByRole("heading", { name: "Change key", exact: true, level: 1 }).waitFor();
  expect(await s.locator("#settings-back").innerText()).toBe("studio");
  await s.locator("#settings-back").click();
  await waitFor("the button it came from focused", async () => (await s.getByRole("button", { name: "Change key" }).evaluate((n) => n === n.ownerDocument.activeElement)) || undefined);
  await s.getByRole("button", { name: "Change key" }).click();
  const field = s.locator('[name="setup-key"]');
  await waitFor("the field focused", async () => (await field.evaluate((n) => n === n.ownerDocument.activeElement)) || undefined);
  await field.fill("only a");
  await s.evaluate("window.dispatchEvent(new Event('focus'))");
  await s.getByText("Engine connected").waitFor();
  expect(await field.inputValue()).toBe("only a");
  await field.fill("only a test");
  await field.press("Enter");
  await s.getByText("New key saved.").waitFor();
  expect(await field.count()).toBe(0);
  expect(bodies).toEqual([{ provider: "compat:studio", value: "only a test", address: "https://models.invalid/v1" }]);
  expect(await s.content()).not.toContain("only a test");
  expect((await engineApi<SettingsView>(e, "GET", "/settings")).body.settings.models.brain).toEndWith("house-model@studio");
}, T);

test("Connect a service is a page: a service connected there is told to work, stands in the list and is not offered again", async () => {
  const e = (engine = await Engine.start());
  let stored = "";
  const json = async (route: Route, method = "GET"): Promise<void> => {
    const response = await route.fetch({ url: `http://127.0.0.1:${e.port}/settings`, method });
    const view = await response.json() as SettingsView;
    await route.fulfill({ response, json: { ...view, keyEntry: true, status: { ...view.status, runningAgent: "llm", overriddenByEnv: [], keys: view.status.keys.map((k) => ({ ...k, state: k.provider === stored ? "present" : "missing" })) } } });
  };
  await e.context.route((u) => u.pathname === "/settings", (route) => (["GET", "PUT"].includes(route.request().method()) ? json(route, route.request().method()) : route.fallback()));
  await e.context.route((u) => u.pathname === "/settings/key", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    stored = (route.request().postDataJSON() as { provider: string }).provider;
    return json(route);
  });
  await e.context.route((u) => u.pathname === "/settings/remote-models", (route) => route.fulfill({ json: { reachable: true, models: [] } }));
  const s = await modelsPage(e);
  expect(await s.locator("[data-service]:visible").count()).toBe(1);
  await s.locator("[data-action=connect]").click();
  const first = s.locator("[data-item]:visible").first();
  const id = (await first.getAttribute("data-item"))!;
  await first.click();
  await s.locator('[data-note="changes"]').waitFor();
  await s.locator('[name="setup-key"]').fill("only a test");
  await s.locator('[name="setup-key"]').press("Enter");
  await s.getByText(/^✓ Connected\./).waitFor();
  expect(stored).toBe(id);
  await s.locator("#settings-back").click();
  await s.getByText("One key can think, listen and speak").waitFor();
  expect(await s.locator(`[data-item="${id}"]:visible`).count()).toBe(0);
  await s.locator("#settings-back").click();
  await s.locator(`[data-item="${id}"]:visible`).waitFor();
}, T);

async function takesKey(e: Engine, paid: string): Promise<void> {
  let isStored = false;
  const json = async (route: Route, method: string): Promise<void> => {
    const response = await route.fetch({ url: `http://127.0.0.1:${e.port}/settings`, method });
    const view = await response.json() as SettingsView;
    await route.fulfill({ response, json: { ...view, keyEntry: true, status: { ...view.status, keys: view.status.keys.map((k) => (k.provider === paid ? { ...k, state: isStored ? "present" : "missing" } : k)) } } });
  };
  await e.context.route((u) => u.pathname === "/settings", (route) => (["GET", "PUT"].includes(route.request().method()) ? json(route, route.request().method()) : route.fallback()));
  await e.context.route((u) => u.pathname === "/settings/key", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    isStored = true;
    return json(route, "GET");
  });
  await e.context.route((u) => u.pathname === "/settings/remote-models", (route) => route.fulfill({ json: { reachable: true, models: [] } }));
}

test("right after a key was added, the line that says so gets shorter with Thinks, and the switches stay where they are", async () => {
  const e = (engine = await startFull());
  const { catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  const paid = catalog.providers.find((p) => p.connection === "api-key" && p.suggestedModels.length > 1)!.keyProvider!;
  await takesKey(e, paid);
  const s = await modelsPage(e);
  await s.setViewportSize({ width: 640, height: 480 });
  await s.locator("[data-action=connect]").click();
  await s.locator(`[data-item="${paid}"]:visible`).click();
  await s.locator('[name="setup-key"]').fill("only a test");
  await s.locator('[name="setup-key"]').press("Enter");
  const connected = s.locator('[data-note="connected"]');
  await connected.getByText("Nothing answers you until you switch the model").waitFor();
  await s.locator('[name="set none"]').click();
  const thinks = s.locator('[name="one-key thinks"]');
  await thinks.scrollIntoViewIfNeeded();
  const before = await thinks.boundingBox();
  await thinks.click();
  await connected.getByText("answers you now").waitFor();
  await s.getByText(/thinks and remembers now\.$/).waitFor();
  expect(await thinks.boundingBox()).toEqual(before);
}, T);

test.each([[960, 640], [640, 480]])("at %i x %i a double press on a ready set gives its jobs once and touches no switch that came under the pointer", async (width, height) => {
  const e = (engine = await startFull({ voice: { enabled: true, mode: "easy", tts: { default: "macos-say", languages: {} } } }));
  const { catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  const paid = catalog.providers.find((p) => p.connection === "api-key" && p.suggestedModels.length > 1)!.keyProvider!;
  await takesKey(e, paid);
  await fakeVoice(e, { services: [{ id: "northwind", label: "Northwind", keyProvider: paid, hears: true, speaks: true, listsVoices: false, key: "present", connected: false, starter: { id: "v1", name: "Ada", languages: ["en"] } }] });
  const s = await modelsPage(e);
  await s.setViewportSize({ width, height });
  await s.locator("[data-action=connect]").click();
  await s.locator(`[data-item="${paid}"]:visible`).click();
  await s.locator('[name="setup-key"]').fill("only a test");
  await s.locator('[name="setup-key"]').press("Enter");
  const saved = async (): Promise<SettingsView["settings"]> => (await engineApi<SettingsView>(e, "GET", "/settings")).body.settings;
  const before = await saved();
  const sets = s.locator("[data-set]");
  const both = s.locator('[name="set voice"]');
  await both.waitFor();
  expect(await sets.count()).toBe(4);
  const heights = await s.locator(".sp-set-lines > span").evaluateAll((all) => all.map((n) => Math.round(n.getBoundingClientRect().height)));
  expect({ each: [...new Set(heights)].length, isOneLine: heights[0]! < 24 }).toEqual({ each: 1, isOneLine: true });
  await both.evaluate((n) => { n.scrollIntoView({ block: "center" }); });
  const box = (await both.boundingBox())!;
  const at = [box.x + box.width - 14, box.y + box.height / 2] as const;
  await s.mouse.click(...at);
  await sets.first().waitFor({ state: "detached" });
  await s.mouse.click(...at, { clickCount: 2 });
  await s.getByText(/listens and speaks now\.$/).waitFor();
  expect((await saved()).voice).toMatchObject({ mode: "cloud", cloud: { hear: { service: "northwind" }, speak: { service: "northwind", voice: "v1" } } });
  expect(await s.locator('[data-one-key] [role="switch"]').evaluateAll((all) => all.map((n) => n.matches(":checked")))).toEqual([false, true, true, false]);
  await s.locator('[name="toast-undo"]').press("Enter");
  await s.getByText("Undone").waitFor();
  expect([await saved(), await sets.count()]).toEqual([before, 0]);
}, T);

test.each([[960, 720], [640, 480]])("at %i x %i the page opens with who pays, the download and Voice being off in sight, and a refused set says so in its row", async (width, height) => {
  const e = (engine = await startFull({ voice: { enabled: false, mode: "easy", tts: { default: "macos-say", languages: {} } } }));
  const { settings, catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  await engineApi(e, "PUT", "/settings", { ...settings, voice: { ...settings.voice, enabled: false } });
  const paid = catalog.providers.find((p) => p.connection === "api-key" && p.suggestedModels.length > 1)!.keyProvider!;
  await takesKey(e, paid);
  await fakeVoice(e, { services: [{ id: "northwind", label: "Northwind", keyProvider: paid, hears: true, speaks: true, listsVoices: false, key: "present", connected: false, starter: { id: "v1", name: "Ada", languages: ["en"] } }] });
  const s = await modelsPage(e);
  await s.setViewportSize({ width, height });
  await s.locator("[data-action=connect]").click();
  await s.locator(`[data-item="${paid}"]:visible`).click();
  await s.locator('[name="setup-key"]').fill("only a test");
  await s.locator('[name="setup-key"]').press("Enter");
  const set = s.locator('[name="set voice"]');
  await set.waitFor();
  const isInSight = (at: Locator): Promise<boolean> => at.evaluate((n) => {
    const [line, page] = [n, n.ownerDocument.getElementById("settings-main")!].map((x) => x.getBoundingClientRect());
    return line!.height > 0 && line!.top >= page!.top && line!.bottom <= Math.min(page!.bottom, n.ownerDocument.defaultView!.innerHeight);
  });
  expect(await s.locator("#settings-main").evaluate((n) => n.scrollTop)).toBe(0);
  const first = set.getByText(/^\d+ MB to download\. Voice off$/);
  await first.waitFor();
  expect([await isInSight(first), await isInSight(s.getByText("Any cost goes to your key", { exact: true }))]).toEqual([true, true]);
  await e.context.route((u) => u.pathname === "/settings", (route) => (route.request().method() === "PUT" ? route.fulfill({ status: 400, headers: { "access-control-allow-origin": "*" }, json: { issues: ["refused"] } }) : route.fallback()));
  await set.click();
  const refused = set.getByText("Not saved", { exact: true });
  await refused.waitFor();
  expect(await isInSight(refused)).toBe(true);
}, T);

test("a model whose key is gone: the band says it, and Add a key opens the page of its own service at the field", async () => {
  const e = (engine = await startFull());
  await e.context.route((u) => u.pathname === "/settings", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch({ url: `http://127.0.0.1:${e.port}/settings` });
    const view = await res.json() as { status: object };
    return route.fulfill({ response: res, json: { ...view, keyEntry: true, status: { ...view.status, runningAgent: "llm", overriddenByEnv: [] } } });
  });
  const s = await modelsPage(e);
  const thinks = s.locator('[data-job="thinks"]');
  await thinks.getByText("No key. Connect its service again first").waitFor();
  expect((await words(thinks))[1]).toBe("House model");
  await thinks.getByRole("button", { name: "Add a key" }).click();
  await s.locator("#settings-title").getByText("studio").waitFor();
  const field = s.locator('[name="setup-key"]');
  await waitFor("the field focused", async () => (await field.evaluate((n) => n === n.ownerDocument.activeElement)) || undefined);
}, T);

const askToFixKey = (s: Page): Promise<unknown> => s.evaluate(`window.__TAURI_INTERNALS__.invoke("plugin:event|emit_to", { target: { kind: "AnyLabel", label: "settings" }, event: "settings://focus", payload: { section: "quick-setup" } })`);

async function answeringWithKey(e: Engine, state: "present" | "denied"): Promise<string> {
  const { catalog } = (await engineApi<SettingsView>(e, "GET", "/settings")).body;
  const paid = catalog.providers.find((p) => p.keyProvider !== undefined && p.account !== undefined && p.endpoint === undefined)!;
  await answeringWith(e, (view) => ({
    ...view,
    settings: { ...view.settings, agent: "llm", models: { ...view.settings.models, brain: `${paid.vendor}:${paid.suggestedModels[0]!}` } },
    status: { ...view.status, runningAgent: "llm", overriddenByEnv: [], keys: view.status.keys.map((k) => ({ ...k, state: k.provider === paid.keyProvider ? state : "missing" })) },
  }));
  return paid.keyProvider!;
}

test("the link from a refused key opens the page of the service that answers, as soon as the service says so", async () => {
  const e = (engine = await Engine.start());
  const provider = await answeringWithKey(e, "present");
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  await e.context.route((u) => u.pathname === "/settings/remote-models", async (route) => {
    asked.resolve();
    await answer.promise;
    await route.fulfill({ json: { reachable: false, reason: "key_refused" } });
  });
  const s = await e.open("settings", "settings.html#quick-setup");
  await asked.promise;
  expect(await s.locator("#settings-title").innerText()).toBe("Connect a service");
  answer.resolve();
  await s.locator(`[data-key]:visible`).getByText("Key refused").waitFor();
  await s.locator(`[data-terms="${provider}"]:visible`).waitFor();
  await s.locator("#settings-back").click();
  await s.locator('[data-job="thinks"]').waitFor();
  await askToFixKey(s);
  await s.locator(`[data-key]:visible`).getByText("Key refused").waitFor();
}, T);

test("the link from a key the Keychain denies opens its service; a key that works leaves Connect a service open", async () => {
  const e = (engine = await Engine.start());
  const provider = await answeringWithKey(e, "denied");
  const s = await e.open("settings", "settings.html#quick-setup");
  await s.locator(`[data-key]:visible`).getByText("Keychain denied access").waitFor();
  await s.locator(`[data-terms="${provider}"]:visible`).waitFor();
  await answeringWithKey(e, "present");
  const answered = Promise.withResolvers<void>();
  await e.context.route((u) => u.pathname === "/settings/remote-models", async (route) => {
    await route.fulfill({ json: { reachable: true, models: [] } });
    answered.resolve();
  });
  await s.reload();
  await answered.promise;
  await s.getByText("Engine connected").waitFor();
  expect(await s.locator("#settings-title").innerText()).toBe("Connect a service");
}, T);

test("list rows: no line above the first one, and the section Memory focuses is tinted", async () => {
  const e = (engine = await startFull());
  const s = await modelsPage(e);
  await openInner(s, "get-models");
  const list = s.locator(".mm-add .ml-list");
  await list.getByRole("checkbox").first().waitFor();
  const lines = await list.evaluate((n) => {
    const row = n.querySelector(".ml-row")!;
    n.prepend(row);
    const view = n.ownerDocument.defaultView!;
    return [row, n.querySelectorAll(".ml-row")[1]!].map((r) => view.getComputedStyle(r, "::before").content !== "none");
  });
  expect(lines).toEqual([false, true]);

  const m = await e.open("memory", "memory.html");
  const section = m.locator(".mem-section").nth(1);
  const back = (): Promise<string> => section.evaluate((n) => n.ownerDocument.defaultView!.getComputedStyle(n).backgroundColor);
  const rest = await back();
  await m.locator(".mem-section").first().focus();
  await m.keyboard.press("Tab");
  expect(await section.evaluate((n) => n === n.ownerDocument.activeElement)).toBe(true);
  expect(await back()).not.toBe(rest);
}, T);

async function answeringWith(e: Engine, change: (view: SettingsView) => SettingsView): Promise<void> {
  await e.context.route((u) => u.pathname === "/settings", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch({ url: `http://127.0.0.1:${e.port}/settings` });
    return route.fulfill({ response: res, json: change(await res.json() as SettingsView) });
  });
}

async function speaking(e: Engine, speech: () => SpeechState): Promise<void> {
  const { body } = await engineApi<VoiceModelsView>(e, "GET", "/settings/voice-models");
  await e.context.route((u) => u.pathname === "/settings/voice-models", (route) => (route.request().method() === "GET" ? route.fulfill({ json: { ...body, speech: speech() } }) : route.fallback()));
}

test("with nothing downloaded and a cloud model, the page offers no local model until the row of this Mac is opened", async () => {
  const e = (engine = await Engine.start());
  const s = await modelsPage(e);
  expect(await s.locator("#installed-models-root").isVisible()).toBe(false);
  expect(await s.locator(".em-row[data-model]:visible").count()).toBe(0);
  expect((await engineApi<VoiceModelsView>(e, "GET", "/settings/voice-models")).body.speech).toBe("off");
  await s.locator('[data-job="listens"]').getByText("Voice is off").waitFor();
  expect(await words(s.locator('[data-job="listens"]'))).toEqual(["Listens", "Voice is off"]);
  await s.locator('[data-service="On this Mac"]').click();
  await s.locator('[data-action="recheck"]').waitFor();
}, T);

test("a local model that thinks is named in the band, with the models that listen and speak under it, at any width", async () => {
  const e = (engine = await startFull());
  await answeringWith(e, (view) => {
    const server = view.catalog.localServers![0]!;
    const ref = `openai-compat:house-mini@${server.name}`;
    return {
      ...view,
      settings: { ...view.settings, models: { ...view.settings.models, brain: ref }, myModels: [{ ref, name: "House mini" }] },
      status: { ...view.status, runningAgent: "llm", overriddenByEnv: [] },
    };
  });
  await speaking(e, () => ({ hears: { name: "House ears" }, hearsAgain: [], speaks: [{ langs: ["en"], model: { name: "House voice" } }] }));
  const s = await modelsPage(e);
  await s.locator("[data-job]").getByText("House voice").waitFor();
  await s.locator('[data-job="thinks"]').getByText("House mini").waitFor();
  const jobs = s.locator("[data-job]");
  expect(await Promise.all([0, 1, 2].map((i) => words(jobs.nth(i))))).toEqual([["Thinks", "House mini", "On this Mac"], ["Listens", "House ears", "On this Mac"], ["Speaks", "House voice", "On this Mac"]]);
  for (const width of [960, 640]) {
    await s.setViewportSize({ width, height: 720 });
    const at = await jobs.evaluateAll((all) => all.map((n) => { const { x, y } = n.getBoundingClientRect(); return { x, y }; }));
    expect([new Set(at.map((p) => p.x)).size, at[0]!.y < at[1]!.y && at[1]!.y < at[2]!.y]).toEqual([1, true]);
    expect(await s.locator("#settings-main").evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true);
  }
}, T);

test("what happens elsewhere shows while the page is open: a download that started, a voice model that changed", async () => {
  const e = (engine = await startFull());
  let ears = "Old ears";
  await speaking(e, () => ({ hears: { name: ears }, hearsAgain: [], speaks: [{ langs: ["en"], model: { name: "House voice" } }] }));
  const s = await modelsPage(e);
  await s.locator("[data-job]").getByText("Old ears").waitFor();
  const models = (await engineApi<EngineModelsView>(e, "GET", "/settings/engine-models")).body;
  const [first] = models.models;
  await e.context.route((u) => u.pathname === "/settings/engine-models", (route) => route.fulfill({ json: { ...models, canDownload: true, usedBytes: 0, states: { ...models.states, [first!.id]: { state: "downloading", bytes: first!.bytes, done: 1 } } } }));
  ears = "New ears";
  await s.locator("[data-job]").getByText("New ears").waitFor();
  await s.locator('[data-service="On this Mac"]').getByText("Downloading a model").waitFor();
}, T);

test("a page that opens on Models with no model says so on top, and its button leads to Connect a service", async () => {
  const e = (engine = await startFull());
  const s = await modelsPage(e);
  await answeringWith(e, (view) => ({ ...view, settings: { ...view.settings, models: { brain: null, fast: null, memory: null }, myModels: [] }, status: { ...view.status, runningAgent: "llm", overriddenByEnv: [] } }));
  await s.reload();
  const thinks = s.locator('[data-job="thinks"][data-ok="false"]');
  await thinks.waitFor();
  expect((await words(thinks))[1]).toBe("No model yet");
  await thinks.getByRole("button", { name: "Connect a service" }).click();
  await s.locator("#settings-title").getByText("Connect a service").waitFor();
  expect(await s.locator("[data-item]:visible").count()).toBeGreaterThan(1);
}, T);

test("a local model whose app was closed answers again once the person opens it and comes back to the window", async () => {
  const e = (engine = await startFull());
  let open = false;
  await e.context.route((u) => u.pathname === "/settings/local-models", (route) => route.fulfill({ json: open ? { reachable: true, models: ["house-mini"] } : { reachable: false, reason: "unreachable" } }));
  await answeringWith(e, (view) => {
    const ref = `openai-compat:house-mini@${view.catalog.localServers![0]!.name}`;
    return { ...view, settings: { ...view.settings, models: { ...view.settings.models, brain: ref }, myModels: [{ ref, name: "House mini" }] }, status: { ...view.status, runningAgent: "llm", overriddenByEnv: [] } };
  });
  const s = await modelsPage(e);
  const thinks = s.locator('[data-job="thinks"]');
  await thinks.getByText("is not running").waitFor();
  open = true;
  await s.evaluate("window.dispatchEvent(new Event('focus'))");
  await s.locator('[data-job="thinks"][data-ok="true"]').waitFor();
}, T);

test("at 640 x 480 a person pauses a model on the page Tasks: Engine keeps it, Thinks and the palette say so, and Undo brings it back", async () => {
  const e = (engine = await startFull());
  const stored = async () => (await engineApi<SettingsView>(e, "GET", "/settings")).body.settings.myModels ?? [];
  const [, other, third] = await stored();
  const s = await modelsPage(e);
  await s.setViewportSize({ width: 640, height: 480 });
  const band = s.locator('[data-job="tasks"]');
  expect(await words(band)).toEqual(["Tasks", "3 models"]);
  await openInner(s, "model-tasks");
  const row = s.locator(`#settings-main .tm-row[data-model="${other!.ref}"]:visible`);
  await row.getByRole("button", { name: `Pause ${other!.name}` }).click();
  await row.getByText("Paused", { exact: true }).waitFor();
  expect((await stored())[1]).toMatchObject({ ref: other!.ref, paused: true });
  const fits = (): Promise<boolean> => s.locator("#settings-main").evaluate((n) => n.scrollWidth <= n.clientWidth);
  expect([await fits(), await row.getByRole("button", { name: `Resume ${other!.name}` }).evaluate((n) => n === n.ownerDocument.activeElement)]).toEqual([true, true]);
  await s.locator("#settings-back").click();
  await waitFor("the band to count one less", async () => (await words(band))[1] === "2 models" || undefined);

  await openInner(s, "thinks");
  const pick = s.getByRole("radio", { name: new RegExp(other!.name) });
  expect([await pick.getAttribute("aria-disabled"), await pick.locator(".mm-now").innerText(), await fits()]).toEqual(["true", "Paused", true]);
  const [title, state] = await Promise.all([pick.locator(".ml-name").boundingBox(), pick.locator(".mm-now").boundingBox()]);
  expect(state!.y).toBeGreaterThanOrEqual(title!.y + title!.height);
  const main = await e.open("main", "index.html");
  await main.getByRole("combobox", { name: /^Model:/ }).click();
  const option = main.getByRole("option", { name: new RegExp(other!.name) });
  await option.getByText("Paused").waitFor();
  expect(await option.getAttribute("aria-disabled")).toBe("true");

  await s.locator("#settings-back").click();
  await openInner(s, "model-tasks");
  await row.getByRole("button", { name: `Resume ${other!.name}` }).click();
  await s.locator("[data-toast]").getByText(`${other!.name} works again.`).waitFor();
  const away = s.locator(`#settings-main .tm-row[data-model="${third!.ref}"]:visible`);
  await away.getByRole("button", { name: `Remove ${third!.name}` }).click();
  await away.waitFor({ state: "detached" });
  expect((await stored()).slice(1)).toEqual([other!, { ...third!, tasks: false }]);
  await s.getByRole("button", { name: "Undo" }).click();
  await away.waitFor();
  expect(await stored()).toHaveLength(3);
}, T);

test("on Tasks a person chooses how hard tasks think: Engine keeps it, the mode of tasks stays, and the choice is there after a new start", async () => {
  const e = (engine = await startFull());
  const stored = async () => (await engineApi<SettingsView>(e, "GET", "/settings")).body.settings.tasks;
  const before = await stored();
  const s = await modelsPage(e);
  await openInner(s, "model-tasks");
  const strength = s.getByRole("radiogroup", { name: "How hard it thinks" });
  expect(await strength.getByRole("radio", { name: "Quick" }).isChecked()).toBe(true);
  await strength.getByRole("radio", { name: "Careful" }).click();
  await s.getByText("For background tasks. Slowest, costs most").waitFor();
  await waitFor("Careful to be kept", async () => (await stored())?.thinking === "careful" || undefined);
  expect(await stored()).toEqual({ ...before!, thinking: "careful" });
  await s.reload();
  await openInner(s, "model-tasks");
  await s.getByRole("radio", { name: "Careful" }).and(s.locator(":checked")).waitFor();
}, T);

async function pressTwice(s: Page, at: Locator, answered: () => Promise<void>): Promise<void> {
  const box = (await at.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await s.mouse.click(x, y);
  await answered();
  await s.mouse.click(x, y, { clickCount: 2 });
}

test("on Thinks a press just beside Pause or Remove chooses no model, and a double press pauses or removes only once", async () => {
  const e = (engine = await startFull());
  const settings = async () => (await engineApi<SettingsView>(e, "GET", "/settings")).body.settings;
  const before = await settings();
  const [, other] = before.myModels ?? [];
  const s = await modelsPage(e);
  await openInner(s, "thinks");
  const row = s.locator(".mm-row:visible").filter({ has: s.locator(`[data-model="${other!.ref}"]`) });
  const inRow = (name: string): Locator => row.getByRole("button", { name: `${name} ${other!.name}` });
  const [pause, remove, whole] = await Promise.all([inRow("Pause").boundingBox(), inRow("Remove").boundingBox(), row.boundingBox()]);
  const between = (pause!.x + pause!.width + remove!.x) / 2;
  const middle = whole!.y + whole!.height / 2;
  for (const [x, y] of [[between, middle], [pause!.x + 4, whole!.y + 2], [remove!.x + 4, whole!.y + whole!.height - 2], [pause!.x - 5, middle]] as const) await s.mouse.click(x, y);
  await pressTwice(s, inRow("Pause"), () => inRow("Resume").waitFor());
  await s.locator("[data-toast]").getByText(`${other!.name} is paused.`).waitFor();
  await s.waitForLoadState("networkidle");
  expect(await settings()).toEqual({ ...before, myModels: before.myModels!.map((m) => (m.ref === other!.ref ? { ...m, paused: true } : m)) });
  await pressTwice(s, inRow("Remove"), () => row.waitFor({ state: "detached" }));
  await s.waitForLoadState("networkidle");
  expect((await settings()).myModels?.map((m) => m.ref)).toEqual(before.myModels!.filter((m) => m.ref !== other!.ref).map((m) => m.ref));
  await s.getByRole("button", { name: "Undo" }).press("Enter");
  await row.waitFor();
}, T);

test("on Thinks a press on the words of the tools switch counts right after a model was paused", async () => {
  const e = (engine = await startFull());
  const s = await modelsPage(e);
  await openInner(s, "thinks");
  const words = s.getByText(/can use Engine's tools$/);
  const box = s.locator('[name="my-model-tools"]');
  const was = await box.isChecked();
  await s.getByRole("button", { name: /^Pause / }).first().click();
  await s.getByRole("button", { name: /^Resume / }).waitFor();
  await waitFor("the switch to be ready", async () => (await box.isEnabled()) || undefined);
  const now = (await words.boundingBox())!;
  await s.mouse.click(now.x + 10, now.y + now.height / 2);
  await waitFor("the switch to change", async () => (await box.isChecked()) !== was || undefined);
}, T);

test("on Tasks a double press on Pause pauses the model and leaves it paused", async () => {
  const e = (engine = await startFull());
  const s = await modelsPage(e);
  await openInner(s, "model-tasks");
  const row = s.locator("#settings-main .tm-row:visible").nth(1);
  await pressTwice(s, row.getByRole("button", { name: /^Pause / }), () => row.getByRole("button", { name: /^Resume / }).waitFor());
  await s.locator("[data-toast]").getByText("is paused.").waitFor();
  await s.waitForLoadState("networkidle");
  expect(await row.getByRole("button", { name: /^(Pause|Resume) / }).innerText()).toBe("Resume");
}, T);

test("with nothing on this Mac, the line under each of its headings is as long as the others", async () => {
  const e = (engine = await Engine.start());
  await fakeVoice(e, { states: {} });
  const here = (await engineApi<EngineModelsView>(e, "GET", "/settings/engine-models")).body;
  await e.context.route((u) => u.pathname === "/settings/engine-models", (route) => route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { ...here, states: {} } }));
  const s = await modelsPage(e);
  await s.setViewportSize({ width: 1000, height: 620 });
  await s.locator('[data-service="On this Mac"]').click();
  const empty = s.locator("#installed-models-root [data-kind] .hint:visible", { hasText: "Nothing here yet." });
  await waitFor("three empty lists", async () => (await empty.count()) === 3 || undefined);
  const lines = await empty.evaluateAll((all) => all.map((n) => n.getBoundingClientRect()).map(({ left, width }) => [left, width]));
  expect(lines).toEqual([lines[0]!, lines[0]!, lines[0]!]);
}, T);
