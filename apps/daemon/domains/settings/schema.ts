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
import { parseBaseUrl, parseModelRef, ENDPOINT_PROFILES } from "../models/index.js";
import { COMPAT_ENDPOINT_NAME } from "../secrets/index.js";
import {
  CHARACTERS,
  PILL_POSITIONS,
  PILL_STYLES,
  PRESENCE_MODES,
  THEMES,
  REPLY_LANGUAGES,
  VOICE_LANGUAGES,
  defaultStt,
  defaultTts,
  defaultTtsLanguages,
  voiceModel,
  type VoiceLanguage,
} from "./catalog.js";

export const SETTINGS_VERSION = 1;

/** ADR-0022 §1: never / this once / on armed triggers. */
export const PERMISSION_LEVELS = ["never", "once", "armed"] as const;
const Permission = z.enum(PERMISSION_LEVELS);

/**
 * A global hotkey as the Tauri shell parses it (global-hotkey crate): modifiers in a fixed order,
 * then one key. At least one of CommandOrControl / Control / Alt, so a hotkey never takes plain
 * typing, except the keys in HOTKEY_BARE_KEYS (no text is typed with them), which may stand alone.
 * The shell reads these from settings.json (lib.rs hotkeys), so keep this grammar strict.
 */
export const HOTKEY_KEYS = [
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".split(""),
  ...Array.from({ length: 20 }, (_, i) => `F${i + 1}`),
  "Space", "Enter", "Tab", "Backspace", "Delete", "Home", "End", "PageUp", "PageDown",
  "Up", "Down", "Left", "Right",
  "Comma", "Period", "Slash", "Semicolon", "Quote", "BracketLeft", "BracketRight", "Backslash", "Minus", "Equal", "Backquote",
] as const;
/** Keys allowed with no modifier at all: function keys and PageUp/PageDown type no text. */
export const HOTKEY_BARE_KEYS: readonly string[] = [...Array.from({ length: 20 }, (_, i) => `F${i + 1}`), "PageUp", "PageDown"];
const HOTKEY_RE = new RegExp(`^(CommandOrControl\\+)?(Control\\+)?(Alt\\+)?(Shift\\+)?(${HOTKEY_KEYS.join("|")})$`);
export const DEFAULT_HOTKEYS = { palette: "CommandOrControl+Shift+Space", voice: "PageUp" } as const;
/** A hotkey; `bare` also allows HOTKEY_BARE_KEYS with no modifier (voice only, see below). */
const hotkey = (bare: boolean) =>
  z
    .string()
    .max(64)
    .refine((v) => {
      const m = HOTKEY_RE.exec(v);
      if (m === null) return false;
      if (m[1] !== undefined || m[2] !== undefined || m[3] !== undefined) return true;
      // Shift alone or no modifier: only a key that types no text, and only where allowed.
      return bare && HOTKEY_BARE_KEYS.includes(m[5] ?? "");
    }, bare
      ? "expected a hotkey like CommandOrControl+Shift+Space (with ⌘, ⌃ or ⌥), or PageUp / F1–F20 alone"
      : "expected a hotkey like CommandOrControl+Shift+Space (with ⌘, ⌃ or ⌥)");
/** The shell's fixed mute hotkey (lib.rs MUTE_SHORTCUT, hotkeys.rs RESERVED). */
export const RESERVED_HOTKEY = "Control+Alt+M";
const MUTE_MSG = "⌃⌥M is the mute-microphone hotkey";
// The palette hotkey is bound in every mode (hotkeys.rs), so it always needs a modifier: a bare
// key there would be taken from every app with no way to free it. The voice hotkey is bound only
// while voice is on, so it may be a bare PageUp / F-key.
const PaletteHotkey = hotkey(false).refine((v) => v !== RESERVED_HOTKEY, MUTE_MSG);
const VoiceHotkey = hotkey(true).refine((v) => v !== RESERVED_HOTKEY, MUTE_MSG);

/**
 * The user's main way (onboarding ONB-04): "keyboard" (command window) or "voice". The overlay
 * writes only those two; "both" is the old third choice and the default, read as keyboard. The
 * shell no longer reads it: the palette hotkey is always bound, the voice hotkey while voice is on.
 */
export const USAGE_MODES = ["keyboard", "voice", "both"] as const;
export type UsageMode = (typeof USAGE_MODES)[number];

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
  /** The user said models on this server call tools: they get Engine's tools, whatever the model. */
  tools: z.boolean().optional(),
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

/** What the store wrote for `voice.tts` before 2026-12-10 when nobody changed it. Hardcoded on
 * purpose: the catalog's defaults moved, these must not. */
const OLD_DEFAULT_TTS: Record<VoiceLanguage, string> = { uk: "holos-uk", en: "kokoro-en", ru: "qwen3-tts-ru" };

/**
 * Old shape `{ uk, en, ru }` → new `{ languages }` (the default is filled in by the schema).
 * Every value is kept as that language's voice, and a missing language gets its old default:
 * a file in the old shape was written when every language had a voice of its own, and its user
 * keeps hearing those voices.
 * Anything else (new shape, mixed shape, not an object) passes through for the schema to judge.
 */
export function migrateTts(v: unknown): unknown {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return v;
  const o = v as Record<string, unknown>;
  if ("default" in o || "languages" in o || !VOICE_LANGUAGES.some((l) => l in o)) return v;
  // Other keys were stripped by the old schema, so they are dropped here too (no new failure).
  const languages: Record<string, unknown> = {};
  for (const l of VOICE_LANGUAGES) languages[l] = l in o ? o[l] : OLD_DEFAULT_TTS[l];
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

/** One voice for every language, plus per-language overrides (spec settings-voice-one-default). */
const TtsVoices = z.preprocess(
  migrateTts,
  z
    .object({
      default: z
        .string()
        .superRefine((v, ctx) => {
          const m = voiceModel(v);
          if (!m || m.stage !== "tts") ctx.addIssue({ code: z.ZodIssueCode.custom, message: `unknown tts model "${v}"` });
          else if (!VOICE_LANGUAGES.every((l) => m.languages.includes(l))) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, message: `"${v}" does not speak every language; set it per language instead` });
          }
        })
        .default(defaultTts()),
      // A new install: a voice for English only (see defaultTtsLanguages).
      languages: TtsLanguages.default(defaultTtsLanguages()),
    })
    // Strict: a half-old object such as { default, uk } is refused, not silently stripped.
    .strict()
    .default({}),
);

export const EngineSettingsSchema = z
  .object({
    version: z.literal(SETTINGS_VERSION).default(SETTINGS_VERSION),
    /**
     * Which agent answers: the real model on the brain role, or the offline mock.
     * `default` is the real model (as `llm`); an LLM_PROVIDER in the environment still wins.
     * The mock answers only when chosen by name.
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
         * Voice conversation on or off (off until the owner's live Mac test signs it off). Read at daemon
         * start as AGENTIC_VOICE=1; an AGENTIC_VOICE in the environment still wins.
         */
        enabled: z.boolean().default(false),
        stt: voiceId("stt").default(defaultStt()),
        /** One voice for every language; overrides per language (amends ADR-0020 decision 3). */
        tts: TtsVoices,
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
    /**
     * Look of the app (redesign v1 Appearance), read by the overlay only. The voice pill's place
     * and style are separate from the palette's (owner, 2026-12-10).
     */
    appearance: z
      .object({
        theme: z.enum(THEMES).default("system"),
        pill: z
          .object({
            position: z.enum(PILL_POSITIONS).default("top-right"),
            /** Where the user dragged the pill: its top-left as fractions (0..1) of the work area. */
            custom: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).nullable().default(null),
            style: z.enum(PILL_STYLES).default("captions"),
          })
          .default({}),
      })
      .default({}),
    /** Global hotkeys, read by the app shell (lib.rs), not by the engine. */
    hotkeys: z
      .object({
        palette: PaletteHotkey.default(DEFAULT_HOTKEYS.palette),
        voice: VoiceHotkey.default(DEFAULT_HOTKEYS.voice),
      })
      .default({}),
    usage: z.enum(USAGE_MODES).default("both"),
    /**
     * Legacy (spec claude-code-headless-voice): one folder for Claude Code. Since spec
     * engine-master-agent projects come from the project registry and Settings has no field for
     * it; a value still set is one more project, and the default one while set.
     */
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
    /** ADR-0022 §1 defaults: remember on, prepare on armed triggers, speak first off. */
    proactivity: z
      .object({
        remember: Permission.default("armed"),
        prepare: Permission.default("armed"),
        speakFirst: Permission.default("never"),
        quietHours: z.object({ start: HHMM, end: HHMM }).default({ start: "21:00", end: "08:00" }),
        /** ADR-0022 §3: without headphones Engine speaks first only where the user marked the place private. */
        privatePlace: z.boolean().default(false),
        /** "Mute today" on a speak-first card: no speaking first until this time (ISO, next local midnight). */
        mutedUntil: z.string().datetime({ offset: true }).nullable().default(null),
        /** Triggers that never speak first again ("Never for this", or two ignored cues in a row). */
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
