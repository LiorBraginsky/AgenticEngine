/** Sections: Voice, Presence, Proactivity. */
import { field, h, section, select, textInput } from "./dom.js";
import type { Character, EngineSettings, Permission, PresenceMode, ReplyLanguage, SettingsView, VoiceLanguage, VoiceModel } from "./types.js";
import { VOICE_LANGUAGES } from "./types.js";
import type { Callbacks } from "./ui-types.js";

const LANGUAGE_LABELS: Record<ReplyLanguage, string> = {
  auto: "Same as I speak (auto)",
  uk: "Українська",
  en: "English",
  ru: "Русский",
};

export const REPLY_LANGUAGE_NOTE = "You can always speak in any language; this only sets the language of replies.";

function modelLabel(m: VoiceModel): string {
  const size = m.sizeMb > 0 ? ` · ${m.sizeMb} MB` : "";
  return `${m.label}${m.isDefault ? " (default)" : ""}${size}`;
}

export const VOICE_ENABLED_NOTE = "Applies at once.";

export const DOWNLOADS_NOTE = "A model you pick here downloads right away. See or remove them in Voice models below.";

export const AUTO_VOICE_NOTE =
  "Engine hears which language you speak and answers in that language's voice, even when you switch mid-conversation. Nothing to set up; change a voice only if you dislike it.";

const LANGUAGE_NAMES: Record<VoiceLanguage, string> = { uk: "Українська", en: "English", ru: "Русский" };

function modelDetails(m: VoiceModel | undefined): HTMLElement | null {
  if (!m) return null;
  const bits = [m.sizeMb > 0 ? `${m.sizeMb} MB` : "no download", `licence ${m.license}`];
  return h("div", { className: "model-details" }, [
    m.isDefault ? h("span", { className: "badge", text: "Default" }) : null,
    h("span", { className: "hint", text: bits.join(" · ") }),
    m.note ? h("p", { className: "hint", text: m.note }) : null,
  ]);
}

/**
 * Voice: on/off, reply language, what listens, and one fixed row per language with the voice
 * that speaks it (Lior 2026-12-10: automatic per language, no manual per-language setup). A
 * language with no choice of its own shows the voice that fills in for it (tts.default).
 */
export function voiceSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const models = view.catalog.voiceModels;
  const stt = models.filter((m) => m.stage === "stt");
  const sttSelect = select("stt", stt.map((m) => ({ value: m.id, label: modelLabel(m) })), draft.voice.stt, (v) =>
    cb.edit((d) => { d.voice.stt = v; }),
  );
  const reply = select(
    "replyLanguage",
    view.catalog.replyLanguages.map((l) => ({ value: l, label: LANGUAGE_LABELS[l] })),
    draft.voice.replyLanguage,
    (v) => cb.edit((d) => { d.voice.replyLanguage = v as ReplyLanguage; }),
  );
  const enabled = select(
    "voice-enabled",
    [{ value: "off", label: "Off" }, { value: "on", label: "On" }],
    draft.voice.enabled ? "on" : "off",
    (v) => cb.edit((d) => { d.voice.enabled = v === "on"; }),
  );
  const voiceRows = VOICE_LANGUAGES.map((lang) => {
    const options = models.filter((m) => m.stage === "tts" && m.languages.includes(lang));
    const current = draft.voice.tts.languages[lang] ?? draft.voice.tts.default;
    return field(
      LANGUAGE_NAMES[lang],
      select(`tts-${lang}`, options.map((m) => ({ value: m.id, label: modelLabel(m) })), current, (v) =>
        cb.edit((d) => { d.voice.tts.languages[lang] = v; }),
      ),
    );
  });
  return section("voice", "Voice", [
    field("Voice conversation", enabled, VOICE_ENABLED_NOTE),
    field("Reply language", reply),
    h("p", { className: "hint", attrs: { "data-note": "reply-language" }, text: REPLY_LANGUAGE_NOTE }),
    field("Listens with", sttSelect),
    modelDetails(models.find((m) => m.id === draft.voice.stt)),
    h("h3", { className: "subhead", text: "Speaks with" }),
    h("p", { className: "hint", attrs: { "data-note": "auto-voice" }, text: AUTO_VOICE_NOTE }),
    ...voiceRows,
    h("p", { className: "hint", attrs: { "data-note": "downloads" }, text: DOWNLOADS_NOTE }),
  ]);
}

const PRESENCE_LABELS: Record<PresenceMode, string> = {
  character: "Character",
  orb: "Orb",
  "voice-only": "Voice only (nothing on screen)",
};
const CHARACTER_LABELS: Record<Character, string> = { ember: "Ember", bit: "Bit" };

export function presenceSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const mode = select("presence-mode", view.catalog.presenceModes.map((m) => ({ value: m, label: PRESENCE_LABELS[m] })), draft.presence.mode, (v) =>
    cb.edit((d) => { d.presence.mode = v as PresenceMode; }),
  );
  const character = select(
    "presence-character",
    view.catalog.characters.map((c) => ({ value: c, label: CHARACTER_LABELS[c] })),
    draft.presence.character,
    (v) => cb.edit((d) => { d.presence.character = v as Character; }),
    draft.presence.mode !== "character",
  );
  return section("presence", "Presence", [field("How Engine appears", mode), field("Character", character, draft.presence.mode === "character" ? undefined : "Used when Engine appears as a character.")]);
}

const PERMISSION_LABELS: Record<Permission, string> = { never: "Never", once: "Ask each time", armed: "On my triggers" };
const PERMISSIONS: { key: "remember" | "prepare" | "speakFirst"; label: string; hint: string }[] = [
  { key: "remember", label: "Remember things from our chats", hint: "You can see and delete them in Memory." },
  { key: "prepare", label: "Prepare things in the background", hint: "Only when you set a trigger." },
  { key: "speakFirst", label: "Speak first", hint: "Never during calls, Focus or screen sharing." },
];

export function proactivitySection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const rows = PERMISSIONS.map((p) =>
    field(
      p.label,
      select(p.key, view.catalog.permissionLevels.map((l) => ({ value: l, label: PERMISSION_LABELS[l] })), draft.proactivity[p.key], (v) =>
        cb.edit((d) => { d.proactivity[p.key] = v as Permission; }),
      ),
      p.hint,
    ),
  );
  const start = textInput("quiet-start", draft.proactivity.quietHours.start, (v) =>
    cb.edit((d) => { d.proactivity.quietHours.start = v; }, false), "time");
  const end = textInput("quiet-end", draft.proactivity.quietHours.end, (v) =>
    cb.edit((d) => { d.proactivity.quietHours.end = v; }, false), "time");
  return section("proactivity", "What Engine does on its own", [
    ...rows,
    field("Quiet hours", h("span", { className: "row quiet" }, [start, h("span", { className: "hint", text: "to" }), end]), "Engine never speaks first in these hours. No setting overrides that."),
  ]);
}
