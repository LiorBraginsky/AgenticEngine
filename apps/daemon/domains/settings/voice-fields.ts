import { MAX_VOICE_SERVICES, SILENCE_MINUTES, type SilenceMinutes, VOICE_LANGUAGES, VOICE_MODES, VOICE_MODELS, type VoiceLanguage } from "@agentic/contracts";
import { z } from "zod";
import { parseBaseUrl } from "../models/index.js";

const ServiceId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, "lowercase letters, digits and '-'");
const Name = z.string().trim().min(1).max(200);

const Listen = z.record(z.enum(VOICE_LANGUAGES), z.string()).superRefine((listen, ctx) => {
  for (const [lang, id] of Object.entries(listen)) {
    const hears = VOICE_MODELS.some((m) => m.id === id && m.stage === "stt" && m.languages.includes(lang as VoiceLanguage));
    if (!hears) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [lang], message: `"${id}" does not hear ${lang}` });
  }
});

const Speakers = z.record(z.string(), z.string()).superRefine((speakers, ctx) => {
  for (const [model, voice] of Object.entries(speakers)) {
    const has = VOICE_MODELS.some((m) => m.id === model && (m.voices ?? []).some((v) => v.id === voice));
    if (!has) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [model], message: `"${model}" has no voice "${voice}"` });
  }
});

const Hear = z.object({ service: ServiceId, model: Name.optional() });
const Speak = z.object({ service: ServiceId, voice: Name, name: Name, model: Name.optional() });
const Custom = z.object({
  baseUrl: z
    .string()
    .max(2048)
    .superRefine((v, ctx) => {
      const r = parseBaseUrl(v);
      if (!r.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: r.detail });
    }),
  hearModel: Name.optional(),
  speakModel: Name.optional(),
  voice: Name.optional(),
});

const Cloud = z.object({
  services: z.array(ServiceId).max(MAX_VOICE_SERVICES).default([]),
  hear: Hear.optional(),
  speak: Speak.optional(),
  localLanguages: z.array(z.enum(VOICE_LANGUAGES)).max(VOICE_LANGUAGES.length).optional(),
  custom: Custom.optional(),
});

export const VoiceFields = {
  mode: z.enum(VOICE_MODES).optional(),
  listen: Listen.optional(),
  speakers: Speakers.optional(),
  cloud: Cloud.optional(),
  silenceMinutes: z.custom<SilenceMinutes>((v) => SILENCE_MINUTES.some((m) => m === v), "1, 2, 5, 10 or never").optional(),
};

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

function keepGood(value: unknown, good: (key: string, v: unknown) => boolean): unknown {
  return isObject(value) ? Object.fromEntries(Object.entries(value).filter(([k, v]) => good(k, v))) : value;
}

export function dropBadVoiceFields(file: unknown): unknown {
  if (!isObject(file) || !isObject(file["voice"])) return file;
  const voice: Json = { ...file["voice"] };
  voice["listen"] = keepGood(voice["listen"], (k, v) => Listen.safeParse({ [k]: v }).success);
  voice["speakers"] = keepGood(voice["speakers"], (k, v) => Speakers.safeParse({ [k]: v }).success);
  const cloud = voice["cloud"];
  if (isObject(cloud)) {
    const { services, localLanguages } = cloud;
    voice["cloud"] = {
      ...cloud,
      ...(Array.isArray(services) ? { services: services.filter((id) => ServiceId.safeParse(id).success).slice(0, MAX_VOICE_SERVICES) } : {}),
      ...(Array.isArray(localLanguages) ? { localLanguages: VOICE_LANGUAGES.filter((l) => localLanguages.includes(l)) } : {}),
    };
  }
  voice["cloud"] = keepGood(voice["cloud"], (k, v) => Cloud.safeParse({ [k]: v }).success);
  for (const [key, schema] of Object.entries(VoiceFields)) if (!schema.safeParse(voice[key]).success) delete voice[key];
  return { ...file, voice };
}
