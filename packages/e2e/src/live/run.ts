#!/usr/bin/env bun
/**
 * LIVE suite: the Engine as its owner uses it, on a real Mac, with nothing faked but the microphone
 * device. One command: `scripts/live-test.sh` (or `bun run test:live`). See packages/e2e/LIVE.md.
 *
 * What runs for real: the daemon (from source), the voice worker with the real models from the
 * Hugging Face cache, the brain with the real provider (keys from the Keychain), the real overlay
 * build in Chromium. A phrase spoken by a macOS system voice is played into the overlay's mic
 * path (mic-shim.ts), and every frame on both sockets is recorded (chain.ts). Then:
 *   1. config: who will answer (not the offline agent), are the chosen voice models on disk;
 *   2. per language: heard right? answered by whom (turns.log)? reply makes sense? spoken in the
 *      language it was asked in, by the chosen voice, without falling back? in the right order?
 *      how long from the end of the question to the first sound?
 *   3. "ok, that's all, thanks" ends the conversation (voice_end);
 *   4. after the Engine stops: every reply's audio goes through speech recognition again, and must
 *      read back as the words that were meant (a voice nobody can follow fails here).
 *
 * Non-destructive: a throwaway data dir (a copy of settings.json at most); the real ~/.agentic-engine
 * is only read. Models are never downloaded unless --allow-downloads. Writes go to the artifacts
 * dir only (git-ignored): report.md, report.json, the replies as WAV, screenshots, daemon.log.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { ChainRecorder, missingStep, type ChainEvent } from "../chain.js";
import { Engine, REPO_ROOT, closeBrowser, waitFor } from "../harness.js";
import { micShim, pcmToBase64 } from "../mic-shim.js";
import { resample, saveWav, sayPcm, sayVoices, withSilence } from "./audio.js";
import { similarity } from "./similarity.js";
import { VoiceWorker } from "./worker.js";

type Lang = "uk" | "en" | "ru";
type Status = "PASS" | "FAIL" | "SKIP" | "INFO";
interface Step { profile: string; group: string; name: string; status: Status; detail: string }

// ── Options ─────────────────────────────────────────────────────────────────────────────────────
const args = new Map(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, "").split("="); return [k!, v ?? "true"]; }));
const PROFILES = (args.get("profile") ?? "mine").split(",").flatMap((p) => (p === "both" ? ["mine", "fresh"] : [p]));
const LANGS = (args.get("langs") ?? "uk,en,ru").split(",") as Lang[];
if (!LANGS.every((l) => ["uk", "en", "ru"].includes(l))) { console.error("--langs takes uk, en, ru (comma-separated)"); process.exit(2); }
const ALLOW_DOWNLOADS = args.get("allow-downloads") === "true";
const STAMP = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const OUT = args.get("out") ?? join(REPO_ROOT, "packages/e2e/artifacts/live", STAMP);
const PAGE_ORIGIN = "http://localhost:1420";

const PHRASES: Record<Lang, { say: string; locale: string; expect: RegExp }> = {
  uk: { say: "Привіт! Скажи, будь ласка, яка столиця Франції? Відповідай одним коротким реченням.", locale: "uk_", expect: /париж/i },
  en: { say: "Hi! Please tell me, what is the capital of France? Answer in one short sentence.", locale: "en_", expect: /paris/i },
  ru: { say: "Привет! Скажи, пожалуйста, какая столица Франции? Ответь одним коротким предложением.", locale: "ru_", expect: /париж/i },
};
const GOODBYE: Record<Lang, string> = { uk: "Окей, все, дякую. Можеш закритися.", en: "Okay, that's all, thanks. You can close now.", ru: "Окей, всё, спасибо. Можешь закрыться." };
const FIXED: Record<Lang, string> = {
  uk: "Сьогодні гарний день, і я готовий допомогти тобі з будь-якою справою.",
  en: "Today is a good day, and I am ready to help you with anything.",
  ru: "Сегодня хороший день, и я готов помочь тебе с любым делом.",
};
/** Thresholds (1 − word error rate). */
const HEARD_MIN = 0.6;
const ROUNDTRIP_MIN = 0.5;

// ── Report ──────────────────────────────────────────────────────────────────────────────────────
const steps: Step[] = [];
let profile = "";
function step(group: string, name: string, status: Status, detail = ""): void {
  steps.push({ profile, group, name, status, detail });
  const mark = { PASS: "\x1b[32mPASS\x1b[0m", FAIL: "\x1b[31mFAIL\x1b[0m", SKIP: "\x1b[33mSKIP\x1b[0m", INFO: "\x1b[36mINFO\x1b[0m" }[status];
  console.log(`  ${mark}  [${profile}] ${group}: ${name}${detail ? `  (${detail})` : ""}`);
}
const check = (group: string, name: string, ok: boolean, detail = ""): boolean => { step(group, name, ok ? "PASS" : "FAIL", detail); return ok; };

// ── Daemon HTTP (token + Origin, like the overlay) ──────────────────────────────────────────────
async function get<T>(e: Engine, path: string): Promise<T | undefined> {
  const r = await fetch(`http://127.0.0.1:${e.port}${path}`, { headers: { Authorization: `Bearer ${e.token}`, Origin: PAGE_ORIGIN } });
  return r.ok ? ((await r.json()) as T) : undefined;
}
interface SettingsView {
  settings: { agent: string; voice: { stt: string; tts: { default: string; languages: Partial<Record<Lang, string>> }; replyLanguage: string } };
  status: { runningAgent: string; running: Record<string, { ref: string | null; error: string | null }>; keys: { name: string; state: string }[]; loadError: string | null };
}
type ModelStates = Record<string, { state: string; detail?: string }>;

function turnsLog(e: Engine): Record<string, unknown>[] {
  const raw = e.readData("logs/turns.log");
  if (raw === undefined) return [];
  return raw.split("\n").filter(Boolean).flatMap((l) => {
    try { return [JSON.parse(l) as Record<string, unknown>]; } catch { return []; } // a line mid-write
  });
}

// ── One profile ─────────────────────────────────────────────────────────────────────────────────
interface Captured { lang: Lang; text: string; pcm24k: Int16Array }
/** Without --allow-downloads nothing may fetch a model: no prewarm, Hugging Face offline. */
const NO_DOWNLOADS: Record<string, string> = ALLOW_DOWNLOADS ? {} : { AGENTIC_VOICE_PREWARM: "0", HF_HUB_OFFLINE: "1" };

async function runProfile(name: string): Promise<{ stt: string; tts: Record<Lang, string>; captured: Captured[]; skipped?: true } | undefined> {
  profile = name;
  console.log(`\n▶ profile "${name}" ${name === "mine" ? "(a copy of your ~/.agentic-engine/settings.json)" : "(a fresh install: no settings)"}`);
  let settings: Record<string, unknown> | undefined;
  if (name === "mine") {
    const p = join(homedir(), ".agentic-engine", "settings.json");
    if (existsSync(p)) settings = JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
    else step("config", "your settings.json", "INFO", "none found; same as fresh");
  }
  const rec = new ChainRecorder();
  const e = await Engine.start({
    realHome: true,
    llmProvider: null, // as in the app: settings.json decides who answers
    ...(settings ? { settings } : {}),
    env: { AGENTIC_VOICE: "1", ...NO_DOWNLOADS },
    onFrame: rec.tap,
    initScripts: [micShim()],
  });
  const captured: Captured[] = [];
  try {
    // 1. Config ---------------------------------------------------------------------------------
    const view = await get<SettingsView>(e, "/settings");
    if (!view) { check("config", "GET /settings answers", false); return undefined; }
    check("config", "settings.json loads", view.status.loadError === null, view.status.loadError ?? "");
    const agent = view.status.runningAgent;
    const brain = view.status.running["brain"];
    check("config", "a real model answers, not the offline test agent", agent !== "mock", `agent=${agent} brain=${brain?.ref ?? "?"}`);
    check("config", "the brain model is configured without errors", brain?.ref != null && brain.error === null, brain?.error ?? brain?.ref ?? "");
    for (const k of view.status.keys) if (k.state !== "missing") step("config", `key ${k.name}`, "INFO", k.state);
    const stt = view.settings.voice.stt;
    const tts = Object.fromEntries((["uk", "en", "ru"] as Lang[]).map((l) => [l, view.settings.voice.tts.languages[l] ?? view.settings.voice.tts.default])) as Record<Lang, string>;
    step("config", "voice models", "INFO", `stt=${stt} tts uk=${tts.uk} en=${tts.en} ru=${tts.ru} reply=${view.settings.voice.replyLanguage}`);
    const lib = await get<{ states: ModelStates; helpers: { id: string }[] }>(e, "/settings/voice-models");
    const modelStates: ModelStates = lib?.states ?? {};
    let missing = 0;
    // The chosen models plus the helpers every voice turn needs (VAD, turn detector).
    for (const id of new Set([stt, ...LANGS.map((l) => tts[l]), ...(lib?.helpers ?? []).map((h) => h.id)])) {
      const s = modelStates[id]?.state ?? "unknown";
      const ok = s === "installed" || s === "builtin";
      if (!ok) missing++;
      check("config", `${id} is on disk before voice opens`, ok, ok ? s : `${s}: voice would download it only when you open voice`);
    }
    if (missing > 0 && !ALLOW_DOWNLOADS) {
      step("voice", "spoken turns", "SKIP", "a chosen model is not on disk; rerun with --allow-downloads to let voice fetch it");
      return { stt, tts, captured, skipped: true };
    }

    // 2. Spoken turns -----------------------------------------------------------------------------
    await e.open("widget", "widget.html");
    const main = await e.open("main", "index.html");
    await main.locator("#voice-toggle").waitFor({ state: "attached" });
    const t0 = Date.now();
    await deliver(main, "voice-hotkey");
    try {
      await waitFor("the pill to listen (models load the first time)", () => rec.first("voice_state", 0, (s) => s.state === "listening") ?? failIfError(rec, 0), 300_000);
    } catch (err) {
      check("voice", "voice starts and listens", false, `${String(err)}\n${rec.timeline()}`);
      await e.shot(main, `${name}-voice-start-failed`);
      return { stt, tts, captured, skipped: true };
    }
    check("voice", "voice starts and listens", true, `${((Date.now() - t0) / 1000).toFixed(1)} s from hotkey (states: ${rec.states().join(" → ")})`);
    check("voice", "the voice surface is shown", ["pill", "companion"].includes((await main.evaluate(() => (globalThis as unknown as { document: { documentElement: { dataset: Record<string, string | undefined> } } }).document.documentElement.dataset["layout"])) ?? ""));
    await e.shot(main, `${name}-pill-listening`);

    for (const lang of LANGS) {
      const voice = sayVoices(PHRASES[lang].locale)[0];
      if (voice === undefined) { step(`turn ${lang}`, "spoken turn", "SKIP", `no macOS voice for ${lang}: System Settings → Accessibility → Spoken Content → System voice → Manage Voices`); continue; }
      const res = await spokenTurn(e, main, rec, lang, voice, PHRASES[lang].say, name);
      if (!res) continue;
      const replyOk = PHRASES[lang].expect.test(res.reply);
      check(`turn ${lang}`, "the reply makes sense (mentions Paris)", replyOk, res.reply.slice(0, 160));
      captured.push({ lang, text: res.spoken, pcm24k: res.pcm });
    }

    // 3. End by voice -------------------------------------------------------------------------------
    const endLang = LANGS[0] ?? "uk";
    const endVoice = sayVoices(PHRASES[endLang].locale)[0];
    if (endVoice !== undefined && rec.first("voice_end") === undefined) {
      const mark = rec.events.length;
      await play(main, withSilence(sayPcm(GOODBYE[endLang], endVoice), 2.5));
      try {
        await waitFor("voice_end", () => rec.first("voice_end", mark) ?? failIfError(rec, mark), 90_000);
        await waitFor("idle", () => rec.first("voice_state", mark, (s) => s.state === "idle"), 30_000);
        check("end", `"${GOODBYE[endLang]}" closes the pill`, true, `states: ${rec.states(mark).join(" → ")}`);
      } catch (err) {
        check("end", `"${GOODBYE[endLang]}" closes the pill`, false, `${String(err)}\n${rec.timeline(mark)}`);
      }
    }
    return { stt, tts, captured };
  } finally {
    writeFileSync(join(OUT, `${name}-daemon.log`), e.log);
    writeFileSync(join(OUT, `${name}-timeline.txt`), rec.timeline());
    const errs = [...e.pageErrors].flatMap(([w, list]) => list.map((x) => `${w}: ${x}`));
    check("overlay", "no page errors", errs.length === 0, errs.join("; ").slice(0, 300));
    await e.stop();
  }
}

async function spokenTurn(e: Engine, main: Page, rec: ChainRecorder, lang: Lang, voice: string, said: string, name: string): Promise<{ reply: string; spoken: string; pcm: Int16Array } | undefined> {
  const g = `turn ${lang}`;
  const mark = rec.events.length;
  const speechMark = rec.speechMark;
  const traceMark = turnsLog(e).length;
  // Wait until the Engine listens again (a previous reply may still be playing).
  await waitFor("listening", () => latestState(rec) === "listening" || undefined, 60_000).catch(() => undefined);
  await play(main, withSilence(sayPcm(said, voice), 2.5));
  const playedAt = Date.now();
  let heard: Extract<ChainEvent, { kind: "user_turn" }>;
  try {
    heard = await waitFor("user_turn", () => rec.first("user_turn", mark) ?? failIfError(rec, mark), 60_000);
  } catch (err) {
    check(g, "the phrase is heard", false, `${String(err)} (macOS voice ${voice})\n${rec.timeline(mark)}`);
    return undefined;
  }
  const sim = similarity(said, heard.text);
  check(g, "heard what was said", sim >= HEARD_MIN, `${(sim * 100).toFixed(0)}% words right; heard "${heard.text}"`);
  check(g, "heard as the right language", heard.lang === lang, `lang=${heard.lang}`);
  try {
    await waitFor("speak_done", () => rec.first("speak_done", mark, (d) => d.turnId === heard.turnId) ?? failIfError(rec, mark), 180_000);
  } catch (err) {
    check(g, "the reply is spoken", false, `${String(err)}\n${rec.timeline(mark)}`);
    await e.shot(main, `${name}-${lang}-stuck`);
    return undefined;
  }
  await e.shot(main, `${name}-${lang}-after-reply`);
  const turn = rec.since(mark);
  for (const [label, strand] of [
    ["brain strand in order", ["user_turn", "session_start", "session_ack", "reply_text", "session_end"]],
    ["speech strand in order", ["user_turn", "turn_link", "speak_started", "speech_audio", "speak_done"]],
  ] as const) {
    const miss = missingStep(turn, strand);
    check(g, label, miss === undefined, miss ? `missing ${miss}` : "");
  }
  const start = rec.first("session_start", mark);
  check(g, "the brain was asked exactly what was heard", start?.text === heard.text);
  const ack = rec.first("session_ack", mark, (a) => a.clientSessionId === start?.clientSessionId);
  const reply = turn.filter((x): x is Extract<ChainEvent, { kind: "reply_text" }> => x.kind === "reply_text" && x.sessionId === ack?.sessionId).map((x) => x.text).join("");
  const spoken = turn.filter((x): x is Extract<ChainEvent, { kind: "speak_text" }> => x.kind === "speak_text" && x.turnId === heard.turnId).map((x) => x.text).join(" ");
  const end = rec.first("session_end", mark, (s) => s.sessionId === ack?.sessionId);
  check(g, "the brain turn completed", end?.reason === "completed", `reason=${end?.reason ?? "none"}`);
  check(g, "the reply was spoken (not just shown)", spoken.length > 0 && reply.length > 0, `${spoken.length} chars spoken of ${reply.length} shown`);
  const started = rec.first("speak_started", mark, (s) => s.turnId === heard.turnId);
  check(g, "replied in the language it was asked in", started?.lang === lang, `spoken lang=${started?.lang ?? "?"}`);
  const errors = turn.filter((x) => x.kind === "voice_error");
  check(g, "no voice errors", errors.length === 0, errors.map((x) => JSON.stringify(x)).join("; "));
  const firstAudio = rec.first("speech_audio", mark);
  if (firstAudio) step(g, "latency: end of question → first sound", "INFO", `${((firstAudio.at - heard.at) / 1000).toFixed(2)} s after the turn ended, ${((firstAudio.at - playedAt) / 1000).toFixed(2)} s after the clip ended`);

  // Who heard, answered and spoke (turns.log, PR 214). Content-free: model ids only.
  await waitFor("trace", () => turnsLog(e).slice(traceMark).some((t) => t.kind === "spoke") || undefined, 10_000).catch(() => undefined);
  const trace = turnsLog(e).slice(traceMark);
  if (trace.length === 0 && e.readData("logs/turns.log") === undefined) {
    step(g, "who answered (turns.log)", "FAIL", "the daemon wrote no turns.log: it cannot say who answered (needs PR 214)");
  } else {
    const answered = trace.find((t) => t.kind === "answered");
    const spokeBy = trace.find((t) => t.kind === "spoke");
    const heardBy = trace.find((t) => t.kind === "heard");
    check(g, "answered by a real model", answered !== undefined && answered.agent !== "mock" && answered.ok === true, answered ? `${String(answered.agent)} ${String(answered.model)} in ${String(answered.ms)} ms` : "no 'answered' entry");
    check(g, "spoken by the chosen voice (no fallback)", spokeBy !== undefined && spokeBy.fallback === undefined, spokeBy ? `${String(spokeBy.tts)}${spokeBy.fallback ? ` → fell back to ${String(spokeBy.fallback)}` : ""}` : "no 'spoke' entry");
    if (heardBy) step(g, "heard by", "INFO", `${String(heardBy.stt)} (${String(heardBy.lang)})`);
    for (const w of trace.filter((t) => t.kind === "voice-warning")) step(g, "voice warning", "FAIL", String(w.message));
  }
  const pcm = rec.speechSince(speechMark);
  saveWav(join(OUT, `${name}-${lang}-reply.wav`), pcm, 24_000);
  return { reply, spoken, pcm };
}

// ── Round trip (Engine stopped) ─────────────────────────────────────────────────────────────────
async function roundTrip(stt: string, tts: Record<Lang, string>, captured: Captured[]): Promise<void> {
  console.log(`\n▶ round trip [${profile}]: is what the Engine said understood again?`);
  let w: VoiceWorker | undefined;
  try {
    w = await VoiceWorker.start(NO_DOWNLOADS);
    // Only the languages under test: a voice for another language may not be on disk (offline).
    const only = Object.fromEntries((["uk", "en", "ru"] as Lang[]).map((l) => [l, LANGS.includes(l) ? tts[l] : "macos-say"])) as Record<Lang, string>;
    const { degraded } = await w.load(stt, only);
    check("voices", "every chosen voice loads (no macOS say fallback)", !degraded && w.warnings.length === 0, w.warnings.join("; "));
    for (const c of captured) {
      if (c.pcm24k.length === 0) { check(`turn ${c.lang}`, "reply audio understood again", false, "no audio was received"); continue; }
      const back = await w.stt(resample(c.pcm24k, 24_000, 16_000));
      const sim = similarity(c.text, back.text);
      check(`turn ${c.lang}`, "reply audio understood again (voice quality)", sim >= ROUNDTRIP_MIN && back.lang === c.lang, `${(sim * 100).toFixed(0)}% words, lang=${back.lang}; heard back "${back.text.slice(0, 120)}"`);
    }
    for (const lang of LANGS) {
      const pcm = await w.tts(FIXED[lang], lang);
      saveWav(join(OUT, `${profile}-${lang}-voice-sample.wav`), pcm, 24_000);
      const back = await w.stt(resample(pcm, 24_000, 16_000));
      const sim = similarity(FIXED[lang], back.text);
      check(`voice ${lang}`, `${tts[lang]} speaks ${lang} clearly`, sim >= ROUNDTRIP_MIN && back.lang === lang, `${(sim * 100).toFixed(0)}% words, lang=${back.lang}; heard back "${back.text.slice(0, 120)}"`);
    }
  } catch (err) {
    check("voices", "round trip runs", false, String(err));
  } finally {
    await w?.stop();
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────────────────────────
async function deliver(page: Page, event: string): Promise<void> {
  await page.evaluate((ev) => (globalThis as unknown as { __e2eDeliver(e: string, p: unknown): void }).__e2eDeliver(ev, null), event);
}
async function play(page: Page, pcm16k: Int16Array): Promise<void> {
  await page.evaluate(([b64]) => (globalThis as unknown as { __e2eMic: { play(b: string, r: number): Promise<void> } }).__e2eMic.play(b64!, 16_000), [pcmToBase64(pcm16k)] as const);
}
function latestState(rec: ChainRecorder): string | undefined {
  for (let i = rec.events.length - 1; i >= 0; i--) { const e = rec.events[i]!; if (e.kind === "voice_state") return e.state; }
  return undefined;
}
/** Turns a voice_error during a wait into an immediate failure instead of a timeout. */
function failIfError(rec: ChainRecorder, from: number): undefined {
  const err = rec.first("voice_error", from);
  if (err) throw new Error(`voice_error ${err.code}: ${err.message}`);
  return undefined;
}

function writeReport(): number {
  const fails = steps.filter((s) => s.status === "FAIL");
  const md = [
    `# Live suite ${STAMP}`,
    "",
    `Commit ${gitHead()} · profiles ${PROFILES.join(", ")} · languages ${LANGS.join(", ")} · ${fails.length === 0 ? "**ALL PASS**" : `**${fails.length} FAIL**`}`,
    "",
    "| | Profile | Area | Check | Detail |",
    "| --- | --- | --- | --- | --- |",
    ...steps.map((s) => `| ${s.status} | ${s.profile} | ${s.group} | ${s.name} | ${mdCell(s.detail.split("\n")[0]!).slice(0, 200)} |`),
    "",
    "Files here: `*-reply.wav` (what the Engine said), `*-voice-sample.wav` (each voice on a fixed sentence), screenshots, `*-timeline.txt` (frame order, no content), `*-daemon.log`.",
    "This folder stays on your Mac (git-ignored). It holds transcripts and replies of test phrases only.",
  ].join("\n");
  writeFileSync(join(OUT, "report.md"), `${md}\n`);
  writeFileSync(join(OUT, "report.json"), JSON.stringify({ stamp: STAMP, commit: gitHead(), steps }, null, 2));
  console.log(`\n${fails.length === 0 ? "\x1b[32mALL PASS\x1b[0m" : `\x1b[31m${fails.length} FAIL\x1b[0m`}  report: ${join(OUT, "report.md")}`);
  return fails.length === 0 ? 0 : 1;
}
/** Text safe inside a Markdown table cell: backslashes first, then pipes and HTML brackets. */
function mdCell(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function gitHead(): string {
  const r = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd: REPO_ROOT, stdout: "pipe" });
  return new TextDecoder().decode(r.stdout).trim() || "?";
}

// ── Main ────────────────────────────────────────────────────────────────────────────────────────
async function main(): Promise<number> {
  if (process.platform !== "darwin") { console.error("The live suite needs macOS (MLX voice models, Keychain, say). On Linux run `bun test` (L1)."); return 2; }
  mkdirSync(OUT, { recursive: true });
  process.env.E2E_SCREENSHOT_DIR = OUT;
  console.log(`AgenticEngine LIVE suite · ${STAMP} · out: ${OUT}`);
  for (const p of PROFILES) {
    const r = await runProfile(p).catch((err: unknown) => { check("run", "profile runs", false, String(err)); return undefined; });
    if (r && r.skipped !== true && args.get("no-roundtrip") !== "true") await roundTrip(r.stt, r.tts, r.captured);
  }
  await closeBrowser();
  return writeReport();
}

process.exit(await main());
