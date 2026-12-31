import { says, Bench, type BenchOptions } from "./bench.js";
import { loadLangStats } from "../../apps/daemon/domains/voice/text.js";
import { ROWS, DIALECTS, type Row } from "./fake/dialects.js";
import { OURS, spokenMs } from "./fake/server.js";
import { gateLevel } from "./gate.js";

const FIRST = "I can do that.";
const FACT = "The meeting is at 3 pm on Friday.";
const NUMBER_CHANGED = "The meeting is at 4 pm on Friday.";

const quiet = (): void => undefined;
const print = (line = ""): void => void process.stdout.write(`${line}\n`);

async function play(row: Row): Promise<void> {
  const options: BenchOptions = { brain: [says(FIRST), says(FACT)] };
  const b = new Bench(row, options, (ms) => new Promise((resolve) => void setTimeout(resolve, ms)));
  const from = Date.now();
  const lines: { at: number; text: string }[] = [];
  const at = (when: number, text: string): void => void lines.push({ at: when - from, text });
  b.vendor.answer = (say) => ({ words: say.text === FACT ? NUMBER_CHANGED : say.text });
  await b.start();
  await b.advance(300, 50, () => b.mic(50));
  at(Date.now(), "user      says: Move the meeting please");
  b.vendor.userSays("Move the meeting please");
  await b.until(() => b.sentMs(OURS) >= spokenMs(FIRST));
  await b.advance(1_100);
  b.vendor.own("By the way, you have three new emails.", 1_500);
  at(Date.now(), "vendor    speaks by itself: By the way, you have three new emails. (1500 ms)");
  await b.advance(1_100);
  at(Date.now(), "user      asks: When is it");
  await b.user("When is it");
  await b.until(() => b.saidHow.length === 2);
  await b.advance(1_100);
  if (DIALECTS[row].adapter.limits.openUsdPerMin === null) b.vendor.usage(0.0031);
  await b.advance(100);
  const usd = b.worker.talk?.usd ?? null;
  for (const g of b.vendor.got) {
    if (g.what.kind === "say") at(g.at, `to vendor say: ${g.what.text}`);
    if (g.what.kind === "cancel") at(g.at, `to vendor cancel ${g.what.ref ?? "whatever is speaking"}`);
    if (g.what.kind === "setup") at(g.at, `to vendor setup, ${g.what.seed.length} seed lines`);
  }
  for (const s of b.saidHow) lines.push({ at: Infinity, text: `result    "${s.text}" (${s.must}): ${s.how}` });
  const drops = new Map<string, { at: number; why: string; ms: number }>();
  for (const e of b.events) {
    if (e.kind !== "dropped" || e.ms === 0) continue;
    const d = drops.get(e.ref) ?? { at: e.at, why: e.why, ms: 0 };
    drops.set(e.ref, { ...d, ms: d.ms + e.ms });
  }
  for (const [ref, d] of drops) at(d.at, `dropped   ${Math.round(d.ms)} ms of ${ref || "a reply without a ref"}: ${d.why}`);
  for (const [name, mark] of [["Engine's sentences", OURS]] as const) {
    const heard = b.speaker.filter((s) => s.mark === mark);
    if (heard[0]) at(heard[0].at, `speaker   ${name} begin`);
  }
  print(`== ${row} (${b.vendor.dialect.adapter.model}), gate level ${gateLevel(DIALECTS[row].adapter.guarantees)}`);
  for (const l of lines.sort((x, y) => x.at - y.at)) print(`${l.at === Infinity ? "       " : `${String(l.at).padStart(5)} ms`} ${l.text}`);
  print(`        speaker   got ${b.sentMs(OURS)} ms of Engine's sentences, ${b.ownSent} ms of the vendor's own`);
  print(`        meter     ${usd === null ? "unknown" : `$${usd.toFixed(4)} for ${((Date.now() - from) / 1_000).toFixed(1)} s, ${DIALECTS[row].adapter.limits.openUsdPerMin === null ? "as the vendor reported" : "by the wall clock"}`}`);
  print(`        sent      ${b.vendor.micSamples() / 16} ms of microphone, ${b.vendor.saysGot().length} sentences; key seen: ${b.vendor.keys[0] === "fake".repeat(4) ? "the fake one" : "UNEXPECTED"}; hosts: ${[...new Set(b.vendor.tried.map((u) => new URL(u).hostname))].join(", ")}`);
  const { sockets } = await b.stop();
  print(`        closed    ${sockets} sockets left open`);
  print();
}

console.log = quiet;
await loadLangStats();
for (const row of ROWS) await play(row);
