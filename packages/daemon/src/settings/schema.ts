/**
 * Engine settings (architecture §5: defaults → user settings file → environment).
 *
 * One typed object, persisted as <dataDir>/settings.json and edited by the settings
 * screen. Secrets are never part of it: keys live in the Keychain (ADR-0019 §4); this
 * object only says which provider and model serve each role.
 *
 * Parsing is lenient about what is missing (every section has a default, so an older
 * file keeps working) and strict about what is present (a bad model ref or an unsafe
 * base URL is an error, never silently replaced by another vendor).
 */
import { z } from "zod";
import { parseBaseUrl, parseModelRef, ENDPOINT_PROFILES } from "../models/config.js";
import { COMPAT_ENDPOINT_NAME } from "../secrets/cloud-secrets.js";
import {
  CHARACTERS,
  PRESENCE_MODES,
  REPLY_LANGUAGES,
  VOICE_LANGUAGES,
  defaultStt,
  defaultTts,
  voiceModel,
  type VoiceLanguage,
} from "./catalog.js";

export const SETTINGS_VERSION = 1;

/** ADR-0022 §1: never / this once / on armed triggers. */
export const PERMISSION_LEVELS = ["never", "once", "armed"] as const;
const Permission = z.enum(PERMISSION_LEVELS);

const HHMM = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "expected HH:MM");

/** `vendor:model[@endpoint]`, checked with the model layer's own parser. `null` = engine default. */
const ModelRefString = z
  .string()
  .max(200)
  .nullable()
  .superRefine((v, ctx) => {
    if (v === null) return;
    const r = parseModelRef(v);
    if (!r.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: r.detail });
  });

const Endpoint = z.object({
  baseUrl: z
    .string()
    .max(2048)
    .superRefine((v, ctx) => {
      const r = parseBaseUrl(v);
      if (!r.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: r.detail });
    }),
  profile: z.enum(ENDPOINT_PROFILES),
});

const EndpointName = z.string().max(40).regex(COMPAT_ENDPOINT_NAME, "lowercase letters, digits and '-'");

function voiceId(stage: "stt" | "tts", lang?: VoiceLanguage) {
  return z.string().superRefine((v, ctx) => {
    const m = voiceModel(v);
    if (!m || m.stage !== stage) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `unknown ${stage} model "${v}"` });
    else if (lang && !m.languages.includes(lang)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `"${v}" does not speak ${lang}` });
    }
  });
}

const TtsVoices = z.object(
  Object.fromEntries(VOICE_LANGUAGES.map((l) => [l, voiceId("tts", l).default(defaultTts(l))])) as Record<
    VoiceLanguage,
    z.ZodDefault<z.ZodEffects<z.ZodString>>
  >,
);

export const EngineSettingsSchema = z
  .object({
    version: z.literal(SETTINGS_VERSION).default(SETTINGS_VERSION),
    /**
     * Which agent answers: the real model on the brain role, or the offline mock.
     * `default` leaves the choice to the environment (LLM_PROVIDER), which is the mock.
     */
    agent: z.enum(["default", "llm", "mock"]).default("default"),
    models: z
      .object({
        brain: ModelRefString.default(null),
        fast: ModelRefString.default(null),
        memory: ModelRefString.default(null),
      })
      .default({}),
    /** Named OpenAI-compatible endpoints (`openai-compat:<model>@<name>`). */
    endpoints: z
      .record(EndpointName, Endpoint)
      .refine((r) => Object.keys(r).length <= 16, "at most 16 endpoints")
      .default({ ollama: { baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama" } }),
    voice: z
      .object({
        /**
         * Voice conversation on or off (off until Lior's live Mac test signs it off). Read at daemon
         * start as AGENTIC_VOICE=1; an AGENTIC_VOICE in the environment still wins.
         */
        enabled: z.boolean().default(false),
        stt: voiceId("stt").default(defaultStt()),
        /** One voice per reply language (ADR-0020 decision 3). */
        tts: TtsVoices.default({}),
        /**
         * The language the assistant replies in. Input language is never locked
         * (ADR-0020 decision 4), so there is deliberately no setting for it.
         */
        replyLanguage: z.enum(REPLY_LANGUAGES).default("auto"),
      })
      .default({}),
    presence: z
      .object({
        mode: z.enum(PRESENCE_MODES).default("orb"),
        character: z.enum(CHARACTERS).default("ember"),
      })
      .default({}),
    /** ADR-0022 §1 defaults: remember on, prepare on armed triggers, speak first off. */
    proactivity: z
      .object({
        remember: Permission.default("armed"),
        prepare: Permission.default("armed"),
        speakFirst: Permission.default("never"),
        quietHours: z.object({ start: HHMM, end: HHMM }).default({ start: "21:00", end: "08:00" }),
      })
      .default({}),
  })
  .superRefine((s, ctx) => {
    // A role on an OpenAI-compatible endpoint must name one that is defined here, so the
    // settings file alone is enough to run it.
    for (const role of ["brain", "fast", "memory"] as const) {
      const raw = s.models[role];
      if (raw === null) continue;
      const r = parseModelRef(raw);
      if (r.ok && r.value.endpoint !== undefined && !(r.value.endpoint in s.endpoints)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["models", role],
          message: `endpoint "${r.value.endpoint}" is not defined`,
        });
      }
    }
  });

export type EngineSettings = z.infer<typeof EngineSettingsSchema>;

export function defaultSettings(): EngineSettings {
  return EngineSettingsSchema.parse({});
}

export type SettingsParse = { ok: true; value: EngineSettings } | { ok: false; issues: string[] };

/** Parse untrusted input (a file or an HTTP body). Never throws. */
export function parseSettings(input: unknown): SettingsParse {
  const r = EngineSettingsSchema.safeParse(input);
  if (r.success) return { ok: true, value: r.data };
  return { ok: false, issues: r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
}
