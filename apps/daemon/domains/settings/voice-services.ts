import { addedLanguages, DEFAULT_VOICE_LANGUAGE, isKeptLocal, VOICE_LANGUAGES, type VoiceLanguage, type VoiceSampleReply, type VoiceServiceView, type VoiceServiceVoicesReply } from "@agentic/contracts";
import type { CloudHearing, CloudSpeaking, SpeechAdapter, SpeechServices } from "../models/index.js";
import { providerForSecretName, type ApiKeyName } from "../secrets/index.js";
import type { KeyState } from "./http-routes.js";
import type { EngineSettings } from "./schema.js";
import type { VoiceServices } from "./voice-services-routes.js";

const PROVIDER = "speech:";

export interface VoiceConnectionsDeps {
  speech: SpeechServices;
  settings: () => EngineSettings;
  keyStatus: (name: ApiKeyName) => KeyState;
}

export class VoiceConnections implements VoiceServices {
  constructor(private readonly deps: VoiceConnectionsDeps) {}

  list(): VoiceServiceView[] {
    const { services = [] } = this.cloud();
    return this.deps.speech.adapters.map((a) => ({
      id: a.id,
      label: a.label,
      hears: a.hear !== undefined,
      speaks: a.speak !== undefined,
      listsVoices: a.voices !== undefined,
      ...(a.note ? { note: a.note } : {}),
      ...(a.keyPage ? { keyPage: a.keyPage } : {}),
      ...(a.custom ? { custom: true as const } : {}),
      key: this.keyOf(a.id),
      connected: services.includes(a.id),
      ...this.keyProviderOf(a.id),
      ...this.starterOf(a),
      ...(a.terms ? { terms: a.terms } : {}),
    }));
  }

  voices(service: string, q: string, cursor: string | undefined): Promise<VoiceServiceVoicesReply> {
    return this.deps.speech.voices(service, q, cursor, this.at());
  }

  sample(service: string, voice: string): Promise<VoiceSampleReply> {
    return this.deps.speech.sample(service, voice, this.at());
  }

  keyName(provider: string): ApiKeyName | undefined {
    return provider.startsWith(PROVIDER) ? this.secretOf(provider.slice(PROVIDER.length)) : undefined;
  }

  hearing(): CloudHearing | undefined {
    const { services = [], hear } = this.cloud();
    return this.isOn() && hear && services.includes(hear.service) ? this.deps.speech.hearing(hear.service, { ...hear, languages: this.expected() }, this.at()) : undefined;
  }

  speaking(): CloudSpeaking | undefined {
    const { services = [], speak } = this.cloud();
    const speaking = this.isOn() && speak && services.includes(speak.service) ? this.deps.speech.speaking(speak.service, speak, this.at()) : undefined;
    return speaking && { ...speaking, speaks: (lang) => !isKeptLocal(this.deps.settings().voice, lang) && speaking.speaks(lang) };
  }

  private expected(): VoiceLanguage[] {
    const added = addedLanguages(this.deps.settings().voice);
    return added.some((l) => l !== DEFAULT_VOICE_LANGUAGE) ? added : [];
  }

  private isOn(): boolean {
    return this.deps.settings().voice.mode === "cloud";
  }

  private cloud(): Partial<NonNullable<EngineSettings["voice"]["cloud"]>> {
    return this.deps.settings().voice.cloud ?? {};
  }

  private at(): { custom?: NonNullable<EngineSettings["voice"]["cloud"]>["custom"] } {
    const { custom } = this.cloud();
    return custom ? { custom } : {};
  }

  private secretOf(id: string): ApiKeyName | undefined {
    const adapter = this.deps.speech.adapters.find((a) => a.id === id);
    return adapter?.secret(this.at().custom) ?? undefined;
  }

  private keyProviderOf(id: string): Pick<VoiceServiceView, "keyProvider"> {
    const name = this.secretOf(id);
    return name === undefined ? {} : { keyProvider: providerForSecretName(name) };
  }

  private starterOf({ starter, lists }: SpeechAdapter): Pick<VoiceServiceView, "starter"> {
    return starter ? { starter: { ...starter, languages: VOICE_LANGUAGES.filter((lang) => lists?.(lang) ?? true) } } : {};
  }

  private keyOf(id: string): KeyState {
    const name = this.secretOf(id);
    if (name !== undefined) return this.deps.keyStatus(name);
    return this.at().custom ? "present" : "missing";
  }
}
