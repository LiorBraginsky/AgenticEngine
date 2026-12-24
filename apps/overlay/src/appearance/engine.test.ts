import { test, expect } from "bun:test";
import { sampleView } from "../settings/fixtures.test-util.js";
import type { EngineSettings, SettingsView } from "../settings/types.js";
import { CHOSEN_COLOR } from "./color.test-util.js";
import { readEngineAppearance, writeEnginePill } from "./engine.js";
import { DEFAULT_APPEARANCE, getAppearance, parseAppearance, setAppearance } from "./prefs.js";

function engine(start: SettingsView = sampleView()) {
  let view = start;
  const puts: EngineSettings[] = [];
  const fetchFn = (_u: string, init?: RequestInit): Promise<Response> => {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as EngineSettings;
      puts.push(body);
      view = { ...view, settings: body };
    }
    return Promise.resolve(new Response(JSON.stringify(view), { status: 200 }));
  };
  return { api: { fetchFn, baseUrl: "http://127.0.0.1:7777", token: "T", timeoutMs: 1000 }, puts, view: () => view };
}

test("an older Engine without appearance reads as the defaults", async () => {
  const e = engine();
  expect(await readEngineAppearance(e.api)).toEqual(DEFAULT_APPEARANCE);
});

test("a dragged pill is stored with the colour and every other setting unchanged", async () => {
  const start = sampleView();
  start.settings.appearance = { theme: "dark", pill: { position: "top-right", custom: null, style: "compact" }, color: CHOSEN_COLOR };
  const e = engine(start);
  const stored = await writeEnginePill(e.api, { position: "custom", custom: { x: 0.2, y: 0.7 }, style: "compact" });
  expect(stored).toEqual({ theme: "dark", pill: { position: "custom", custom: { x: 0.2, y: 0.7 }, style: "compact" }, color: CHOSEN_COLOR });
  expect(e.puts[0]?.appearance?.color).toEqual(CHOSEN_COLOR);
  expect(e.puts).toHaveLength(1);
  expect({ ...e.puts[0]!, appearance: null }).toEqual({ ...start.settings, appearance: null });
});

test("parseAppearance takes the default for anything unknown, field by field", () => {
  expect(parseAppearance(null)).toEqual(DEFAULT_APPEARANCE);
  expect(parseAppearance({ theme: "purple", pill: { position: "custom", custom: { x: 2, y: 0 }, style: "compact" } })).toEqual({
    theme: "system",
    pill: { position: "top-right", custom: null, style: "compact" },
    color: DEFAULT_APPEARANCE.color,
  });
});

test("parseAppearance keeps every good part of a colour and takes Graphite for the rest", () => {
  const graphite = { dots: [{ h: 255, s: 0 }], intensity: 0.8, grain: 0.2 };
  const dot = { h: 40, s: 0.5 };
  const { color } = parseAppearance({
    color: {
      same: "no",
      fills: {
        windows: { dots: [dot, { h: 361, s: 0.5 }], intensity: 0.3, grain: 2 },
        palette: { dots: [dot, dot, dot, dot], intensity: NaN, grain: 0.6 },
        pill: { dots: [], intensity: -1 },
        cards: { dots: [dot, dot, dot] },
      },
      panel: { kind: "frosted", depth: 0.9, dot: { h: 10, s: NaN } },
    },
  });
  expect(color).toEqual({
    same: true,
    fills: {
      windows: { ...graphite, intensity: 0.3 },
      palette: { ...graphite, grain: 0.6 },
      pill: graphite,
      cards: { ...graphite, dots: [dot, dot, dot] },
    },
    panel: { kind: null, depth: 0.9, dot: { h: 255, s: 0 } },
  });
});

test("the local copy round-trips and survives garbage", () => {
  const m = new Map<string, string>();
  const st = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  setAppearance(st, { theme: "light", pill: { position: "bottom-left", custom: null, style: "captions" }, color: CHOSEN_COLOR });
  expect(getAppearance(st).pill.position).toBe("bottom-left");
  expect(getAppearance(st).color).toEqual(CHOSEN_COLOR);
  m.set("engine.appearance", "{not json");
  expect(getAppearance(st)).toEqual(DEFAULT_APPEARANCE);
});
