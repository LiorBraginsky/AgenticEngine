import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorManager, ConnectorStore, createMemoryConnectorSecrets } from "../domains/connectors/index.js";
import { VoiceHub } from "../domains/voice/index.js";
import { DONE, startConnectorDaemon } from "./test-daemon.test-util.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function say(port: number, token: string, text: string, threadId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
    ws.addEventListener("open", () => ws.send(JSON.stringify({ type: "session_start", trigger: "user", text, client_session_id: "c", thread_id: threadId })));
    ws.addEventListener("message", (e) => {
      if ((JSON.parse(e.data as string) as { type: string }).type !== "session_end") return;
      ws.close();
      resolve();
    });
    ws.addEventListener("error", () => reject(new Error("ws error")));
  });
}

test("an \"okay\" that began before the card was shown leaves it to its buttons; one begun after it runs the call", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "spoken-approval-"));
  const d = await startConnectorDaemon(dataDir, (port) => {
    const store = new ConnectorStore({ dataDir, secrets: createMemoryConnectorSecrets(), claudeDesktopConfigPath: join(dataDir, "none.json") });
    return { store, manager: new ConnectorManager({ store, port }) };
  }, [[{ type: "text", delta: "The card waits for you." }, DONE("end")], [{ type: "text", delta: "yes" }, DONE("end")], [{ type: "text", delta: "Sent." }, DONE("end")]]);
  cleanups.push(async () => {
    await d.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const { approvals } = d.manager;
  const run = spyOn(approvals, "run").mockImplementation(async () => ({ ok: true, result: { content: [] } }));
  let began = Date.now() - 50;
  const heard = spyOn(VoiceHub.prototype, "spokenFrom").mockImplementation((id) => (id === "c" ? began : undefined));
  cleanups.push(() => heard.mockRestore());
  const showCard = (threadId: string): string => {
    const { id } = approvals.pending.create({ threadId, connectorId: "mail", connectorName: "Mail", toolName: "send", arguments: {} });
    approvals.pending.markShown(id);
    return id;
  };

  const early = crypto.randomUUID();
  const waiting = showCard(early);
  await say(d.port, d.token, "okay", early);
  expect(run).toHaveBeenCalledTimes(0);
  expect(approvals.pending.forThread(early).map((a) => a.id)).toEqual([waiting]);

  const later = crypto.randomUUID();
  showCard(later);
  began = Date.now() + 1_000;
  await say(d.port, d.token, "okay", later);
  expect(run).toHaveBeenCalledTimes(1);
  expect(approvals.pending.forThread(later)).toEqual([]);
});
