import { describe, expect, test } from "bun:test";
import { DEFAULT_APPEARANCE } from "../appearance/prefs.js";
import { EMPTY_CAPTIONS, reduceCaptions, type CaptionEvent } from "./captions.js";
import {
  COMPANION_BARE_HEIGHT,
  COMPANION_FULL_HEIGHT,
  COMPANION_WIDTH,
  bubbleText,
  companionMenu,
  companionOnScreen,
  companionRect,
  companionStep,
  glidePoint,
  orbStateFor,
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

  test("a drag during a conversation only moves it", () => {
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

describe("gestures on the orb during a conversation, and the menu's two ways to hide", () => {
  test("one click: the mic closes (or opens again); the conversation and the orb stay", () => {
    expect(companionStep("shown", { type: "orb-click" })).toEqual({ mode: "shown", effects: ["toggle-mic"] });
  });

  test("a double click: the Engine stops talking; nothing else changes", () => {
    expect(companionStep("shown", { type: "orb-double-click" })).toEqual({ mode: "shown", effects: ["hush"] });
  });

  test("a double click on a tucked orb brings it back, like a click", () => {
    expect(companionStep("tucked", { type: "orb-double-click" })).toEqual({ mode: "shown", effects: ["show", "start-voice"] });
  });

  test("clicks do nothing while an error is shown, or with no orb on screen", () => {
    for (const mode of ["closing", "off", "parked"] as const) {
      expect(companionStep(mode, { type: "orb-click" })).toEqual({ mode, effects: [] });
      expect(companionStep(mode, { type: "orb-double-click" })).toEqual({ mode, effects: [] });
    }
  });

  test("hide to the edge: the conversation ends and it tucks", () => {
    expect(companionStep("shown", { type: "tuck" })).toEqual({ mode: "tucked", effects: ["stop-voice", "tuck"] });
    expect(companionStep("closing", { type: "tuck" })).toEqual({ mode: "tucked", effects: ["tuck"] });
    expect(companionStep("tucked", { type: "tuck" })).toEqual({ mode: "tucked", effects: [] });
  });

  test("hide completely: voice stops and the orb leaves the screen, from wherever it is", () => {
    for (const mode of ["shown", "tucked", "closing"] as const) {
      expect(companionStep(mode, { type: "hide" })).toEqual({ mode: "off", effects: ["stop-voice", "hide"] });
    }
    expect(companionStep("parked", { type: "hide" })).toEqual({ mode: "parked", effects: [] });
  });

  test("after hiding completely the shortcut summons it again", () => {
    expect(companionStep("off", { type: "hotkey", voiceActive: false }).mode).toBe("shown");
  });
});

describe("the context menu", () => {
  const base = { mode: "shown", voiceActive: true, muted: false, speaking: false, bubbleWords: true } as const;
  const item = (entries: ReturnType<typeof companionMenu>, id: string) => {
    const e = entries.find((x) => x.kind === "item" && x.id === id);
    if (e?.kind !== "item") throw new Error(`no ${id}`);
    return e;
  };

  test("lists, in order: stop talking, the mic, the two ways to hide, palette, bubble text, settings", () => {
    expect(companionMenu(base).map((e) => (e.kind === "item" ? e.id : "-"))).toEqual([
      "hush", "mic", "-", "tuck", "hide", "-", "palette", "bubble", "settings",
    ]);
  });

  test("stop talking is offered only while the Engine speaks", () => {
    expect(item(companionMenu(base), "hush").enabled).toBe(false);
    expect(item(companionMenu({ ...base, speaking: true }), "hush").enabled).toBe(true);
  });

  test("the mic item names what it will do", () => {
    expect(item(companionMenu(base), "mic").label).toBe("Mute microphone");
    expect(item(companionMenu({ ...base, muted: true }), "mic").label).toBe("Unmute microphone");
  });

  test("tucked: nothing to stop, mute or tuck; it can still be hidden completely", () => {
    const m = companionMenu({ ...base, mode: "tucked", voiceActive: false });
    expect(["hush", "mic", "tuck"].map((id) => item(m, id).enabled)).toEqual([false, false, false]);
    expect(item(m, "hide").enabled).toBe(true);
  });

  test("the bubble item carries its check mark", () => {
    expect(item(companionMenu(base), "bubble").checked).toBe(true);
    expect(item(companionMenu({ ...base, bubbleWords: false }), "bubble").checked).toBe(false);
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

  test("the user starts to talk: the Engine's last sentence does not come back while their words are not there yet", () => {
    const c = after({ type: "user", text: "Open Notes" }, { type: "engine", text: "Shall I open it?" });
    expect(bubbleText("hearing", undefined, c)).toBe("");
    expect(bubbleText("thinking", undefined, c)).toBe("");
    expect(bubbleText("hearing", undefined, reduceCaptions(c, { type: "partial", text: "yes" }))).toBe("yes");
  });

  test("the phrase is over: the bubble is gone until someone talks again", () => {
    const c = after({ type: "user", text: "What's on my plate?" }, { type: "engine", text: "Two things." });
    expect(bubbleText("listening", undefined, c)).toBe("");
    expect(bubbleText("idle", undefined, c)).toBe("");
  });

  test("with the bubble's text turned off: no words, the state lines stay", () => {
    const c = after({ type: "user", text: "What's on my plate?" }, { type: "engine", text: "Two things." });
    expect(bubbleText("speaking", undefined, c, false)).toBe("");
    expect(bubbleText("muted", undefined, c, false)).toBe("Muted");
  });

  test("loading, muted and errors are a short state line", () => {
    expect(bubbleText("muted", undefined, EMPTY_CAPTIONS)).toBe("Muted");
    expect(bubbleText("loading", undefined, EMPTY_CAPTIONS)).toBe("Starting…");
    expect(bubbleText("error", "no microphone", EMPTY_CAPTIONS)).toBe("no microphone");
  });
});

describe("geometry", () => {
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

  test("tucked on a monitor to the left of the primary: its own edges", () => {
    const left = { scaleFactor: 1, workArea: { position: { x: -1920, y: 0 }, size: { width: 1920, height: 1080 } } };
    expect(tuckedRect(left, -400, 400)).toMatchObject({ x: -COMPANION_WIDTH / 2, y: 400, side: "right" });
    expect(tuckedRect(left, -1900, 400)).toMatchObject({ x: -1920 - COMPANION_WIDTH / 2, y: 400, side: "left" });
  });

  test("it never tucks at the top or the bottom: near those edges it still goes to the nearest side, at the same height", () => {
    expect(tuckedRect(m, 600, 30)).toEqual({ x: 1440 - COMPANION_WIDTH / 2, y: 30, width: COMPANION_WIDTH, height: COMPANION_BARE_HEIGHT, side: "right" });
    expect(tuckedRect(m, 500, 660)).toMatchObject({ x: -COMPANION_WIDTH / 2, y: 660, side: "left" });
    const r = companionRect(m, DEFAULT_APPEARANCE.pill, false);
    expect(tuckedRect(m, r.x, r.y).side).toBe("right");
  });

  test("in the middle of the screen the nearest side edge wins", () => {
    expect(tuckedRect(m, 300, 340).side).toBe("left");
    expect(tuckedRect(m, 900, 340).side).toBe("right");
  });

  test("gliding: starts where it is, ends at the edge, never overshoots, moves gently at both ends", () => {
    const a = { x: 100, y: 50 };
    const b = { x: 500, y: 50 };
    expect(glidePoint(a, b, 0)).toEqual(a);
    expect(glidePoint(a, b, 1)).toEqual(b);
    expect(glidePoint(a, b, 7)).toEqual(b);
    expect(glidePoint(a, b, 0.5)).toEqual({ x: 300, y: 50 });
    const xs = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1].map((t) => glidePoint(a, b, t).x);
    expect([...xs].sort((p, q) => p - q)).toEqual(xs);
    expect(xs[1]! - xs[0]!).toBeLessThan(xs[5]! - xs[4]!);
    expect(xs[10]! - xs[9]!).toBeLessThan(xs[6]! - xs[5]!);
  });
});

describe("the orb shows what the voice is doing, as the orb's states were drawn", () => {
  test("the mic open, with or without the user talking: listening", () => {
    expect(orbStateFor("listening", true)).toBe("listening");
    expect(orbStateFor("hearing", true)).toBe("listening");
  });

  test("thinking and speaking are their own states; listening again right after a reply", () => {
    expect(["thinking", "speaking", "listening"].map((s) => orbStateFor(s as "thinking", true))).toEqual(["thinking", "speaking", "listening"]);
  });

  test("while Engine does something it works", () => {
    expect(orbStateFor("working", true)).toBe("working");
  });

  test("starting up thinks, an error asks for attention, a closed mic rests", () => {
    expect(orbStateFor("loading", true)).toBe("thinking");
    expect(orbStateFor("error", true)).toBe("attention");
    expect(orbStateFor("muted", true)).toBe("idle");
  });

  test("no conversation: voice says nothing, the orb shows the Engine's background work", () => {
    expect(orbStateFor("idle", false)).toBeNull();
    expect(orbStateFor("error", false)).toBeNull();
    expect(orbStateFor("idle", true)).toBeNull();
  });
});
