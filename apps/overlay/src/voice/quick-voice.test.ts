import { describe, expect, test } from "bun:test";
import {
  PILL_HEIGHT,
  PILL_MARGIN,
  PILL_WIDTH,
  centeredPosition,
  pillLabel,
  pillPosition,
  quickVoiceStep,
  widgetTopBelowPill,
} from "./quick-voice.js";

describe("quick voice hotkey: one press starts a conversation, the next ends it", () => {
  test("from nothing: show the pill and start voice", () => {
    expect(quickVoiceStep("off", { type: "hotkey", voiceActive: false })).toEqual({
      mode: "pill",
      effects: ["show-pill", "start-voice"],
    });
  });

  test("voice already on in the palette: collapse into the pill, keep the conversation", () => {
    expect(quickVoiceStep("off", { type: "hotkey", voiceActive: true })).toEqual({
      mode: "pill",
      effects: ["show-pill"],
    });
  });

  test("second press ends the conversation and hides the pill", () => {
    expect(quickVoiceStep("pill", { type: "hotkey", voiceActive: true })).toEqual({
      mode: "off",
      effects: ["stop-voice", "hide-pill"],
    });
  });

  test("palette hotkey while in the pill expands to the palette, voice keeps going", () => {
    expect(quickVoiceStep("pill", { type: "palette-summoned" })).toEqual({ mode: "off", effects: ["expand-palette"] });
    expect(quickVoiceStep("off", { type: "palette-summoned" })).toEqual({ mode: "off", effects: [] });
  });

  test("voice ended on its own (Escape, mic gone) hides the pill", () => {
    expect(quickVoiceStep("pill", { type: "voice-ended", error: false })).toEqual({ mode: "off", effects: ["hide-pill"] });
  });

  test("voice failed: the pill shows the error for a moment, then hides", () => {
    expect(quickVoiceStep("pill", { type: "voice-ended", error: true })).toEqual({
      mode: "closing",
      effects: ["hide-pill-later"],
    });
    expect(quickVoiceStep("closing", { type: "closing-elapsed" })).toEqual({ mode: "off", effects: ["hide-pill"] });
  });

  test("a hotkey press during the error moment starts again instead of hiding", () => {
    expect(quickVoiceStep("closing", { type: "hotkey", voiceActive: false })).toEqual({
      mode: "pill",
      effects: ["show-pill", "start-voice"],
    });
    // The stale timer must then do nothing.
    expect(quickVoiceStep("pill", { type: "closing-elapsed" })).toEqual({ mode: "pill", effects: [] });
  });

  test("the palette summoned during the error moment is never hidden by the timer", () => {
    expect(quickVoiceStep("closing", { type: "palette-summoned" })).toEqual({ mode: "off", effects: ["expand-palette"] });
    expect(quickVoiceStep("off", { type: "closing-elapsed" })).toEqual({ mode: "off", effects: [] });
  });

  test("our own stop (mode already off) causes nothing more", () => {
    expect(quickVoiceStep("off", { type: "voice-ended", error: false })).toEqual({ mode: "off", effects: [] });
    expect(quickVoiceStep("off", { type: "voice-ended", error: true })).toEqual({ mode: "off", effects: [] });
  });
});

describe("pill geometry", () => {
  const retina = {
    scaleFactor: 2,
    workArea: { position: { x: 0, y: 50 }, size: { width: 3024, height: 1864 } },
  };

  test("top-right corner of the work area (below the menu bar), in logical px", () => {
    expect(pillPosition(retina)).toEqual({ x: 1512 - PILL_WIDTH - PILL_MARGIN, y: 25 + PILL_MARGIN });
  });

  test("a secondary monitor to the left keeps its own origin", () => {
    const left = { scaleFactor: 1, workArea: { position: { x: -1920, y: 0 }, size: { width: 1920, height: 1080 } } };
    expect(pillPosition(left)).toEqual({ x: -PILL_WIDTH - PILL_MARGIN, y: PILL_MARGIN });
  });

  test("palette is centred in the work area when it expands from the pill", () => {
    expect(centeredPosition(retina, 750, 474)).toEqual({ x: (1512 - 750) / 2, y: 25 + (932 - 474) / 2 });
  });

  test("the widget card sits under the pill while the pill is up", () => {
    expect(widgetTopBelowPill(retina)).toBe(25 + PILL_MARGIN + PILL_HEIGHT + 8);
  });
});

describe("pill label", () => {
  test("plain words for each state", () => {
    expect(pillLabel("loading")).toBe("Starting…");
    expect(pillLabel("listening")).toBe("Listening…");
    expect(pillLabel("speaking")).toBe("Speaking…");
    expect(pillLabel("muted")).toBe("Muted");
  });

  test("an error shows its reason, and the voice-off case says where to fix it", () => {
    expect(pillLabel("error", "Microphone unavailable: denied")).toBe("Microphone unavailable: denied");
    expect(pillLabel("error", "voice_disabled")).toBe("Voice is off: turn it on in Settings");
    expect(pillLabel("error")).toBe("Voice error");
  });

  test("loading names the model the daemon is loading (a first run downloads it)", () => {
    expect(pillLabel("loading", "holos-uk")).toBe("Loading holos-uk…");
    expect(pillLabel("loading", "connecting")).toBe("Starting…");
  });
});
