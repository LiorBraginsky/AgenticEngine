import type { ColorPref } from "@agentic/contracts";

export const CHOSEN_COLOR: ColorPref = {
  same: false,
  fills: {
    windows: { dots: [{ h: 0, s: 1 }, { h: 360, s: 0.4 }, { h: 200, s: 0 }], intensity: 1, grain: 0 },
    palette: { dots: [{ h: 30, s: 0.5 }], intensity: 0.4, grain: 0.9 },
    pill: { dots: [{ h: 90, s: 0.6 }], intensity: 0.5, grain: 0.1 },
    cards: { dots: [{ h: 300, s: 0.7 }], intensity: 0, grain: 1 },
  },
  panel: { kind: "glass", depth: 0.3, dot: { h: 120, s: 0.8 } },
};
