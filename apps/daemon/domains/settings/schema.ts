import { DEFAULT_STT, MAX_MY_MODELS, THINKING_LEVELS } from "@agentic/contracts";
import { z } from "zod";
import { DEFAULT_ROLE_MODELS, parseBaseUrl, parseModelRef, ENDPOINT_PROFILES } from "../models/index.js";
import { COMPAT_ENDPOINT_NAME } from "../secrets/index.js";
import {
  CHARACTERS,
  MAX_COLOR_DOTS,
  MAX_HUE,
  PANEL_KINDS,
  PILL_POSITIONS,
  PILL_STYLES,
  PRESENCE_MODES,
  THEMES,
  REPLY_LANGUAGES,
  SPEECH_SPEEDS,
  VOICE_LANGUAGES,
  WINDOW_KINDS,
  defaultColor,
  defaultTts,
  defaultTtsLanguages,
  voiceModel,
  type VoiceLanguage,
  type WindowKind,
} from "./catalog.js";
import { dropBadLimits, LimitFields } from "./limit-fields.js";
import { dropBadVoiceFields, VoiceFields } from "./voice-fields.js";

export const SETTINGS_VERSION = 1;

export const PERMISSION_LEVELS = ["never", "once", "armed"] as const;
const Permission = z.enum(PERMISSION_LEVELS);

export const HOTKEY_KEYS = [
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".split(""),
  ...Array.from({ length: 20 }, (_, i) => `F${i + 1}`),
  "Space", "Enter", "Tab", "Backspace", "Delete", "Home", "End", "PageUp", "PageDown",
  "Up", "Down", "Left", "Right",
  "Comma", "Period", "Slash", "Semicolon", "Quote", "BracketLeft", "BracketRight", "Backslash", "Minus", "Equal", "Backquote",
] as const;
export const HOTKEY_BARE_KEYS: readonly string[] = [...Array.from({ length: 20 }, (_, i) => `F${i + 1}`), "PageUp", "PageDown"];
const HOTKEY_RE = new RegExp(`^(CommandOrControl\\+)?(Control\\+)?(Alt\\+)?(Shift\\+)?(${HOTKEY_KEYS.join("|")})$`);
export const DEFAULT_HOTKEYS = { palette: "CommandOrControl+Shift+Space", voice: "CommandOrControl+Control+O" } as const;
const hotkey = (bare: boolean) =>
  z
    .string()
    .max(64)
    .refine((v) => {
      const m = HOTKEY_RE.exec(v);
      if (m === null) return false;
      if (m[1] !== undefined || m[2] !== undefined || m[3] !== undefined) return true;
      return bare && HOTKEY_BARE_KEYS.includes(m[5] ?? "");
    }, bare
      ? "expected a hotkey like CommandOrControl+Shift+Space (with ⌘, ⌃ or ⌥), or PageUp / F1–F20 alone"
      : "expected a hotkey like CommandOrControl+Shift+Space (with ⌘, ⌃ or ⌥)");
export const RESERVED_HOTKEY = "Control+Alt+M";
const MUTE_MSG = "⌃⌥M is the mute-microphone hotkey";
const PaletteHotkey = hotkey(false).refine((v) => v !== RESERVED_HOTKEY, MUTE_MSG);
const VoiceHotkey = hotkey(true).refine((v) => v !== RESERVED_HOTKEY, MUTE_MSG);

export const USAGE_MODES = ["keyboard", "voice", "both"] as const;
export type UsageMode = (typeof USAGE_MODES)[number];

const BackgroundWork = z.enum(["on", "off"]).nullable().default(null);

const HHMM = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "expected HH:MM");

const ModelRefText = z
  .string()
  .max(200)
  .superRefine((v, ctx) => {
    const r = parseModelRef(v);
    if (!r.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: r.detail });
  });
const ModelRefString = ModelRefText.nullable();

const MyModels = z
  .array(z.object({ ref: ModelRefText, name: z.string().min(1).max(200), tools: z.boolean().optional(), tasks: z.boolean().optional(), paused: z.boolean().optional() }))
  .max(MAX_MY_MODELS)
  .refine((list) => new Set(list.map((m) => m.ref)).size === list.length, "each model once");

const Endpoint = z.object({
  baseUrl: z
    .string()
    .max(2048)
    .superRefine((v, ctx) => {
      const r = parseBaseUrl(v);
      if (!r.ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: r.detail });
    }),
  profile: z.enum(ENDPOINT_PROFILES),
  tools: z.boolean().optional(),
});

const Origin = z.string().max(2048).refine((v) => {
  const r = parseBaseUrl(v);
  return r.ok && new URL(v).origin === v;
}, "an address without a path");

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

const OLD_DEFAULT_TTS = { uk: "holos-uk", en: "kokoro-en", ru: "qwen3-tts-ru" } as const;
const OLD_LANGUAGES = ["uk", "en", "ru"] as const;

export function migrateTts(v: unknown): unknown {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return v;
  const o = v as Record<string, unknown>;
  if ("default" in o || "languages" in o || !OLD_LANGUAGES.some((l) => l in o)) return v;
  const languages: Record<string, unknown> = {};
  for (const l of OLD_LANGUAGES) languages[l] = l in o ? o[l] : OLD_DEFAULT_TTS[l];
  return { languages };
}

const TtsLanguages = z
  .object(
    Object.fromEntries(VOICE_LANGUAGES.map((l) => [l, voiceId("tts", l).optional()])) as Record<
      VoiceLanguage,
      z.ZodOptional<z.ZodEffects<z.ZodString>>
    >,
  )
  .strict();

const TtsVoices = z.preprocess(
  migrateTts,
  z
    .object({
      default: z
        .string()
        .superRefine((v, ctx) => {
          const m = voiceModel(v);
          if (!m || m.stage !== "tts") ctx.addIssue({ code: z.ZodIssueCode.custom, message: `unknown tts model "${v}"` });
          else if (!OLD_LANGUAGES.every((l) => m.languages.includes(l))) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, message: `"${v}" does not speak every language; set it per language instead` });
          }
        })
        .default(defaultTts()),
      languages: TtsLanguages.default(defaultTtsLanguages()),
    })
    .strict()
    .default({}),
);

const Fraction = z.number().min(0).max(1);
const ColorDot = z.object({ h: z.number().min(0).max(MAX_HUE), s: Fraction });
const COLOR = defaultColor();

const windowFill = (kind: WindowKind) =>
  z
    .object({
      dots: z.array(ColorDot).min(1).max(MAX_COLOR_DOTS).default(COLOR.fills[kind].dots),
      intensity: Fraction.default(COLOR.fills[kind].intensity),
      grain: Fraction.default(COLOR.fills[kind].grain),
    })
    .default({});

const WindowFills = z.object(
  Object.fromEntries(WINDOW_KINDS.map((k) => [k, windowFill(k)])) as Record<WindowKind, ReturnType<typeof windowFill>>,
);

const Color = z.object({
  same: z.boolean().default(COLOR.same),
  fills: WindowFills.default({}),
  panel: z
    .object({
      kind: z.enum(PANEL_KINDS).nullable().default(COLOR.panel.kind),
      depth: Fraction.default(COLOR.panel.depth),
      dot: ColorDot.default(COLOR.panel.dot),
    })
    .default({}),
});

export const EngineSettingsSchema = z
  .object({
    version: z.literal(SETTINGS_VERSION).default(SETTINGS_VERSION),
    agent: z.enum(["default", "llm", "mock"]).default("default"),
    models: z
      .object({
        brain: ModelRefString.default(null),
        fast: ModelRefString.default(null),
        memory: ModelRefString.default(null),
      })
      .default({}),
    myModels: MyModels.optional(),
    endpoints: z
      .record(EndpointName, Endpoint)
      .refine((r) => Object.keys(r).length <= 16, "at most 16 endpoints")
      .default({ ollama: { baseUrl: "http://127.0.0.1:11434/v1", profile: "ollama" } }),
    voice: z
      .object({
        enabled: z.boolean().default(false),
        stt: voiceId("stt").default(DEFAULT_STT),
        tts: TtsVoices,
        replyLanguage: z.enum(REPLY_LANGUAGES).default("auto"),
        speed: z.enum(SPEECH_SPEEDS).default("normal"),
        ...VoiceFields,
      })
      .default({}),
    presence: z
      .object({
        mode: z.enum(PRESENCE_MODES).default("orb"),
        character: z.enum(CHARACTERS).default("ember"),
      })
      .default({}),
    appearance: z
      .object({
        theme: z.enum(THEMES).default("system"),
        pill: z
          .object({
            position: z.enum(PILL_POSITIONS).default("top-right"),
            custom: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).nullable().default(null),
            style: z.enum(PILL_STYLES).default("captions"),
          })
          .default({}),
        color: Color.default({}),
      })
      .default({}),
    hotkeys: z
      .object({
        palette: PaletteHotkey.default(DEFAULT_HOTKEYS.palette),
        voice: VoiceHotkey.default(DEFAULT_HOTKEYS.voice),
      })
      .default({}),
    usage: z.enum(USAGE_MODES).default("both"),
    claudeCode: z
      .object({
        folder: z
          .string()
          .max(1024)
          .refine((p) => p.startsWith("/") && !p.split("/").includes(".."), "an absolute path without ..")
          .nullable()
          .default(null),
      })
      .default({}),
    memory: z
      .object({
        facts: BackgroundWork,
        summaries: BackgroundWork,
        since: z.number().int().nonnegative().nullable().default(null),
      })
      .default({}),
    tasks: z
      .object({ mode: z.enum(["manual", "auto", "bypass"]).catch("manual").default("auto"), thinking: z.enum(THINKING_LEVELS).optional().catch(undefined) })
      .catch({ mode: "manual" })
      .default({}),
    seeScreen: z.boolean().catch(false).optional(),
    limits: LimitFields.optional(),
    planConsent: z.string().regex(/^[0-9a-f]{64}$/).optional().catch(undefined),
    proactivity: z
      .object({
        prepare: Permission.default("armed"),
        speakFirst: Permission.default("never"),
        quietHours: z.object({ start: HHMM, end: HHMM }).default({ start: "21:00", end: "08:00" }),
        privatePlace: z.boolean().default(false),
        mutedUntil: z.string().datetime({ offset: true }).nullable().default(null),
        silenced: z
          .array(
            z.object({
              key: z.string().min(1).max(200),
              label: z.string().max(120),
              why: z.enum(["never", "ignored"]),
            }),
          )
          .max(100)
          .default([]),
      })
      .default({}),
    serverKeys: z.record(EndpointName, Origin).optional(),
  })
  .superRefine((s, ctx) => {
    if (s.appearance.pill.position === "custom" && s.appearance.pill.custom === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["appearance", "pill", "custom"], message: "a custom pill position needs x and y" });
    }
    if (s.hotkeys.palette === s.hotkeys.voice) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["hotkeys", "voice"],
        message: "the voice hotkey must differ from the palette hotkey",
      });
    }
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

export function listAllowedModel(s: EngineSettings): EngineSettings {
  const ref = s.models.brain;
  const parsed = ref === null ? undefined : parseModelRef(ref);
  const list = s.myModels ?? [];
  if (ref === null || !parsed?.ok || parsed.value.endpoint === undefined || list.length >= MAX_MY_MODELS || list.some((m) => m.ref === ref)) return s;
  const server = s.endpoints[parsed.value.endpoint];
  const url = server === undefined ? undefined : parseBaseUrl(server.baseUrl);
  if (server?.tools !== true || !url?.ok || url.value.loopback) return s;
  const { model } = parsed.value;
  return { ...s, myModels: [...list, { ref, name: model.slice(model.lastIndexOf("/") + 1) || model, tools: true }] };
}

const DEFAULT_BRAIN = `${DEFAULT_ROLE_MODELS.brain.provider}:${DEFAULT_ROLE_MODELS.brain.model}`;

export function pausedInUse({ models, myModels }: EngineSettings, brainUnread = false): string[] {
  const inUse = [models.brain ?? (brainUnread ? null : DEFAULT_BRAIN), models.memory];
  return (myModels ?? []).flatMap((m) => (m.paused === true && inUse.includes(m.ref) ? [m.ref] : []));
}

export function resumeInUse(s: EngineSettings, brainUnread: boolean): EngineSettings {
  const paused = pausedInUse(s, brainUnread);
  if (paused.length === 0) return s;
  return { ...s, myModels: (s.myModels ?? []).map((m) => (paused.includes(m.ref) ? { ...m, paused: undefined } : m)) };
}

const NeverRemember = z.object({ proactivity: z.object({ remember: z.literal("never") }) });

export function neverRemembers(file: unknown): boolean {
  return NeverRemember.safeParse(file).success;
}

export type SettingsParse = { ok: true; value: EngineSettings } | { ok: false; issues: string[] };
export type SettingsFileParse = { ok: true; value: EngineSettings } | { ok: false; issues: string[]; sections: string[] };

export function parseSettingsFile(file: unknown): SettingsFileParse {
  const r = EngineSettingsSchema.safeParse(dropBadLimits(dropBadVoiceFields(file)));
  if (r.success) return { ok: true, value: r.data };
  return { ok: false, issues: issueTexts(r.error), sections: [...new Set(r.error.issues.map((i) => String(i.path[0])))] };
}

const issueTexts = (e: z.ZodError): string[] => e.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);

export function parseSettings(input: unknown): SettingsParse {
  const r = EngineSettingsSchema.safeParse(input);
  if (r.success) return { ok: true, value: r.data };
  return { ok: false, issues: issueTexts(r.error) };
}
