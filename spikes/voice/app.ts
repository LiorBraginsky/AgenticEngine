/// <reference lib="dom" />
/**
 * Browser side of the voice spike. Measures, per turn:
 *  - latency: the user's last voice frame on the mic → first assistant audio on the output,
 *  - barge-in stop: user starts talking over the assistant → assistant audio goes silent,
 *  - whether the brain (`ask_engine` → Claude) was used and how long it took.
 * No audio is stored. "Download results" saves timings and captions as JSON.
 */

import phraseFile from "./phrases.json";

type Phrase = { kind: string; text: string };
const ALL_PHRASES = phraseFile as unknown as Record<string, Phrase[]>;
// A live run reads at most 8 phrases (Lior, 2026-12-09: more is too much talking). Take every
// non-plain phrase (numbers, surzhyk, mixed) first, then fill with plain ones. The offline STT check
// (local/stt_eval.py) still uses the whole file.
const LIVE_RUN_MAX = 8;
const PHRASES: Record<string, Phrase[]> = Object.fromEntries(
  Object.entries(ALL_PHRASES)
    .filter(([, list]) => Array.isArray(list))
    .map(([lang, list]) => {
      const special = list.filter((p) => p.kind !== "plain");
      const plain = list.filter((p) => p.kind === "plain");
      return [lang, [...plain.slice(0, Math.max(0, LIVE_RUN_MAX - special.length)), ...special].slice(0, LIVE_RUN_MAX)];
    }),
);

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const token = new URLSearchParams(location.hash.slice(1)).get("t") ?? "";

type Turn = { role: "user" | "assistant"; text: string };
type Row = {
  n: number;
  vendor: string;
  lang: string;
  latencyMs?: number;
  tool?: string;
  brainMs?: number;
  bargeStopMs?: number;
  verdict?: string;
  stages?: Record<string, number>;
  said?: string;
  kind?: string;
  heard?: string;
  wer?: number;
  at: string;
};

const state = {
  vendor: "openai",
  lang: "en",
  rows: [] as Row[],
  history: [] as Turn[],
  echoEvents: 0,
  usage: [] as unknown[],
  stop: null as null | (() => void),
  script: { lang: "", i: 0 },
};

// ---- script mode: read phrases from phrases.json, score each heard transcript by word error rate.

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’ʼ]/g, "'")
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** Word error rate: word-level edit distance divided by the number of words said. */
function wordErrorRate(said: string, heard: string): number {
  const r = words(said);
  const h = words(heard);
  let d = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const next = [i];
    for (let j = 1; j <= h.length; j++) {
      next[j] = Math.min(d[j] + 1, next[j - 1] + 1, d[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    }
    d = next;
  }
  return d[h.length] / Math.max(1, r.length);
}

function scriptPhrase(): Phrase | undefined {
  return PHRASES[state.script.lang]?.[state.script.i];
}

function renderScript() {
  const list = PHRASES[state.script.lang] ?? [];
  const p = scriptPhrase();
  $("script-phrase").textContent = state.script.lang ? (p ? p.text : "Done: download the results.") : "";
  $("script-progress").textContent = state.script.lang ? `${Math.min(state.script.i + 1, list.length)} / ${list.length}` : "";
  const scored = state.rows.filter((r) => r.wer !== undefined && r.kind === "plain");
  const mean = scored.reduce((a, r) => a + (r.wer ?? 0), 0) / Math.max(1, scored.length);
  $("script-score").textContent = scored.length
    ? `Plain phrases: word error rate ${(mean * 100).toFixed(1)}% over ${scored.length}. Numbers, surzhyk and mixed phrases: mark them understood ✓ or wrong ✗.`
    : "";
}

/** A user turn was transcribed: attach the phrase being read and move to the next one. */
function scoreHeard(row: Row, heard: string) {
  const p = scriptPhrase();
  if (!p) return;
  row.said = p.text;
  row.kind = p.kind;
  row.heard = heard;
  row.wer = Math.round(wordErrorRate(p.text, heard) * 100) / 100;
  state.script.i += 1;
  renderScript();
}

/** The last user turn is being continued: rewind the script and the history by one turn. */
function undoLastTurn() {
  const row = [...state.rows].reverse().find((r) => r.heard !== undefined);
  if (state.script.lang && row && state.script.i > 0) {
    state.script.i -= 1;
    row.said = row.kind = row.heard = row.wer = undefined;
    renderScript();
  }
  while (state.history.at(-1)?.role === "assistant") state.history.pop();
  if (state.history.at(-1)?.role === "user") state.history.pop();
  caption("sys", "continuing the previous phrase");
}

async function api<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-spike-token": token },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

// --- captions ---------------------------------------------------------------------------------

function caption(kind: "user" | "assistant" | "sys", text: string) {
  const box = $("captions");
  const last = box.lastElementChild as HTMLElement | null;
  if (kind !== "sys" && last?.dataset.kind === kind && last.dataset.open === "1") {
    last.textContent += text;
  } else {
    if (last) last.dataset.open = "0";
    const p = document.createElement("div");
    p.className = kind;
    p.dataset.kind = kind;
    p.dataset.open = "1";
    p.textContent = (kind === "sys" ? "· " : kind === "user" ? "You: " : "Jarvis: ") + text;
    box.append(p);
  }
  box.scrollTop = box.scrollHeight;
  if (kind !== "sys") {
    const h = state.history.at(-1);
    if (h && h.role === kind) h.text += text;
    else state.history.push({ role: kind, text });
  }
}

function setState(s: string) {
  $("state").textContent = s;
}

// --- turn metrics -----------------------------------------------------------------------------

const MIC_TH = 0.03;
const OUT_TH = 0.01;

function rms(an: AnalyserNode, buf: Float32Array<ArrayBuffer>) {
  an.getFloatTimeDomainData(buf);
  let s = 0;
  for (const v of buf) s += v * v;
  return Math.sqrt(s / buf.length);
}

function newRow(): Row {
  const row: Row = { n: state.rows.length + 1, vendor: state.vendor, lang: state.lang, at: new Date().toISOString() };
  state.rows.push(row);
  return row;
}

function render() {
  const tb = $("turns");
  tb.replaceChildren(
    ...state.rows
      .slice()
      .reverse()
      .map((r) => {
        const tr = document.createElement("tr");
        for (const v of [r.n, r.vendor, r.lang, r.latencyMs, r.tool, r.brainMs, r.bargeStopMs, r.verdict, r.said, r.heard, r.wer]) {
          const td = document.createElement("td");
          td.textContent = v === undefined ? "" : String(v);
          tr.append(td);
        }
        return tr;
      }),
  );
}

function startMeters(ctx: AudioContext, micNode: AudioNode, outNode: AudioNode) {
  const mic = ctx.createAnalyser();
  const out = ctx.createAnalyser();
  mic.fftSize = out.fftSize = 512;
  micNode.connect(mic);
  outNode.connect(out);
  const buf = new Float32Array(new ArrayBuffer(512 * 4));

  let lastMicVoice = 0;
  let userSpokeSinceOut = false;
  let outActive = false;
  let lastOutAudio = 0;
  let micRunStart = 0;
  let bargeAt = 0;
  let current: Row | null = null;
  // A turn the server announced before its audio reached the speakers (local mode sends its stage
  // timings just ahead of the first audio chunk); the meter fills in latency on the same row.
  let pending: Row | null = null;

  const timer = setInterval(() => {
    const now = performance.now();
    const m = rms(mic, buf);
    const o = rms(out, buf);
    ($("mic-meter").firstElementChild as HTMLElement).style.width = `${Math.min(100, m * 600)}%`;
    ($("out-meter").firstElementChild as HTMLElement).style.width = `${Math.min(100, o * 600)}%`;

    const micOn = m > MIC_TH;
    if (micOn) {
      lastMicVoice = now;
      if (!micRunStart) micRunStart = now;
      if (!outActive) userSpokeSinceOut = true;
    } else if (now - lastMicVoice > 120) {
      micRunStart = 0;
    }

    if (o > OUT_TH) {
      if (!outActive && now - lastOutAudio > 400) {
        // assistant starts a new stretch of audio
        if (userSpokeSinceOut) {
          current = pending ?? newRow();
          pending = null;
          current.latencyMs = Math.round(now - lastMicVoice);
          userSpokeSinceOut = false;
          render();
        }
      }
      outActive = true;
      lastOutAudio = now;
      // user talking over the assistant for 200ms counts as barge-in
      if (!bargeAt && micRunStart && now - micRunStart > 200) bargeAt = micRunStart;
    } else if (outActive && now - lastOutAudio > 150) {
      outActive = false;
      if (bargeAt) {
        const row = current ?? newRow();
        row.bargeStopMs = Math.round(lastOutAudio - bargeAt);
        bargeAt = 0;
        userSpokeSinceOut = true;
        render();
      }
    }
    $("live").textContent = outActive ? "speaking" : micOn ? "you're talking" : "listening";
  }, 20);

  return {
    currentRow: () => current ?? newRow(),
    beginTurn: () => (pending ??= newRow()),
    stop: () => clearInterval(timer),
  };
}

async function getMic(): Promise<MediaStream> {
  const aec = ($("aec") as HTMLInputElement).checked;
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: aec, noiseSuppression: aec, autoGainControl: aec, channelCount: 1 },
  });
}

// --- OpenAI GPT-Live over WebRTC, client delegation -------------------------------------------

async function startOpenAI() {
  const ctx = new AudioContext();
  const pc = new RTCPeerConnection();
  const audio = new Audio();
  audio.autoplay = true;
  const mic = await getMic();
  for (const t of mic.getAudioTracks()) pc.addTrack(t, mic);
  const outGain = ctx.createGain();
  outGain.gain.value = 0; // analysis only; playback goes through <audio> (the WebRTC path AEC knows)
  outGain.connect(ctx.destination);
  const micSrc = ctx.createMediaStreamSource(mic);
  const outTap = ctx.createGain();
  outTap.connect(outGain);
  const meters = startMeters(ctx, micSrc, outTap);

  pc.addEventListener("track", (ev) => {
    const stream = new MediaStream([ev.track]);
    audio.srcObject = stream;
    ctx.createMediaStreamSource(stream).connect(outTap);
    void audio.play().catch(() => caption("sys", "Autoplay blocked: click the page"));
  });

  const dc = pc.createDataChannel("oai-events");
  dc.addEventListener("message", async ({ data }) => {
    const ev = JSON.parse(String(data)) as Record<string, unknown> & { type: string };
    switch (ev.type) {
      case "session.started":
        setState("connected");
        caption("sys", "session started");
        break;
      case "session.input_transcript.delta":
        caption("user", String(ev.delta ?? ""));
        break;
      case "session.output_transcript.delta":
        caption("assistant", String(ev.delta ?? ""));
        break;
      case "session.delegation.created": {
        const delegation = ev.delegation as { id: string };
        const row = meters.currentRow();
        row.tool = "ask_engine";
        caption("sys", "→ delegating to Claude");
        const lastUser = [...state.history].reverse().find((t) => t.role === "user")?.text ?? "";
        try {
          const r = await api<{ answer: string; ms: number }>("/api/ask_engine", {
            question: lastUser,
            history: state.history,
          });
          row.brainMs = r.ms;
          caption("sys", `← Claude ${r.ms} ms: ${r.answer}`);
          dc.send(
            JSON.stringify({
              type: "session.commentary.append",
              event_id: `r_${Date.now()}`,
              delegation_id: delegation.id,
              content: r.answer,
            }),
          );
        } catch (err) {
          caption("sys", `ask_engine failed: ${String(err)}`);
          dc.send(
            JSON.stringify({
              type: "session.commentary.append",
              event_id: `r_${Date.now()}`,
              delegation_id: delegation.id,
              content: "The backend failed to answer. Tell the user you could not check that right now.",
            }),
          );
        }
        render();
        break;
      }
      case "session.closed":
        state.usage.push({ vendor: "openai", usage: ev.usage });
        caption("sys", `closed; usage ${JSON.stringify(ev.usage)}`);
        cleanup();
        break;
      case "error":
        caption("sys", `error ${JSON.stringify(ev).slice(0, 300)}`);
        break;
      default:
        break;
    }
  });

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await new Promise<void>((resolve) => {
    if (pc.iceGatheringState === "complete") return resolve();
    const t = setTimeout(resolve, 3000);
    pc.addEventListener("icegatheringstatechange", () => {
      if (pc.iceGatheringState === "complete") {
        clearTimeout(t);
        resolve();
      }
    });
  });
  const result = await api<{ session: { id: string }; transport: { sdp: string } }>("/api/openai/session", {
    sdp: pc.localDescription?.sdp,
  });
  await pc.setRemoteDescription({ type: "answer", sdp: result.transport.sdp });
  setState("connecting…");

  let closing = false;
  function cleanup() {
    meters.stop();
    mic.getTracks().forEach((t) => t.stop());
    dc.close();
    pc.close();
    void ctx.close();
    audio.srcObject = null;
    setState("idle");
    toggle(false);
  }
  state.stop = () => {
    if (closing) return;
    closing = true;
    if (dc.readyState === "open") {
      dc.send(JSON.stringify({ type: "session.close" }));
      setTimeout(cleanup, 8000);
    } else cleanup();
  };
}

// --- Gemini Live through the local relay --------------------------------------------------------

const CAPTURE_WORKLET = `
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = []; this.ratio = sampleRate / 16000; this.acc = 0; }
  process(inputs) {
    const ch = inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc += 1;
      if (this.acc >= this.ratio) { this.acc -= this.ratio; this.buf.push(ch[i]); }
    }
    if (this.buf.length >= 640) {
      const out = new Int16Array(this.buf.length);
      for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, this.buf[i])) * 0x7fff;
      this.port.postMessage(out.buffer, [out.buffer]);
      this.buf = [];
    }
    return true;
  }
}
registerProcessor("capture", Capture);
`;

function b64(buf: ArrayBuffer) {
  let s = "";
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function startGemini(path = "/ws/gemini") {
  const ctx = new AudioContext();
  const mic = await getMic();
  const micSrc = ctx.createMediaStreamSource(mic);
  const out = ctx.createGain();
  out.connect(ctx.destination);
  const meters = startMeters(ctx, micSrc, out);

  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: "text/javascript" })));
  const cap = new AudioWorkletNode(ctx, "capture");
  micSrc.connect(cap);

  const ws = new WebSocket(`ws://${location.host}${path}?t=${encodeURIComponent(token)}`);
  let ready = false;
  cap.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
    if (!ready || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ realtimeInput: { audio: { data: b64(e.data), mimeType: "audio/pcm;rate=16000" } } }));
  };

  let playHead = 0;
  const playing = new Set<AudioBufferSourceNode>();
  function play(base64: string, rate: number) {
    const bin = atob(base64);
    const n = bin.length / 2;
    const ab = ctx.createBuffer(1, n, rate);
    const ch = ab.getChannelData(0);
    for (let i = 0; i < n; i++) {
      const v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
      ch[i] = (v >= 0x8000 ? v - 0x10000 : v) / 0x8000;
    }
    const src = ctx.createBufferSource();
    src.buffer = ab;
    src.connect(out);
    playHead = Math.max(playHead, ctx.currentTime + 0.02);
    src.start(playHead);
    playHead += ab.duration;
    playing.add(src);
    src.onended = () => playing.delete(src);
  }
  function flush() {
    for (const s of playing) s.stop();
    playing.clear();
    playHead = 0;
  }

  ws.onmessage = (e) => {
    const msg = JSON.parse(String(e.data));
    if (msg.setupComplete) {
      // Local mode: the language select is the reply language; what the user says is not restricted.
      if (path === "/ws/local") ws.send(JSON.stringify({ spikeSession: { lang: state.lang } }));
      ready = true;
      setState("connected");
      caption("sys", "session started");
    }
    if (msg.spikeError) caption("sys", `error: ${msg.spikeError}`);
    if (msg.spikeClosed) caption("sys", `upstream closed ${msg.spikeClosed.code} ${msg.spikeClosed.reason}`);
    if (msg.spikeTool) {
      const row = meters.currentRow();
      row.tool = "ask_engine";
      row.brainMs = msg.spikeTool.brainMs;
      caption("sys", `Claude ${msg.spikeTool.brainMs ?? "?"} ms: ${msg.spikeTool.answer ?? "(failed)"}`);
      render();
    }
    if (msg.spikeStages) {
      const st = msg.spikeStages as Record<string, number>;
      const row = meters.beginTurn();
      row.stages = st;
      caption("sys", `stages: ${Object.entries(st).map(([k, v]) => `${k}=${v}`).join(" ")}`);
      render();
    }
    if (msg.usageMetadata) state.usage.push({ vendor: "gemini", usage: msg.usageMetadata });
    const sc = msg.serverContent;
    if (!sc) return;
    if (sc.interrupted) {
      flush();
      // Local mode: the sidecar says how much voice it heard before cutting in; playback stops here at once.
      const barge = msg.spikeBarge as { voiceMs?: number; continued?: boolean } | undefined;
      if (barge?.voiceMs !== undefined) {
        meters.currentRow().bargeStopMs = barge.voiceMs;
        render();
      }
      // The sidecar took the previous turn back: the user was still talking. Its transcript will
      // come again, joined with the rest, so un-score it and drop it from the history.
      if (barge?.continued) undoLastTurn();
    }
    if (sc.inputTranscription?.text) {
      caption("user", sc.inputTranscription.text);
      // The local sidecar sends one whole transcript per turn, so it can be scored as is.
      if (path === "/ws/local" && state.script.lang) {
        scoreHeard(meters.beginTurn(), sc.inputTranscription.text);
        render();
      }
    }
    if (sc.outputTranscription?.text) caption("assistant", sc.outputTranscription.text);
    for (const part of sc.modelTurn?.parts ?? []) {
      const d = part.inlineData;
      if (d?.data && String(d.mimeType).startsWith("audio/pcm")) {
        const rate = Number(/rate=(\d+)/.exec(d.mimeType)?.[1] ?? 24000);
        play(d.data, rate);
      }
    }
  };
  ws.onclose = () => cleanup();

  function cleanup() {
    meters.stop();
    flush();
    mic.getTracks().forEach((t) => t.stop());
    void ctx.close();
    setState("idle");
    toggle(false);
  }
  state.stop = () => ws.close();
  setState("connecting…");
}

// --- wiring -----------------------------------------------------------------------------------

function toggle(running: boolean) {
  ($("start") as HTMLButtonElement).disabled = running;
  ($("stop") as HTMLButtonElement).disabled = !running;
}

$("start").addEventListener("click", async () => {
  state.vendor = ($("vendor") as HTMLSelectElement).value;
  state.lang = ($("lang") as HTMLSelectElement).value;
  toggle(true);
  caption("sys", `start ${state.vendor} (${state.lang}, AEC ${($("aec") as HTMLInputElement).checked ? "on" : "off"})`);
  try {
    if (state.vendor === "openai") await startOpenAI();
    else if (state.vendor === "local") await startGemini("/ws/local");
    else await startGemini();
  } catch (err) {
    caption("sys", `failed: ${err instanceof Error ? err.message : String(err)}`);
    toggle(false);
    setState("idle");
  }
});
$("stop").addEventListener("click", () => state.stop?.());
$("script").addEventListener("change", () => {
  state.script = { lang: ($("script") as HTMLSelectElement).value, i: 0 };
  renderScript();
});
$("script-skip").addEventListener("click", () => {
  state.script.i += 1;
  renderScript();
});
$("mark-ok").addEventListener("click", () => {
  const r = state.rows.at(-1);
  if (r) r.verdict = "ok";
  render();
});
$("mark-bad").addEventListener("click", () => {
  const r = state.rows.at(-1);
  if (r) r.verdict = "wrong";
  render();
});
$("mark-echo").addEventListener("click", () => {
  state.echoEvents += 1;
  caption("sys", `echo event logged (${state.echoEvents})`);
});
$("download").addEventListener("click", () => {
  const blob = new Blob(
    [JSON.stringify({ ua: navigator.userAgent, rows: state.rows, echoEvents: state.echoEvents, usage: state.usage, history: state.history }, null, 2)],
    { type: "application/json" },
  );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `voice-spike-${Date.now()}.json`;
  a.click();
});

void api<{ anthropic: boolean; openai: boolean; google: boolean; models: Record<string, string> }>("/api/status", {})
  .then((s) => {
    $("keys").textContent =
      `keys: anthropic ${s.anthropic ? "✓" : "✗"} · openai ${s.openai ? "✓" : "✗"} · google ${s.google ? "✓" : "✗"}` +
      ` — models: ${Object.entries(s.models).map(([k, v]) => `${k}=${v}`).join(", ")}`;
  })
  .catch((e) => ($("keys").textContent = `status failed: ${String(e)}`));
