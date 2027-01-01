import { afterAll, expect, test } from "bun:test";
import { STOP_WORK_TOOL, WORK_STATE_TOOL } from "@agentic/contracts";
import { fakeOpenAIFetch } from "../../../test-setup/model-fakes/fake-openai-fetch.js";
import { closeBrowser, Engine, waitFor } from "./harness.js";

afterAll(async () => { await closeBrowser(); });

test("the palette offers Stop while Engine may control the Mac, and pressing it asks the daemon to end the control", async () => {
  const fake = fakeOpenAIFetch([{ text: "Stopped." }]);
  const { promise: goesOn, resolve: goOn } = Promise.withResolvers<void>();
  const model = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => { await goesOn; return fake.fetch(req.url, { method: req.method, headers: req.headers, body: await req.text() }); } });
  const engine = await Engine.start({
    llmProvider: null,
    settings: { version: 1, agent: "default", models: { brain: "openai-compat:fake-model@fake", fast: null, memory: null }, endpoints: { fake: { baseUrl: `http://127.0.0.1:${model.port}/v1`, profile: "generic" } } },
  });
  try {
    let state = "off";
    const asked: string[] = [];
    await engine.context.route((u) => u.pathname.startsWith("/connectors/"), async (route) => {
      const tool = (route.request().postDataJSON() as { tool_name?: string } | null)?.tool_name;
      if (tool !== STOP_WORK_TOOL && tool !== WORK_STATE_TOOL) return route.fallback();
      asked.push(tool);
      return route.fulfill({ json: { result: { content: [{ type: "text", text: tool === STOP_WORK_TOOL ? "Stopped." : state }] } } });
    });
    const main = await engine.open("main", "index.html");
    await main.setViewportSize({ width: 750, height: 480 });
    await main.evaluate("window.dispatchEvent(new Event('focus'))");
    await main.locator("#query-input").fill("Write to Ann");
    await main.locator("#query-input").press("Enter");
    const button = main.locator(".pl-primary");
    await waitFor("the first look at the control", () => asked.length > 0 || undefined);
    expect(await button.innerText()).toContain("Working…");
    state = "on";
    await button.getByText("Stop", { exact: false }).waitFor();
    await engine.shot(main, "palette-stop");
    expect(asked).not.toContain(STOP_WORK_TOOL);
    await button.click();
    await button.getByText("Stopping…").waitFor();
    await waitFor("the stop", () => asked.includes(STOP_WORK_TOOL) || undefined);
    goOn();
    await button.getByText("Send").waitFor();
    expect(asked.filter((tool) => tool === STOP_WORK_TOOL)).toHaveLength(1);
  } finally {
    goOn();
    await engine.stop();
    await model.stop(true);
  }
}, 60_000);
