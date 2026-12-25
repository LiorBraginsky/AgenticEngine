import { field, h, section, select, textInput } from "./dom.js";
import { button, segments } from "../ui/ds.js";
import type { EngineSettings, Permission, PresenceMode, ReplyLanguage, SettingsView, SpeechSpeed, VoiceModel } from "./types.js";
import { SPEECH_SPEEDS, VOICE_LANGUAGES } from "./types.js";
import type { Callbacks } from "./ui-types.js";
import { byEnglishName, DEFAULT_LANGUAGE, LANGUAGE_PACKS } from "../onboarding/language.js";
import { offered, rankFor, unheard } from "../onboarding/model-rank.js";
import { background } from "../lifecycle/background.js";

const languageLabel = (l: ReplyLanguage): string => {
  if (l === "auto") return "Same as I speak (auto)";
  const { english, name } = LANGUAGE_PACKS[l];
  return english === name ? english : `${english} · ${name}`;
};

export const REPLY_LANGUAGE_NOTE = "You can always speak in any language; this only sets the language of replies.";

const SPEED_LABELS: Record<SpeechSpeed, string> = { slow: "Slow", normal: "Normal", fast: "Fast" };

function speedRow(draft: EngineSettings, cb: Callbacks): HTMLElement {
  const speeds = segments("Speaking speed", SPEECH_SPEEDS.map((s) => ({ value: s, label: SPEED_LABELS[s] })), (s) => cb.edit((d) => { d.voice.speed = s; }), "voice-speed");
  speeds.show(draft.voice.speed ?? "normal");
  return h("div", { className: "field" }, [h("span", { className: "field-label", text: "Speaking speed" }), speeds.el]);
}

function modelLabel(m: VoiceModel, recommended: boolean): string {
  const size = m.sizeMb > 0 ? ` · ${m.sizeMb} MB` : "";
  return `${m.label}${recommended ? " (recommended)" : ""}${size}`;
}

export const VOICE_ENABLED_NOTE = "Applies at once.";

export const DOWNLOADS_NOTE = "A model you pick here downloads right away. See or remove them in Voice models below.";

export const AUTO_VOICE_NOTE =
  "Engine hears which language you speak, even when you switch mid-conversation. It answers aloud in English and in the languages you add here, each in its own voice.";

function modelDetails(m: VoiceModel | undefined, recommended: boolean): HTMLElement | null {
  if (!m) return null;
  const bits = [m.sizeMb > 0 ? `${m.sizeMb} MB` : "no download", `licence ${m.license}`];
  return h("div", { className: "model-details" }, [
    recommended ? h("span", { className: "badge", text: "Recommended" }) : null,
    h("span", { className: "hint", text: bits.join(" · ") }),
    m.note ? h("p", { className: "hint", text: m.note }) : null,
  ]);
}

export function voiceSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const models = view.catalog.voiceModels;
  const shown = VOICE_LANGUAGES.filter((l) => l === DEFAULT_LANGUAGE || draft.voice.tts.languages[l] !== undefined)
    .sort((x, y) => Number(y === DEFAULT_LANGUAGE) - Number(x === DEFAULT_LANGUAGE));
  const sttRanked = rankFor(models, "stt", shown);
  const sttBest = sttRanked[0]?.id;
  const stt = offered(sttRanked, shown, draft.voice.stt);
  const sttSelect = select("stt", stt.map((m) => ({ value: m.id, label: modelLabel(m, m.id === sttBest) })), draft.voice.stt, (v) =>
    cb.edit((d) => { d.voice.stt = v; }),
  );
  const listener = models.find((m) => m.id === draft.voice.stt);
  const deaf = listener === undefined ? [] : unheard(listener, shown);
  const reply = select(
    "replyLanguage",
    ["auto" as const, ...byEnglishName(view.catalog.replyLanguages.filter((l) => l !== "auto"))].map((l) => ({ value: l, label: languageLabel(l) })),
    draft.voice.replyLanguage,
    (v) => cb.edit((d) => { d.voice.replyLanguage = v as ReplyLanguage; }),
  );
  const enabled = select(
    "voice-enabled",
    [{ value: "off", label: "Off" }, { value: "on", label: "On" }],
    draft.voice.enabled ? "on" : "off",
    (v) => cb.edit((d) => { d.voice.enabled = v === "on"; }),
  );
  const voiceRows = shown.flatMap((lang) => {
    const slot = cb.voiceFallback?.(lang);
    const withSlot = (row: HTMLElement): HTMLElement[] => (slot === undefined ? [row] : [row, slot]);
    const options = rankFor(models, lang, shown);
    const current = draft.voice.tts.languages[lang] ?? draft.voice.tts.default;
    const pick = select(`tts-${lang}`, options.map((m, i) => ({ value: m.id, label: modelLabel(m, i === 0) })), current, (v) =>
      cb.edit((d) => { d.voice.tts.languages[lang] = v; }),
    );
    if (lang === DEFAULT_LANGUAGE) return withSlot(field(languageLabel(lang), pick));
    const remove = button("Remove", { onClick: () => cb.edit((d) => { delete d.voice.tts.languages[lang]; }) });
    remove.dataset["removeVoice"] = lang;
    remove.setAttribute("aria-label", `Remove ${languageLabel(lang)}`);
    return withSlot(field(languageLabel(lang), h("span", { className: "row" }, [pick, remove])));
  });
  const addable = byEnglishName(VOICE_LANGUAGES.filter((l) => !shown.includes(l)));
  const add = addable.length === 0 ? null : select(
    "tts-add",
    [{ value: "", label: "Add language…" }, ...addable.map((l) => ({ value: l as string, label: languageLabel(l) }))],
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
    speedRow(draft, cb),
    field("Listens with", sttSelect),
    modelDetails(listener, draft.voice.stt === sttBest),
    deaf.length === 0 ? null : h("p", { className: "hint", attrs: { "data-note": "unheard" }, text: `This model does not hear ${deaf.map((l) => LANGUAGE_PACKS[l].english).join(", ")}.` }),
    h("h3", { className: "subhead", text: "Speaks with" }),
    h("p", { className: "hint", attrs: { "data-note": "auto-voice" }, text: AUTO_VOICE_NOTE }),
    ...voiceRows,
    add,
    h("p", { className: "hint", attrs: { "data-note": "downloads" }, text: DOWNLOADS_NOTE }),
  ]);
}

const PRESENCE_LABELS: Partial<Record<PresenceMode, string>> = {
  orb: "Orb",
  "voice-only": "Voice only (nothing on screen)",
};

export function presenceSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const options = view.catalog.presenceModes.flatMap((m) => {
    const label = PRESENCE_LABELS[m];
    return label === undefined ? [] : [{ value: m, label }];
  });
  const stored = draft.presence.mode;
  if (!options.some((o) => o.value === stored)) {
    options.push({ value: stored, label: stored === "character" ? "Character (removed, shows as Orb)" : stored });
  }
  const mode = select("presence-mode", options, draft.presence.mode, (v) => cb.edit((d) => { d.presence.mode = v as PresenceMode; }));
  return section("presence", "Presence", [field("How Engine appears", mode)]);
}

const PERMISSION_LABELS: Record<Permission, string> = { never: "Never", once: "Ask each time", armed: "On my triggers" };
const PERMISSIONS: { key: "prepare" | "speakFirst"; label: string; hint: string }[] = [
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

function speakFirstStatus(cb: Callbacks): HTMLElement | null {
  const api = cb.proactive;
  if (!api) return null;
  const box = h("div", { className: "speak-first-status", attrs: { "data-proactive-status": "" } }, [h("span", { className: "hint", text: "Checking…" })]);
  const act = (run: () => Promise<boolean>) => () =>
    background(run().then((ok) => {
      if (!ok) {
        box.querySelector("[data-proactive-error]")?.remove();
        box.append(h("p", { className: "hint", attrs: { "data-proactive-error": "" }, text: "Not saved: Engine is not reachable." }));
        return;
      }
      background(fill(), "settings/sections-voice");
      api.reload();
    }), "settings/sections-voice");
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
  background(fill(), "settings/sections-voice");
  return box;
}
