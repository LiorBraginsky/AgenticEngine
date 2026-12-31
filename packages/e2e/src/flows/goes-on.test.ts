import { afterAll, expect, test } from "bun:test";
import { closeBrowser, settled } from "../harness.js";
import { McpServer } from "../safety-net/mcp-server.js";
import { hasToolResult, lastUserText, type SeenRequest } from "../safety-net/scripted-model.js";
import { driveInTest } from "../verify/drive-in-test.js";
import { engineApi, withOverlay } from "../verify/instances.js";
import { until } from "../verify/proc.js";

afterAll(async () => { await closeBrowser(); });

const ASK = "Send Anna a message that I am running late.";

function brain(req: SeenRequest): { text: string } | { toolCalls: { name: string; arguments: Record<string, unknown> }[] } {
  if (lastUserText(req).includes('"outcome":"ran"')) return { text: "Anna knows now." };
  const send = req.tools.find((t) => t.name.endsWith("send_message"))?.name;
  if (!hasToolResult(req) && send) return { toolCalls: [{ name: send, arguments: { to: "Anna", text: "Running late" } }] };
  return { text: "I need your yes for that." };
}

test("after Allow on the card, the card goes away and Engine goes on by itself; after Deny it does not", async () => {
  const server = new McpServer();
  try {
    const { failures } = await driveInTest("goes-on", (run, ctx) => withOverlay(run, ctx, { script: brain, env: { AGENTIC_MODEL_TOOLS: "1" } }, async ({ engine, model, frames }) => {
      await engineApi(engine, "POST", "/connectors", { name: "Notebook", transport: { type: "http", url: server.url, headers: {} } });
      await until("the connector", async () => ((await engineApi<{ connectors: { status: string }[] }>(engine, "GET", "/connectors")).body.connectors.some((c) => c.status === "ready") ? true : undefined), 15_000);
      const widget = await engine.open("widget", "widget.html");
      const main = await engine.open("main", "index.html");
      const card = widget.frameLocator("iframe");
      const ask = async (): Promise<void> => {
        await main.bringToFront();
        const input = main.getByPlaceholder("Ask Engine anything…");
        await input.fill(ASK);
        await input.press("Enter");
        await widget.getByText("I need your yes for that.").waitFor({ timeout: 20_000 });
        await card.getByText("Send message?").waitFor({ timeout: 20_000 });
        await widget.bringToFront();
        await settled(widget);
      };
      const wentOn = (): number => frames.filter((f) => f.dir === "up" && typeof f.data === "string" && f.data.includes('"trigger":"external"')).length;

      await ask();
      await card.getByRole("button", { name: "Deny" }).click();
      await until("the card to go away", async () => ((await widget.locator("iframe").count()) === 0 ? true : undefined));
      ctx.check("Deny runs nothing and starts nothing", server.calls.length === 0 && wentOn() === 0, { calls: server.calls, wentOn: wentOn() });

      await ask();
      await card.getByRole("button", { name: "Allow once" }).click();
      const answered = async (): Promise<true | undefined> => ([await main.locator("body").innerText(), await widget.locator("body").innerText()].some((t) => t.includes("Anna knows now.")) ? true : undefined);
      await until("the answer Engine gives by itself", answered, 20_000);
      ctx.check("the card is gone", (await widget.locator("iframe").count()) === 0);
      ctx.check("the action ran once and Engine went on once", server.calls.length === 1 && wentOn() === 1, { calls: server.calls, wentOn: wentOn() });
      ctx.check("the user is not shown words they did not say", !(await main.locator("body").innerText()).includes("outcome"), model?.chats().length);
    }));
    expect(failures).toEqual([]);
  } finally {
    await server.stop();
  }
}, 120_000);
