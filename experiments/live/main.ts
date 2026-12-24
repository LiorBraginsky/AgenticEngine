import { background, serve } from "@agentic/kernel";
import { bytesToPcm } from "../../apps/daemon/domains/voice/worker-host.js";
import { named } from "./brain.js";
import { Duet } from "./duet.js";
import { say, startModels } from "./models.js";
import { ClientMessage, type ServerMessage } from "./wire.js";
import page from "./page/index.html";

const PORT = Number(process.env["LIVE_PORT"] ?? 47791);
const MAX_FRAME_BYTES = 64 * 1024;
const ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);

const { ready, worker, voices, languages, brain } = await startModels(PORT + 1, process.argv[2]);

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

interface Socket {
  duet?: Duet;
}
let live: Bun.ServerWebSocket<Socket> | undefined;

serve<Socket, "/">({
  port: PORT,
  routes: { "/": page },
  fetch(req, server) {
    const url = new URL(req.url);
    if (url.pathname !== "/voice") return new Response("not found", { status: 404 });
    if (!ORIGINS.has(req.headers.get("origin") ?? "")) return new Response("forbidden", { status: 403 });
    return server.upgrade(req, { data: {} }) ? undefined : new Response("expected a websocket", { status: 400 });
  },
  websocket: {
    maxPayloadLength: MAX_FRAME_BYTES,
    open(ws) {
      live?.close(1000, "opened in another tab");
      live = ws;
      const send = (msg: ServerMessage) => void ws.send(JSON.stringify(msg));
      send({ type: "loading", what: "Waking up the models. The first time takes a few minutes." });
      const duet = new Duet({
        worker,
        brain,
        voices,
        languages,
        send,
        sendAudio: (pcm) => void ws.send(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)),
      });
      ws.data.duet = duet;
      background(ready.then(() => duet.load()), "live");
    },
    message(ws, data) {
      const { duet } = ws.data;
      if (typeof data !== "string") return duet?.feed(bytesToPcm(data));
      const said = ClientMessage.safeParse(parse(data));
      if (duet && said.success) duet.ears = said.data.ears;
    },
    close(ws) {
      ws.data.duet?.close();
      if (live === ws) live = undefined;
    },
  },
});

say(`Open http://127.0.0.1:${PORT} in Chrome. Languages: ${named(languages).map((l) => l.name).join(", ")}. Ctrl+C ends it.`);
if (process.platform === "darwin" && !process.env["LIVE_NO_OPEN"]) Bun.spawn(["open", `http://127.0.0.1:${PORT}`], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
