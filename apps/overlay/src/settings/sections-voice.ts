/** Sections: Voice, Presence, Proactivity. */
import { field, h, section, select, textInput } from "./dom.js";
import { button } from "../ui/ds.js";
import type { EngineSettings, Permission, PresenceMode, ReplyLanguage, SettingsView, VoiceModel } from "./types.js";
import { VOICE_LANGUAGES } from "./types.js";
import type { Callbacks } from "./ui-types.js";
import { LANGUAGE_PACKS } from "../onboarding/language.js";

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
  "Engine hears which language you speak, even when you switch mid-conversation. It answers aloud in English and in the languages you add here, each in its own voice.";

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
 * Voice: on/off, reply language, what listens, and one row per language Engine answers in aloud
 * with the voice that speaks it. English is always there; every other language is a row only
 * once the user adds it (here or in onboarding), and can be removed again.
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
  const shown = VOICE_LANGUAGES.filter((l) => l === "en" || draft.voice.tts.languages[l] !== undefined)
    .sort((x, y) => Number(y === "en") - Number(x === "en"));
  const voiceRows = shown.map((lang) => {
    const options = models.filter((m) => m.stage === "tts" && m.languages.includes(lang));
    const current = draft.voice.tts.languages[lang] ?? draft.voice.tts.default;
    const pick = select(`tts-${lang}`, options.map((m) => ({ value: m.id, label: modelLabel(m) })), current, (v) =>
      cb.edit((d) => { d.voice.tts.languages[lang] = v; }),
    );
    if (lang === "en") return field(LANGUAGE_LABELS[lang], pick);
    const remove = button("Remove", { onClick: () => cb.edit((d) => { delete d.voice.tts.languages[lang]; }) });
    remove.dataset["removeVoice"] = lang;
    remove.setAttribute("aria-label", `Remove ${LANGUAGE_LABELS[lang]}`);
    return field(LANGUAGE_LABELS[lang], h("span", { className: "row" }, [pick, remove]));
  });
  // Nothing is added for the user: the list is alphabetical and starts on a placeholder.
  const addable = VOICE_LANGUAGES.filter((l) => !shown.includes(l))
    .sort((x, y) => LANGUAGE_LABELS[x].localeCompare(LANGUAGE_LABELS[y]));
  const add = addable.length === 0 ? null : select(
    "tts-add",
    [{ value: "", label: "Add language…" }, ...addable.map((l) => ({ value: l as string, label: LANGUAGE_LABELS[l] }))],
    "",
    (v) => {
      const lang = addable.find((l) => l === v);
      if (lang !== undefined) cb.edit((d) => { d.voice.tts.languages[lang] = LANGUAGE_PACKS[lang].tts; });
    },
  );
  return section("voice", "Voice", [
    field("Voice conversation", enabled, VOICE_ENABLED_NOTE),
    field("Reply language", reply),
    h("p", { className: "hint", attrs: { "data-note": "reply-language" }, text: REPLY_LANGUAGE_NOTE }),
    field("Listens with", sttSelect),
    modelDetails(models.find((m) => m.id === draft.voice.stt)),
    h("h3", { className: "subhead", text: "Speaks with" }),
    h("p", { className: "hint", attrs: { "data-note": "auto-voice" }, text: AUTO_VOICE_NOTE }),
    ...voiceRows,
    add,
    h("p", { className: "hint", attrs: { "data-note": "downloads" }, text: DOWNLOADS_NOTE }),
  ]);
}

// Characters were removed (2026-12-11): the Engine may still list or store "character"; it
// shows as the orb and is not offered.
const PRESENCE_LABELS: Partial<Record<PresenceMode, string>> = {
  orb: "Orb",
  "voice-only": "Voice only (nothing on screen)",
};

export function presenceSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const options = view.catalog.presenceModes.flatMap((m) => {
    const label = PRESENCE_LABELS[m];
    return label === undefined ? [] : [{ value: m, label }];
  });
  // A stored look not offered here (the removed "character", or a newer Engine's) shows as such,
  // so picking Orb is a real change that saves.
  const stored = draft.presence.mode;
  if (!options.some((o) => o.value === stored)) {
    options.push({ value: stored, label: stored === "character" ? "Character (removed, shows as Orb)" : stored });
  }
  const mode = select("presence-mode", options, draft.presence.mode, (v) => cb.edit((d) => { d.presence.mode = v as PresenceMode; }));
  return section("presence", "Presence", [field("How Engine appears", mode)]);
}

const PERMISSION_LABELS: Record<Permission, string> = { never: "Never", once: "Ask each time", armed: "On my triggers" };
const PERMISSIONS: { key: "remember" | "prepare" | "speakFirst"; label: string; hint: string }[] = [
  { key: "remember", label: "Remember things from our chats", hint: "You can see and delete them in Memory." },
  { key: "prepare", label: "Prepare things in the background", hint: "Only when you set a trigger." },
  { key: "speakFirst", label: "Speak first", hint: "Only for your rituals and reminders. Otherwise Engine shows a silent card." },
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
  const place = select(
    "private-place",
    [{ value: "no", label: "No" }, { value: "yes", label: "Yes, I can be heard here" }],
    draft.proactivity.privatePlace ? "yes" : "no",
    (v) => cb.edit((d) => { d.proactivity.privatePlace = v === "yes"; }),
  );
  return section("proactivity", "What Engine does on its own", [
    ...rows,
    field("Quiet hours", h("span", { className: "row quiet" }, [start, h("span", { className: "hint", text: "to" }), end]), "Engine never speaks first in these hours. No setting overrides that."),
    field("This place is private", place, "Without headphones, Engine speaks first only where you marked the place private."),
    speakFirstStatus(cb),
  ]);
}

const CHECK_MARK: Record<"clear" | "blocked" | "unknown", string> = { clear: "✓", blocked: "✕", unknown: "?" };
const CHECK_NOTE: Record<"clear" | "blocked" | "unknown", string> = { clear: "OK now", blocked: "Not now", unknown: "Can't check on this Mac yet" };

/**
 * Speak-first readiness (spec proactivity-speak-first D3/D5): every check right now, "mute today"
 * with Unmute, and the silenced triggers with Restore. Filled in after an async GET; Unmute and
 * Restore go to the daemon (not through Save), so a stale form can't undo them.
 */
function speakFirstStatus(cb: Callbacks): HTMLElement | null {
  const api = cb.proactive;
  if (!api) return null;
  const box = h("div", { className: "speak-first-status", attrs: { "data-proactive-status": "" } }, [h("span", { className: "hint", text: "Checking…" })]);
  /** Unmute / Restore: the box re-reads the daemon at once (the form may not reload while an edit is pending). */
  const act = (run: () => Promise<boolean>) => () =>
    void run().then((ok) => {
      if (!ok) {
        // One note, however many presses failed.
        box.querySelector("[data-proactive-error]")?.remove();
        box.append(h("p", { className: "hint", attrs: { "data-proactive-error": "" }, text: "Not saved: Engine is not reachable." }));
        return;
      }
      void fill();
      api.reload();
    });
  const fill = async (): Promise<void> => {
    const s = await api.status();
    if (s === null) {
      box.replaceChildren(h("span", { className: "hint", text: "Can't reach Engine to check." }));
      return;
    }
    const kids: (Node | null)[] = [h("div", { className: "field-label", text: "Can Engine speak first right now?" })];
    if (s.mutedUntil !== null) {
      const unmute = button("Unmute", { onClick: act(() => api.unmute()) });
      unmute.dataset["action"] = "unmute";
      kids.push(h("div", { className: "row" }, [h("span", { className: "hint", text: "Muted for today." }), unmute]));
    }
    kids.push(
      h("ul", { className: "checks" }, s.checks.map((c) =>
        h("li", { attrs: { "data-check": c.id, "data-state": c.state } }, [
          h("span", { className: `check-mark check-${c.state}`, text: CHECK_MARK[c.state] }),
          h("span", { text: ` ${c.label}` }),
          h("span", { className: "hint", text: ` · ${CHECK_NOTE[c.state]}` }),
        ]))),
    );
    if (s.silenced.length > 0) {
      kids.push(h("div", { className: "field-label", text: "Never speaks first for" }));
      for (const t of s.silenced) {
        const restore = button("Restore", { onClick: act(() => api.restore(t.key)) });
        restore.dataset["action"] = "restore";
        kids.push(h("div", { className: "row", attrs: { "data-silenced": t.key } }, [
          h("span", { text: t.label || t.key }),
          h("span", { className: "hint", text: t.why === "ignored" ? " (ignored twice)" : "" }),
          restore,
        ]));
      }
    }
    box.replaceChildren(...kids.filter((k): k is Node => k !== null));
  };
  void fill();
  return box;
}
