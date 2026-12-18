/** The companion: the shortcut, the edge, the palette, the bubble's words, the geometry. */
import { describe, expect, test } from "bun:test";
import { DEFAULT_APPEARANCE } from "../appearance/prefs.js";
import { EMPTY_CAPTIONS, reduceCaptions, type CaptionEvent } from "./captions.js";
import {
  COMPANION_BARE_HEIGHT,
  COMPANION_FULL_HEIGHT,
  COMPANION_WIDTH,
  bubbleText,
  companionOnScreen,
  companionRect,
  companionStep,
  tuckedRect,
} from "./companion.js";
import { PILL_MARGIN } from "./quick-voice.js";

describe("the shortcut summons the orb and it listens at once", () => {
  test("from nothing: show it and start voice", () => {
    expect(companionStep("off", { type: "hotkey", voiceActive: false })).toEqual({
      mode: "shown",
      effects: ["show", "start-voice"],
    });
  });

  test("voice already on in the palette: the conversation goes on with the orb", () => {
    expect(companionStep("parked", { type: "hotkey", voiceActive: true })).toEqual({ mode: "shown", effects: ["show"] });
  });

  test("pressed during a conversation: voice stops and the orb tucks behind the edge", () => {
    expect(companionStep("shown", { type: "hotkey", voiceActive: true })).toEqual({
      mode: "tucked",
      effects: ["stop-voice", "tuck"],
    });
  });
});

describe("tucked behind the edge the mic is off; three ways bring it back listening", () => {
  test("the conversation ended (asked to hide, or said goodbye): it tucks, nothing listens", () => {
    const s = companionStep("shown", { type: "voice-ended", error: false });
    expect(s).toEqual({ mode: "tucked", effects: ["tuck"] });
    expect(s.effects).not.toContain("start-voice");
  });

  test("the shortcut", () => {
    expect(companionStep("tucked", { type: "hotkey", voiceActive: false })).toEqual({
      mode: "shown",
      effects: ["show", "start-voice"],
    });
  });

  test("a click on it", () => {
    expect(companionStep("tucked", { type: "orb-click" })).toEqual({ mode: "shown", effects: ["show", "start-voice"] });
  });

  test("dragging it out: it stays where it was dropped", () => {
    expect(companionStep("tucked", { type: "dragged" })).toEqual({ mode: "shown", effects: ["untuck", "start-voice"] });
  });

  test("a click or a drag during a conversation changes nothing here", () => {
    expect(companionStep("shown", { type: "orb-click" })).toEqual({ mode: "shown", effects: [] });
    expect(companionStep("shown", { type: "dragged" })).toEqual({ mode: "shown", effects: [] });
  });

  test("an error stays on screen for a moment, then it tucks", () => {
    expect(companionStep("shown", { type: "voice-ended", error: true })).toEqual({ mode: "closing", effects: ["tuck-later"] });
    expect(companionStep("closing", { type: "closing-elapsed" })).toEqual({ mode: "tucked", effects: ["tuck"] });
    expect(companionStep("tucked", { type: "closing-elapsed" })).toEqual({ mode: "tucked", effects: [] });
  });

  test("a voice session ending elsewhere does not move a tucked or absent orb", () => {
    expect(companionStep("tucked", { type: "voice-ended", error: false })).toEqual({ mode: "tucked", effects: [] });
    expect(companionStep("off", { type: "voice-ended", error: true })).toEqual({ mode: "off", effects: [] });
  });
});

describe("the palette shares the window: the orb is parked while it is open", () => {
  test("summoned over the orb, shown or tucked: the window becomes the palette", () => {
    for (const mode of ["shown", "tucked", "closing"] as const) {
      expect(companionStep(mode, { type: "palette-summoned" })).toEqual({ mode: "parked", effects: ["expand-palette"] });
    }
  });

  test("the palette leaves: the orb is back, resting at the edge", () => {
    expect(companionStep("parked", { type: "palette-hidden" })).toEqual({ mode: "tucked", effects: ["tuck"] });
  });

  test("an orb that was never summoned does not appear with the palette", () => {
    expect(companionStep("off", { type: "palette-summoned" })).toEqual({ mode: "off", effects: [] });
    expect(companionStep("off", { type: "palette-hidden" })).toEqual({ mode: "off", effects: [] });
  });

  test("parked is the palette's turn on screen, the rest are the orb's", () => {
    expect((["off", "shown", "tucked", "closing", "parked"] as const).map(companionOnScreen)).toEqual([
      false, true, true, true, false,
    ]);
  });
});

describe("the bubble shows the words of whoever is talking, and nothing else", () => {
  const after = (...evs: CaptionEvent[]) => evs.reduce(reduceCaptions, EMPTY_CAPTIONS);

  test("listening with nothing said: no bubble", () => {
    expect(bubbleText("listening", undefined, EMPTY_CAPTIONS)).toBe("");
  });

  test("while the user talks: their words as they grow", () => {
    expect(bubbleText("hearing", undefined, after({ type: "partial", text: "what's on my" }))).toBe("what's on my");
  });

  test("while it thinks: the user's phrase, then what the Engine is doing", () => {
    const asked = after({ type: "user", text: "What's on my plate?" });
    expect(bubbleText("thinking", undefined, asked)).toBe("What's on my plate?");
    expect(bubbleText("thinking", undefined, reduceCaptions(asked, { type: "activity", text: "Using Calendar…" }))).toBe("Using Calendar…");
  });

  test("while it speaks: the Engine's sentence; until the first one arrives the bubble does not blink", () => {
    const asked = after({ type: "user", text: "What's on my plate?" });
    expect(bubbleText("speaking", undefined, asked)).toBe("What's on my plate?");
    expect(bubbleText("speaking", undefined, reduceCaptions(asked, { type: "engine", text: "Two things." }))).toBe("Two things.");
  });

  test("a finished phrase stays while the mic still hears the user out", () => {
    expect(bubbleText("hearing", undefined, after({ type: "user", text: "What's on my plate?" }))).toBe("What's on my plate?");
  });

  test("the phrase is over: the bubble is gone until someone talks again", () => {
    const c = after({ type: "user", text: "What's on my plate?" }, { type: "engine", text: "Two things." });
    expect(bubbleText("listening", undefined, c)).toBe("");
    expect(bubbleText("idle", undefined, c)).toBe("");
  });

  test("loading, muted and errors are a short state line", () => {
    expect(bubbleText("muted", undefined, EMPTY_CAPTIONS)).toBe("Muted");
    expect(bubbleText("loading", undefined, EMPTY_CAPTIONS)).toBe("Starting…");
    expect(bubbleText("error", "no microphone", EMPTY_CAPTIONS)).toBe("no microphone");
  });
});

describe("geometry", () => {
  // A 1440×900 logical screen at 2×, menu bar 25 px (outside the work area).
  const m = { scaleFactor: 2, workArea: { position: { x: 0, y: 50 }, size: { width: 2880, height: 1750 } } };

  test("it stands where the voice surface is placed; the bubble adds height below, the orb does not move", () => {
    const bare = companionRect(m, DEFAULT_APPEARANCE.pill, false);
    const full = companionRect(m, DEFAULT_APPEARANCE.pill, true);
    expect(bare).toEqual({ x: 1440 - COMPANION_WIDTH - PILL_MARGIN, y: 25 + PILL_MARGIN, width: COMPANION_WIDTH, height: COMPANION_BARE_HEIGHT });
    expect(full).toEqual({ ...bare, height: COMPANION_FULL_HEIGHT });
  });

  test("tucked: the orb's centre is on the nearest side edge, at the same height", () => {
    expect(tuckedRect(m, 1100, 300)).toEqual({ x: 1440 - COMPANION_WIDTH / 2, y: 300, width: COMPANION_WIDTH, height: COMPANION_BARE_HEIGHT, side: "right" });
    expect(tuckedRect(m, 200, 300)).toMatchObject({ x: -COMPANION_WIDTH / 2, side: "left" });
  });

  test("tucked on a monitor to the left of the primary, and kept inside top and bottom", () => {
    const left = { scaleFactor: 1, workArea: { position: { x: -1920, y: 0 }, size: { width: 1920, height: 1080 } } };
    expect(tuckedRect(left, -400, -50)).toMatchObject({ x: -COMPANION_WIDTH / 2, y: 0, side: "right" });
    expect(tuckedRect(left, -1900, 5000)).toMatchObject({ x: -1920 - COMPANION_WIDTH / 2, y: 1080 - COMPANION_BARE_HEIGHT, side: "left" });
  });
});
