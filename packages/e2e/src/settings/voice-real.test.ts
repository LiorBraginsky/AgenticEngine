import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DAEMON_PORT, recommendedVoice, type EngineSettings } from "@agentic/contracts";
import { parseServerMessage } from "@agentic/voice-wire";
import type { Page } from "playwright-core";
import { createSecretStore } from "../../../../apps/daemon/domains/secrets/index.js";
import { startSettingsDaemon, type TestDaemon } from "../../../../apps/daemon/src/test-daemon.test-util.js";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "../harness.js";
import { openInner } from "./full-settings.js";
import { backToVoice, openVoiceService } from "./voice-fixture.js";
import { FAKE_WORKER_CMD } from "../verify/instances.js";

const T = 90_000;
const ADDRESS = "https://voice.invalid/v1";
const TYPED = "fake".repeat(4);
const open: (() => unknown)[] = [];

afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

interface Upload { path: string; model: string; key: string | null }

function fakeCloud(): { uploads: Upload[]; fetch(url: string, init?: RequestInit): Promise<Response> } {
  const uploads: Upload[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const form = await req.formData();
      uploads.push({ path: new URL(req.url).pathname, model: String(form.get("model")), key: req.headers.get("authorization") });
      return Response.json({ text: "heard in the cloud", language: "en" });
    },
  });
  open.push(() => server.stop(true));
  return {
    uploads,
    fetch: (url, init) => {
      if (!url.startsWith("https://voice.invalid/")) throw new Error(`the voice asked for ${url}`);
      return fetch(url.replace("https://voice.invalid", `http://127.0.0.1:${server.port}`), init);
    },
  };
}

async function startAll(cloud: ReturnType<typeof fakeCloud>): Promise<{ daemon: TestDaemon; dir: string; page: Page }> {
  const dir = mkdtempSync(join(tmpdir(), "voice-real-"));
  open.push(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, value] of Object.entries({ AGENTIC_DATA_DIR: dir, AGENTIC_ENV: "dev" })) {
    const before = process.env[name];
    process.env[name] = value;
    open.push(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }
  const env = { HOME: dir, AGENTIC_DATA_DIR: dir, LLM_PROVIDER: "mock", EMBEDDING_PROVIDER: "none", AGENTIC_VOICE_PREWARM: "0", AGENTIC_VOICE_IDLE_MS: "0", AGENTIC_VOICE_WORKER_CMD: FAKE_WORKER_CMD };
  const secrets = createSecretStore();
  const { defaultSettings } = await import("../../../../apps/daemon/domains/settings/index.js");
  const daemon = await startSettingsDaemon(dir, { ...defaultSettings() }, env, { setKey: (name, value) => secrets.set(name, value), speechFetch: cloud.fetch });
  open.push(() => daemon.server.stop(true));
  const e = await Engine.start();
  open.push(() => e.stop());
  e.handlers.set("read_auth_token", () => daemon.token);
  await e.context.route((u) => u.protocol === "http:" && u.port === String(DAEMON_PORT), async (route) => {
    const url = new URL(route.request().url());
    url.port = String(daemon.port);
    return route.fulfill({ response: await route.fetch({ url: url.href }) });
  });
  const page = await e.open("settings", "settings.html");
  open.push(() => expect([...e.pageErrors.values()].flat()).toEqual([]));
  await page.getByText("Engine connected").waitFor();
  await page.locator('#settings-sidebar .ds-side-item[data-id="voice"]').click();
  return { daemon, dir, page };
}

async function speak({ port, token }: TestDaemon): Promise<string> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/voice`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
  try {
    return await new Promise<string>((resolve, reject) => {
      ws.addEventListener("error", () => reject(new Error("the voice socket failed")));
      ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "voice_start", reply_lang: "auto" })));
      let asked = false;
      ws.addEventListener("message", (e: MessageEvent) => {
        const m = typeof e.data === "string" ? parseServerMessage(e.data) : undefined;
        if (m?.type === "user_turn") resolve(m.text);
        if (m?.type === "voice_error") reject(new Error(JSON.stringify(m)));
        if (asked || m?.type !== "voice_state" || m.state !== "listening") return;
        asked = true;
        for (const loud of [...Array<number>(8).fill(3000), ...Array<number>(6).fill(0)]) ws.send(new Int16Array(1600).fill(loud));
      });
    });
  } finally {
    ws.close();
  }
}

test("Manual with a voice of its own, then Cloud through a custom provider, then Easy: the real engine keeps and does exactly what was chosen", async () => {
  const cloud = fakeCloud();
  const { daemon, dir, page } = await startAll(cloud);
  const file = (): EngineSettings["voice"] => (JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as EngineSettings).voice;
  const control = (name: string) => page.locator(`[name="${name}"]`);
  const mode = (name: string) => page.locator(".v-setup label", { hasText: name }).click();
  const start = file();
  const english = recommendedVoice("en");
  expect(start.enabled).toBe(false);

  await mode("Manual");
  await openInner(page, "languages");
  await control(`menu speaker en ${english}`).click();
  const [sample] = await Promise.all([page.waitForResponse((r) => r.url().includes("/settings/voice-sample")), control("listen Polish, male").click()]);
  expect(await sample.json()).toMatchObject({ ok: true, type: "audio/mpeg" });
  await page.locator('[data-pick="pl"]').click();
  await page.locator("#settings-back").click();
  await page.locator('[data-setting="speaking-speed"] label', { hasText: "Slow" }).click();
  const manual = { ...start, mode: "manual" as const, speakers: { [english]: "pl" }, speed: "slow" as const };
  await waitFor("Manual in the file", () => (Bun.deepEquals(file(), manual) ? true : undefined));

  await mode("Cloud");
  await openVoiceService(page, "custom");
  await control("service-address").fill(ADDRESS);
  await control("service-hear-model").fill("ear-1");
  await control("service-key").fill(TYPED);
  await control("service-save").click();
  await control("change custom").waitFor();
  await backToVoice(page);
  await openInner(page, "listens");
  await control("use service custom").click();
  await page.locator("#settings-back").click();
  await page.locator(".v-setup").getByText("Voice is off, nothing goes there", { exact: true }).waitFor();
  const chosen = { services: ["custom"], custom: { baseUrl: ADDRESS, hearModel: "ear-1" }, hear: { service: "custom" } };
  await waitFor("Cloud in the file", () => (Bun.deepEquals(file(), { ...manual, mode: "cloud", cloud: chosen }) ? true : undefined));
  expect(readFileSync(join(dir, "settings.json"), "utf8")).not.toContain(TYPED);

  await control("voice-enabled").click();
  await waitFor("voice on", () => file().enabled || undefined);
  await page.locator(".v-setup").getByText("Your voice goes to Custom provider", { exact: true }).waitFor();
  expect(await speak(daemon)).toBe("heard in the cloud");
  expect(cloud.uploads).toEqual([{ path: "/v1/audio/transcriptions", model: "ear-1", key: `Bearer ${TYPED}` }]);

  await mode("Easy");
  await waitFor("Easy in the file", () => (Bun.deepEquals(file(), { ...manual, enabled: true, mode: "easy", cloud: chosen }) ? true : undefined));
  expect(await speak(daemon)).not.toBe("heard in the cloud");
  expect(cloud.uploads).toHaveLength(1);
}, T);
