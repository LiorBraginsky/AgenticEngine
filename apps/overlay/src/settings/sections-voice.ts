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

export const VOICE_ENABLED_NOTE = "Applies at once. Needs the voice models below.";

export const DOWNLOADS_NOTE = "Download models in Voice models below.";

function modelDetails(m: VoiceModel | undefined): HTMLElement | null {
  if (!m) return null;
  const bits = [m.sizeMb > 0 ? `${m.sizeMb} MB` : "no download", `licence ${m.license}`];
  return h("div", { className: "model-details" }, [
    m.isDefault ? h("span", { className: "badge", text: "Default" }) : null,
    h("span", { className: "hint", text: bits.join(" · ") }),
    m.note ? h("p", { className: "hint", text: m.note }) : null,
  ]);
}

export function voiceSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const models = view.catalog.voiceModels;
  const stt = models.filter((m) => m.stage === "stt");
  const sttSelect = select("stt", stt.map((m) => ({ value: m.id, label: modelLabel(m) })), draft.voice.stt, (v) =>
    cb.edit((d) => { d.voice.stt = v; }),
  );
  // One voice for every language (Lior, 2026-12-10: the language can change mid-conversation).
  const everyLanguage = models.filter((m) => m.stage === "tts" && VOICE_LANGUAGES.every((l) => m.languages.includes(l)));
  const voice = select("tts-default", everyLanguage.map((m) => ({ value: m.id, label: modelLabel(m) })), draft.voice.tts.default, (v) =>
    cb.edit((d) => { d.voice.tts.default = v; }),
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
  return section("voice", "Voice", [
    field("Voice conversation", enabled, VOICE_ENABLED_NOTE),
    field("Reply language", reply),
    h("p", { className: "hint", attrs: { "data-note": "reply-language" }, text: REPLY_LANGUAGE_NOTE }),
    h("p", { className: "hint", attrs: { "data-note": "downloads" }, text: DOWNLOADS_NOTE }),
    field("Speech recognition", sttSelect),
    modelDetails(models.find((m) => m.id === draft.voice.stt)),
    field("Voice", voice, VOICE_NOTE),
    modelDetails(models.find((m) => m.id === draft.voice.tts.default)),
  ]);
}

export const VOICE_NOTE = "Speaks every language, even when you switch in the middle of a conversation.";
export const ADD_LANGUAGE = "+ Add language";

/** "Voice per language": optional overrides of the one voice, each with a Remove, and "+ Add language". */
export function voiceLanguagesSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const models = view.catalog.voiceModels;
  const overrides = draft.voice.tts.languages;
  const rows = VOICE_LANGUAGES.filter((l) => overrides[l] !== undefined).map((lang: VoiceLanguage) => {
    const options = models.filter((m) => m.stage === "tts" && m.languages.includes(lang));
    const s = select(`tts-${lang}`, options.map((m) => ({ value: m.id, label: modelLabel(m) })), overrides[lang] ?? "", (v) =>
      cb.edit((d) => { d.voice.tts.languages[lang] = v; }),
    );
    const remove = h("button", { className: "plain", text: "Remove", attrs: { type: "button", "data-remove-voice": lang } });
    remove.addEventListener("click", () => cb.edit((d) => { delete d.voice.tts.languages[lang]; }));
    return field(LANGUAGE_LABELS[lang], h("div", { className: "row-controls" }, [s, remove]));
  });
  const missing = VOICE_LANGUAGES.filter((l) => overrides[l] === undefined);
  let add: HTMLElement | null = null;
  if (missing.length > 0) {
    add = select(
      "tts-add",
      [{ value: "", label: ADD_LANGUAGE }, ...missing.map((l) => ({ value: l, label: LANGUAGE_LABELS[l] }))],
      "",
      (v) => {
        if (v === "") return;
        const lang = v as VoiceLanguage;
        // Start from a voice made for that language, if there is one; the user can change it.
        const made = models.find((m) => m.stage === "tts" && m.languages.length === 1 && m.languages[0] === lang);
        cb.edit((d) => { d.voice.tts.languages[lang] = made?.id ?? d.voice.tts.default; });
      },
    );
  }
  return section("voice-languages", "Voice per language", [
    ...rows,
    add ? field(rows.length === 0 ? "Another voice for one language" : "", add, rows.length === 0 ? "Optional. Without it, the voice above speaks every language." : undefined) : null,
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
