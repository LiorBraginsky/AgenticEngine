import { afterAll, afterEach, expect, test } from "bun:test";
import { fakeOpenAIFetch } from "../../../test-setup/model-fakes/fake-openai-fetch.js";
import { CLEANUP_LIMIT_MS, closeBrowser, Engine, waitFor } from "./harness.js";

const T = 60_000;
let engine: Engine | undefined;
const servers: { stop(force: boolean): Promise<void> }[] = [];

afterEach(async () => {
  const e = engine;
  engine = undefined;
  await Promise.all(servers.splice(0).map((s) => s.stop(true)));
  if (e) {
    const errors = [...e.pageErrors.values()].flat();
    await e.stop();
    expect(errors).toStrictEqual([]);
  }
}, CLEANUP_LIMIT_MS);
afterAll(async () => { await closeBrowser(); });

function modelServer(reply: string): { url: string; bodies(): string } {
  const fake = fakeOpenAIFetch([{ text: reply }]);
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => fake.fetch(req.url, { method: req.method, headers: req.headers, body: await req.text() }) });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}/v1`, bodies: () => JSON.stringify(fake.requests.map((r) => r.body)) };
}

const saved = (e: Engine) => JSON.parse(e.readData("settings.json") ?? "{}") as { models: { brain: string | null; memory: string | null }; myModels?: { ref: string }[] };

test("switching in the palette: the next answer comes from the other model, which sees the conversation; Settings shows the same list", async () => {
  const first = modelServer("The first one here.");
  const second = modelServer("The second one here.");
  const e = (engine = await Engine.start({
    llmProvider: null,
    settings: {
      version: 1,
      agent: "llm",
      models: { brain: "openai-compat:one@first", fast: null, memory: null },
      endpoints: { first: { baseUrl: first.url, profile: "generic" }, second: { baseUrl: second.url, profile: "generic" } },
      myModels: [{ ref: "openai-compat:one@first", name: "Model One" }, { ref: "openai-compat:two@second", name: "Model Two" }],
    },
  }));
  await e.open("widget", "widget.html");
  const main = await e.open("main", "index.html");
  const input = main.locator("#query-input");
  const chip = main.getByRole("combobox", { name: /^Model:/ });
  await main.evaluate("window.dispatchEvent(new Event('focus'))");
  await input.fill("my cat is called Pixel");
  await input.press("Enter");
  await main.getByText("The first one here.").first().waitFor();
  expect(second.bodies()).toBe("[]");

  await chip.click();
  await e.shot(main, "palette-switch-model");
  await main.getByRole("option", { name: /Model Two/ }).click();
  await waitFor("the chip to name the new model", async () => (await chip.textContent()) === "Model Two" || undefined);
  expect(saved(e).models.brain).toBe("openai-compat:two@second");

  await input.fill("what is my cat called?");
  await input.press("Enter");
  await main.getByText("The second one here.").first().waitFor();
  expect(second.bodies()).toContain("Pixel");

  const s = await e.open("settings", "settings.html");
  await s.getByText("Engine connected").waitFor();
  await s.locator("#settings-sidebar").getByText("Models", { exact: true }).click();
  await s.locator('[data-job="thinks"]').getByText("Model Two").click();
  const two = s.getByRole("radio", { name: /Model Two/ });
  await two.waitFor();
  expect(await two.getAttribute("aria-checked")).toBe("true");
  await e.shot(s, "settings-my-models");
  await s.getByRole("radio", { name: /Model One/ }).click();
  await waitFor("Model One saved", () => saved(e).models.brain === "openai-compat:one@first" || undefined);
  await s.getByRole("button", { name: "Remove Model Two" }).click();
  await waitFor("Model Two gone from the list", () => saved(e).myModels?.length === 1 || undefined);
  await main.evaluate("window.dispatchEvent(new Event('focus'))");
  await waitFor("the palette to follow", async () => (await chip.textContent()) === "Model One" || undefined);
}, T);

test("in the palette's footer, which drags the window, a press in either menu belongs to the menu", async () => {
  const e = (engine = await Engine.start({
    llmProvider: null,
    settings: {
      version: 1,
      agent: "llm",
      models: { brain: "openai-compat:one@first", fast: null, memory: null },
      endpoints: { first: { baseUrl: "http://127.0.0.1:9/v1", profile: "generic" } },
      myModels: [{ ref: "openai-compat:one@first", name: "Model One" }, { ref: "openai-compat:two@first", name: "Model Two" }],
    },
  }));
  const main = await e.open("main", "index.html");
  await main.evaluate("window.dispatchEvent(new Event('focus'))");
  await main.route((u) => u.pathname === "/settings", (route) => (route.request().method() === "PUT" ? route.fulfill({ status: 500, body: "" }) : route.fallback()));
  const chip = main.getByRole("combobox", { name: /^Model:/ });
  const focused = (): Promise<unknown> => main.evaluate("document.activeElement.id || document.activeElement.name");
  await chip.click();
  await main.getByText("The conversation goes on").click();
  expect([await chip.getAttribute("aria-expanded"), await focused()]).toEqual(["true", "model"]);
  await main.getByRole("option", { name: /Model Two/ }).click();
  await main.getByRole("alert").filter({ hasText: "unreachable" }).waitFor();
  expect([await chip.getAttribute("aria-expanded"), await chip.textContent(), await focused()]).toEqual(["true", "Model One", "model"]);
  await main.locator(".pl-actions-btn").click();
  expect(await chip.getAttribute("aria-expanded")).toBe("false");
  const from = (await main.getByRole("option", { name: "Open Settings" }).boundingBox())!;
  await main.mouse.move(from.x + 40, from.y + 8);
  await main.mouse.down();
  await main.mouse.move(from.x + 60, from.y + 14, { steps: 4 });
  await main.mouse.up();
  await waitFor("Settings opened", () => e.callsOf("open_window").some((c) => c.args["label"] === "settings") || undefined);
}, T);
