import type { KeyProblem, ServiceTerms, VoiceSampleReply, VoiceServiceReason, VoiceServiceVoicesReply } from "@agentic/contracts";
import type { FetchFn } from "@agentic/kernel";
import { forgetResolved, resolveSecret, type ApiKeyName } from "../secrets/index.js";
import type { ModelRef } from "./types.js";

export type SpeechFault = VoiceServiceReason;

export class SpeechError extends Error {
  constructor(readonly code: SpeechFault, readonly status?: number) {
    super(code);
    this.name = "SpeechError";
  }
}

export interface CustomSpeech {
  baseUrl: string;
  hearModel?: string | undefined;
  speakModel?: string | undefined;
}

export type LiveSocket = WebSocket & { terminate(): void };
const HeaderSocket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => LiveSocket;
export type ConnectFn = (url: string, headers: Record<string, string>) => LiveSocket;

export type SpeechRefusal = (status: number, body: string) => KeyProblem | undefined;

export interface SpeechCall {
  fetch: FetchFn;
  connect: ConnectFn;
  key: string | undefined;
  signal?: AbortSignal | undefined;
  custom?: CustomSpeech | undefined;
  refusal?: SpeechRefusal | undefined;
}

export type OnPcm = (pcm: Int16Array) => void;
export type HeardSpeech = { text: string; lang: string };
export type SpeechVoices = Omit<Extract<VoiceServiceVoicesReply, { reachable: true }>, "reachable">;
export type SpeechSample = Omit<Extract<VoiceSampleReply, { ok: true }>, "ok">;

export interface SpeechAdapter {
  id: string;
  label: string;
  note?: string;
  keyPage?: string;
  custom?: true;
  keyOptional?: true;
  starter?: { id: string; name: string };
  terms?: ServiceTerms;
  refusal?: SpeechRefusal;
  secret(custom: CustomSpeech | undefined): ApiKeyName | null;
  hearModel?(custom: CustomSpeech | undefined): string;
  hear?(pcm: Int16Array, opts: { model: string; languages: readonly string[] }, call: SpeechCall): Promise<HeardSpeech>;
  speakModel?(custom: CustomSpeech | undefined): string;
  speak?(text: string, opts: { model: string; voice: string; lang: string; speed: number }, onPcm: OnPcm, call: SpeechCall): Promise<void>;
  speaks?(lang: string, opts: { model: string; voice: string }): boolean;
  lists?(lang: string): boolean;
  voices?(q: string, cursor: string | undefined, call: SpeechCall): Promise<SpeechVoices>;
  sample?(voice: string, call: SpeechCall): Promise<SpeechSample>;
}

export interface CloudHearing {
  id: string;
  label: string;
  model?: string;
  hear(pcm: Int16Array, signal?: AbortSignal): Promise<HeardSpeech>;
}

export interface CloudSpeaking {
  id: string;
  label: string;
  model?: string;
  speaks(lang: string): boolean;
  speak(text: string, lang: string, onPcm: OnPcm, signal?: AbortSignal, speed?: number): Promise<void>;
}

export interface SpeechConnection {
  custom?: CustomSpeech | undefined;
}

export interface SpeechLedger {
  recordSpeech<T>(ref: ModelRef, run: () => Promise<T>): Promise<T>;
}

export interface SpeechServicesOptions {
  adapters: readonly SpeechAdapter[];
  ledger: SpeechLedger;
  fetch?: FetchFn;
  connect?: ConnectFn;
  resolveKey?: (name: ApiKeyName) => string | undefined;
}

export function speechName(id: string): string {
  return `speech:${id}`;
}

export class SpeechServices {
  readonly adapters: readonly SpeechAdapter[];
  private readonly fetch: FetchFn;
  private readonly connect: ConnectFn;

  constructor(private readonly opts: SpeechServicesOptions) {
    this.adapters = opts.adapters;
    this.fetch = opts.fetch ?? ((u, i) => fetch(u, i));
    this.connect = opts.connect ?? ((url, headers) => new HeaderSocket(url, { headers }));
  }

  hearing(id: string, choice: { model?: string | undefined; languages?: readonly string[] }, at: SpeechConnection): CloudHearing | undefined {
    const adapter = this.find(id);
    if (!adapter?.hear || !adapter.hearModel) return undefined;
    const model = choice.model ?? adapter.hearModel(at.custom);
    const { languages = [] } = choice;
    return {
      id: speechName(id),
      label: adapter.label,
      model,
      hear: (pcm, signal) => this.paid(adapter, model, at, signal, (call) => adapter.hear?.(pcm, { model, languages }, call) ?? failed()),
    };
  }

  speaking(id: string, choice: { voice: string; model?: string | undefined }, at: SpeechConnection): CloudSpeaking | undefined {
    const adapter = this.find(id);
    if (!adapter?.speak || !adapter.speakModel) return undefined;
    const model = choice.model ?? adapter.speakModel(at.custom);
    return {
      id: speechName(id),
      label: adapter.label,
      model,
      speaks: (lang) => adapter.speaks?.(lang, { model, voice: choice.voice }) ?? true,
      speak: (text, lang, onPcm, signal, speed = 1) =>
        this.paid(adapter, model, at, signal, (call) => adapter.speak?.(text, { model, voice: choice.voice, lang, speed }, onPcm, call) ?? failed()),
    };
  }

  async voices(id: string, q: string, cursor: string | undefined, at: SpeechConnection): Promise<VoiceServiceVoicesReply> {
    const adapter = this.find(id);
    if (!adapter?.voices) return { reachable: false, reason: "unavailable" };
    try {
      return { reachable: true, ...(await this.keyed(adapter, at, undefined, (call) => adapter.voices?.(q, cursor, call) ?? failed())) };
    } catch (err) {
      return { reachable: false, reason: faultOf(err) };
    }
  }

  async sample(id: string, voice: string, at: SpeechConnection): Promise<VoiceSampleReply> {
    const adapter = this.find(id);
    if (!adapter?.sample) return { ok: false, reason: "unavailable" };
    try {
      return { ok: true, ...(await this.keyed(adapter, at, undefined, (call) => adapter.sample?.(voice, call) ?? failed())) };
    } catch (err) {
      return { ok: false, reason: faultOf(err) };
    }
  }

  private find(id: string): SpeechAdapter | undefined {
    return this.adapters.find((a) => a.id === id);
  }

  private paid<T>(adapter: SpeechAdapter, model: string, at: SpeechConnection, signal: AbortSignal | undefined, run: (call: SpeechCall) => Promise<T>): Promise<T> {
    return this.keyed(adapter, at, signal, (call) => {
      const ref: ModelRef = { provider: adapter.id, model, ...(adapter.custom && adapter.secret(at.custom) === null ? { local: true } : {}) };
      return this.opts.ledger.recordSpeech(ref, () => run(call));
    });
  }

  private async keyed<T>(adapter: SpeechAdapter, at: SpeechConnection, signal: AbortSignal | undefined, run: (call: SpeechCall) => Promise<T>): Promise<T> {
    if (adapter.custom && at.custom === undefined) throw new SpeechError("unavailable");
    const name = adapter.secret(at.custom);
    const key = name === null ? undefined : (this.opts.resolveKey ?? keyInKeychain)(name);
    if (name !== null && key === undefined && !adapter.keyOptional) throw new SpeechError("no_key");
    try {
      return await run({ fetch: this.fetch, connect: this.connect, key, signal, custom: at.custom, refusal: adapter.refusal });
    } catch (err) {
      const code = faultOf(err);
      if (code === "refused" && name !== null) forgetResolved(name);
      throw new SpeechError(code);
    }
  }
}

function keyInKeychain(name: ApiKeyName): string | undefined {
  const r = resolveSecret(name);
  return r.ok ? r.key : undefined;
}

export function faultOf(err: unknown): SpeechFault {
  return err instanceof SpeechError ? err.code : "failed";
}

function failed(): Promise<never> {
  return Promise.reject(new SpeechError("failed"));
}
