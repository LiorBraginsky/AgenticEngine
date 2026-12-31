import { acceleratorKeys, formatAccelerator } from "../hotkeys/accelerator.js";
import { hotkeyName } from "../hotkeys/names.js";
import { HOTKEY_IDS, hotkeyNote, type HotkeyProblems } from "../hotkeys/notes.js";
import { attachRecorder, whenNotRecording } from "../hotkeys/recorder.js";
import type { PresenceMode } from "../presence/presets.js";
import { DEFAULT_HOTKEYS, type HotkeyId } from "../settings/types.js";
import { palettePicture, shortcutTile, type ShortcutTile } from "../ui/index.js";
import { voicePanel } from "./look-step.js";
import type { ConfirmedPicks, ShortcutWatch } from "./shortcut-check.js";
import { withRecorded } from "./usage.js";
import { el } from "./voice-rows.js";

export type WatchShortcuts = (onAnswer: (problems: HotkeyProblems) => void) => ShortcutWatch;
type Hotkeys = Readonly<Record<HotkeyId, string>>;
type SomeHotkeys = Partial<Record<HotkeyId, string>>;

export interface ShortcutsStepDeps {
  stored: Partial<Hotkeys> | undefined;
  watch: WatchShortcuts | undefined;
  look(): PresenceMode;
  confirmed(): ConfirmedPicks;
  onChange(): void;
}

export interface ShortcutsStep {
  render(body: HTMLElement, orb: HTMLElement): void;
  check(): void;
  setStored(stored: Partial<Hotkeys>): void;
  recorded(): SomeHotkeys | undefined;
  voiceKeys(): string | undefined;
  destroy(): void;
}

const ORDER: readonly HotkeyId[] = ["voice", "palette"];
const BLURBS: Readonly<Record<HotkeyId, string>> = { voice: "Speak, and I answer out loud.", palette: "Type, and I answer there." };

function voiceStrip(): HTMLElement {
  const strip = el("div", "ob-strip");
  const { node, words } = voicePanel();
  words.textContent = "What do I have today?";
  strip.append(node);
  return strip;
}

export function createShortcutsStep(deps: ShortcutsStepDeps): ShortcutsStep {
  let stored: Hotkeys = { ...DEFAULT_HOTKEYS, ...deps.stored };
  let edits: SomeHotkeys = {};
  let refused: SomeHotkeys = {};
  let answer: HotkeyProblems = {};
  let watch: ShortcutWatch | undefined;
  let tiles: readonly (readonly [HotkeyId, ShortcutTile])[] = [];

  const hotkeys = (): Hotkeys => withRecorded(stored, edits);
  const known = (id: HotkeyId): string | undefined => {
    const problem = answer[id];
    return problem?.accelerator === hotkeys()[id] ? hotkeyNote(problem) : undefined;
  };

  function paint(): void {
    const keys = hotkeys();
    for (const [id, tile] of tiles) {
      if (!tile.key.classList.contains("recording")) {
        tile.show(acceleratorKeys(keys[id]), `${hotkeyName(id, deps.look())} shortcut, now ${formatAccelerator(keys[id])}. Click to change.`);
      }
      tile.say(refused[id] ?? known(id) ?? "");
    }
  }

  function change(): void {
    paint();
    deps.onChange();
  }

  function refuse(id: HotkeyId, reason: string): void {
    refused = { ...refused, [id]: reason };
    change();
  }

  function check(): void {
    watch ??= deps.watch?.((problems) => {
      answer = problems;
      change();
    });
    watch?.ask(deps.confirmed());
  }

  function record(id: HotkeyId, acc: string): void {
    const other: HotkeyId = id === "voice" ? "palette" : "voice";
    if (acc === hotkeys()[other]) return refuse(id, `${formatAccelerator(acc)} is already ${hotkeyName(other, deps.look())}.`);
    refused = {};
    edits = { ...edits, [id]: acc };
    change();
    check();
  }

  function tileOf(id: HotkeyId, picture: HTMLElement): ShortcutTile {
    const tile = shortcutTile({ picture, name: hotkeyName(id, deps.look()), blurb: BLURBS[id], attrs: { "data-hotkey": id } });
    attachRecorder(tile.key, {
      allowBare: id === "voice",
      recordingText: "Press keys… (Esc)",
      onRecorded: (acc) => record(id, acc),
      onInvalid: (reason) => refuse(id, reason),
      onCancel: () => {
        refused = {};
        whenNotRecording(change);
      },
    });
    return tile;
  }

  return {
    render(body, orb) {
      refused = {};
      const pictures: Readonly<Record<HotkeyId, HTMLElement>> = { voice: deps.look() === "voice-only" ? voiceStrip() : orb, palette: palettePicture() };
      tiles = ORDER.map((id) => [id, tileOf(id, pictures[id])] as const);
      paint();
      const pair = el("div", "ob-shortcuts");
      pair.append(...tiles.map(([, tile]) => tile.el));
      body.append(
        el("h1", "ob-title", "Two ways to call me"),
        el("p", "ob-text", "Press these anywhere on your Mac."),
        pair,
        el("p", "ob-hint", "Click a shortcut to change it."),
      );
    },
    check,
    setStored(next) {
      stored = { ...DEFAULT_HOTKEYS, ...next };
      change();
    },
    recorded: () => (HOTKEY_IDS.some((id) => edits[id] !== undefined) ? { ...edits } : undefined),
    voiceKeys: () => (known("voice") === undefined ? formatAccelerator(hotkeys().voice) : undefined),
    destroy() {
      watch?.stop();
      tiles = [];
    },
  };
}
