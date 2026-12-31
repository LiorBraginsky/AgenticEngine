import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { RulesReply } from "@agentic/contracts";
import { TokenStore } from "@agentic/kernel";
import { parseServerMessage, type ServerMessage } from "@agentic/voice-wire";
import type { ModelClient, ModelRequest } from "../models/index.js";
import { requestOfTurn } from "../../../../test-setup/turn-request.js";
import { DONE, waitFor } from "../../src/test-daemon.test-util.js";

const FAKE_WORKER = resolve(import.meta.dir, "../../../../packages/voice-worker/voice_worker.py");
const HEAR_REQUESTS = 'while IFS= read -r line; do printf "%s\\n" "$line" >> "$0"; printf "%s\\n" "$line"; done | python3 "$1" --fake';
const EAR_FOR_RUSSIAN = `
import sys
sys.path.insert(0, ${JSON.stringify(dirname(FAKE_WORKER))})
import voice_worker as vw

class Ear(vw.FakeModels):
    added = ()
    async def load(self, cfg, out):
        self.added = cfg.added
        return await super().load(cfg, out)
    def stt(self, raw, prior, model=None, lang="", awaited=None, offered=None):
        heard = super().stt(raw, prior, model, lang, awaited, offered)
        if "ru" in self.added:
            return heard._replace(lang="ru")
        return heard._replace(foreign="" if offered is None or "ru" in offered else "ru")

vw.FakeModels = Ear
sys.exit(vw.main())
`;
const QUESTION = "would they like to add Russian";
const NOT_YET = "NOT added yet";
const ASKS = "It is warm today. Shall I add Russian?";
const WAITS = "Press Add in the window.";

const until = (ok: () => boolean): Promise<true> => waitFor(() => Promise.resolve(ok() || undefined), 20_000);

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function talk() {
  const dir = mkdtempSync(join(tmpdir(), "language-question-"));
  const [requestLog, ear, settings] = [join(dir, "requests.jsonl"), join(dir, "ear.py"), join(dir, "settings.json")];
  writeFileSync(ear, EAR_FOR_RUSSIAN);
  writeFileSync(settings, JSON.stringify({ version: 1, voice: { enabled: true, stt: "whisper-large-v3-turbo", tts: { languages: { en: "kokoro-en" } } } }));
  const env = {
    ...process.env, AGENTIC_DATA_DIR: dir, EMBEDDING_PROVIDER: "none", AGENTIC_VOICE: "1", AGENTIC_VOICE_PREWARM: "0",
    AGENTIC_VOICE_WORKER_CMD: JSON.stringify(["sh", "-c", HEAR_REQUESTS, requestLog, ear]),
  };
  const dataDirBefore = process.env.AGENTIC_DATA_DIR;
  process.env.AGENTIC_DATA_DIR = dir;
  const requests: ModelRequest[] = [];
  const brainModel: ModelClient = {
    ref: { provider: "fake", model: "m" },
    capabilities: { tools: true, streaming: true, promptCaching: false },
    async *stream(req) {
      const last = JSON.stringify(req.messages.at(-1));
      if (last.includes("heard") && !last.includes(NOT_YET)) {
        yield { type: "text", delta: "engine" };
        yield DONE("end");
        return;
      }
      requests.push(structuredClone(req));
      const asking = req.system.includes(QUESTION);
      if (!last.includes(NOT_YET) && (asking || last.includes("Yes, do it"))) {
        yield { type: "tool_call", call: { id: "a1", name: "add_language", input: { language: "ru" } } };
        yield DONE("tool_use");
        return;
      }
      yield { type: "text", delta: !last.includes(NOT_YET) ? "Fine." : asking ? ASKS : WAITS };
      yield DONE("end");
    },
  };
  const { startDaemon } = await import("../../src/index.js");
  const daemon = startDaemon(0, undefined, undefined, null, { env, brainModel, keyStatus: () => "missing" });
  const token = new TokenStore(dir).token();
  cleanups.push(async () => {
    await daemon.stop(true);
    if (dataDirBefore === undefined) delete process.env.AGENTIC_DATA_DIR;
    else process.env.AGENTIC_DATA_DIR = dataDirBefore;
    rmSync(dir, { recursive: true, force: true });
  });
  const open = async (path: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${daemon.port}${path}`, { headers: { Origin: "tauri://localhost" }, protocols: [token] });
    cleanups.push(() => ws.close());
    const frames: string[] = [];
    ws.addEventListener("message", (e: MessageEvent) => {
      if (typeof e.data === "string") frames.push(e.data);
    });
    await until(() => ws.readyState === WebSocket.OPEN);
    return { frames, send: (msg: object) => ws.send(JSON.stringify(msg)), sound: (amplitude: number, frames: number) => {
      for (let i = 0; i < frames; i++) ws.send(new Int16Array(1600).fill(amplitude));
    } };
  };
  const voice = await open("/voice");
  const brain = await open("/");
  const messages = (): ServerMessage[] => voice.frames.flatMap((f) => parseServerMessage(f) ?? []);
  const of = <T extends ServerMessage["type"]>(type: T) => messages().filter((m): m is Extract<ServerMessage, { type: T }> => m.type === type);
  const quiet = () => until(() => of("voice_state").at(-1)?.state === "listening");
  voice.send({ type: "voice_start", reply_lang: "auto" });
  await quiet();
  let n = 0;
  const speak = async (): Promise<string> => {
    const before = of("user_turn").length;
    voice.sound(5000, 10);
    voice.sound(0, 5);
    await until(() => of("user_turn").length > before);
    return of("user_turn").at(-1)!.turn_id;
  };
  const exchange = async (text: string, reply: string): Promise<void> => {
    const turn_id = await speak();
    const client_session_id = `c${++n}`;
    voice.send({ type: "turn_link", turn_id, client_session_id });
    const before = brain.frames.length;
    brain.send({ type: "session_start", trigger: "user", text, client_session_id });
    await until(() => brain.frames.slice(before).some((f) => f.includes(reply)));
    voice.send({ type: "speak", turn_id, text: reply });
    await until(() => of("speak_done").some((m) => m.turn_id === turn_id));
    await quiet();
  };
  const asked = (): { op: string; added?: string[]; offered?: string[] }[] => (existsSync(requestLog) ? readFileSync(requestLog, "utf8").split("\n").slice(0, -1).map((l) => JSON.parse(l) as { op: string }) : []).filter((r) => r.op === "load" || r.op === "stt");
  const languages = (): string[] => Object.keys((JSON.parse(readFileSync(settings, "utf8")) as { voice: { tts: { languages: object } } }).voice.tts.languages);
  const settingsCall = async (path: string, body?: unknown) => {
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", origin: "tauri://localhost" };
    const res = await fetch(`http://127.0.0.1:${daemon.port}${path}`, { headers, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
    return RulesReply.parse(await res.json()).notices;
  };
  const cards = () => settingsCall("/settings/rules");
  const press = async (answer: "save" | "remove") => settingsCall("/settings/rules/answer", { id: (await cards())[0]!.id, answer });
  const threePhrases = async () => {
    await exchange("Tell me about tomorrow", "Fine.");
    await exchange("And the day after it", "Fine.");
    expect([requests.some((r) => r.system.includes(QUESTION)), await cards()]).toEqual([false, []]);
    await exchange("What about the weekend then", ASKS);
    expect(requestOfTurn(requests, "What about the weekend then").system).toContain(QUESTION);
    expect(await cards()).toMatchObject([{ kind: "change", text: "Add Russian to your languages" }]);
    expect(languages()).toEqual(["en"]);
  };
  const nextIsHeardInRussian = async () => {
    await speak();
    expect(of("user_turn").at(-1)!.lang).toBe("ru");
    const inOrder = asked();
    const next = inOrder.findLastIndex((r) => r.op === "stt");
    expect(inOrder.slice(0, next).findLast((r) => r.op === "load")?.added).toEqual(["en", "ru"]);
    expect([of("voice_error"), of("voice_end")]).toEqual([[], []]);
  };
  return { of, requests, exchange, languages, asked, cards, press, threePhrases, nextIsHeardInRussian };
}

test("after three phrases in a language that is not added Engine asks; a spoken yes adds nothing, the button does, and Engine says nothing about it", async () => {
  const t = await talk();
  await t.threePhrases();
  await t.exchange("Yes, do it", WAITS);
  expect([t.languages(), (await t.cards()).length]).toEqual([["en"], 1]);
  expect(requestOfTurn(t.requests, "Yes, do it").system).not.toContain(QUESTION);
  const spoken = t.of("speak_started").length;
  expect(await t.press("save")).toEqual([]);
  expect(t.languages().sort()).toEqual(["en", "ru"]);
  await t.nextIsHeardInRussian();
  expect(t.asked().at(-1)).not.toHaveProperty("offered");
  expect(t.of("speak_started")).toHaveLength(spoken);
}, 60_000);

test("refused in the window, the language is not added and Engine does not ask again in this conversation", async () => {
  const t = await talk();
  await t.threePhrases();
  expect(await t.press("remove")).toEqual([]);
  await t.exchange("And the next weekend then", "Fine.");
  expect(t.languages()).toEqual(["en"]);
  expect(await t.cards()).toEqual([]);
  expect(t.asked().at(-1)!.offered).toEqual(["ru"]);
}, 60_000);
