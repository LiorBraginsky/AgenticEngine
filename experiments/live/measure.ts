import { readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { bytesToPcm } from "../../apps/daemon/domains/voice/worker-host.js";
import { Brain, named, type Turn } from "./brain.js";

const [dir, base, out, mode = "", draftsPath] = process.argv.slice(2);
if (!dir || !base || !out) throw new Error("usage: bun measure.ts <folder with t.json and language_voice_number.wav> <model server url> <result.json> [context,reply] [drafts.json]");

const texts = z.record(z.array(z.string())).parse(await Bun.file(join(dir, "t.json")).json());
const BEFORE: Record<string, Turn> = {
  en: { lang: "English", user: "Hi, can you help me?", engine: "Of course, what do you need?" },
  pl: { lang: "Polish", user: "Cześć, możesz mi pomóc?", engine: "Oczywiście, czego potrzebujesz?" },
  uk: { lang: "Ukrainian", user: "Привіт, можеш мені допомогти?", engine: "Звичайно, що потрібно?" },
  ru: { lang: "Russian", user: "Привет, можешь мне помочь?", engine: "Конечно, что нужно?" },
};
const Drafts = z.array(z.object({ l: z.string(), v: z.string(), i: z.number(), txt: z.string() }));
const drafts = draftsPath ? Drafts.parse(await Bun.file(draftsPath).json()) : [];
const brain = new Brain(base);
const rows: object[] = [];
for (const file of readdirSync(dir).sort()) {
  const [l = "", v = "", i = ""] = file.replace(/\.wav$/, "").split("_");
  if (!file.endsWith(".wav") || l.includes("+") || v.startsWith("ukrainiantts")) continue;
  const before = BEFORE[l];
  const pcm = bytesToPcm(new Uint8Array(await Bun.file(join(dir, file)).arrayBuffer()).subarray(44));
  const started = performance.now();
  const stop = new AbortController();
  let txt = "";
  let lang = "";
  let reply = "";
  let heardMs = 0;
  const answer = brain.answer(
    pcm,
    { languages: named(["en", "uk", "pl", "ru"]), history: mode.includes("context") && before ? [before] : [], ears: drafts.length > 0 ? "both" : "sound", draft: drafts.find((d) => d.l === l && d.v === v && d.i === Number(i))?.txt ?? "" },
    {
      onLanguage: (name) => (lang = name),
      onHeard: (t) => {
        txt = t;
        heardMs = Math.round(performance.now() - started);
        if (!mode.includes("reply")) stop.abort();
      },
      onReply: (d) => (reply += d),
    },
    stop.signal,
  );
  await answer.catch((err: unknown) => {
    if (!stop.signal.aborted) throw err;
  });
  rows.push({ l, v, i: Number(i), ref: texts[l]?.[Number(i)] ?? "", txt, lang, reply, s: heardMs / 1000 });
}
await Bun.write(out, JSON.stringify(rows, null, 1));
console.log(`${rows.length} phrases`);
