import { WINDOW_KINDS, defaultColor, type ColorPref, type PanelKind, type PanelPref, type WindowFill, type WindowKind } from "@agentic/contracts";
import { PRESETS, panelKind, swatch } from "../appearance/color.js";
import { colorMixer, shareSlider } from "../appearance/color-mixer.js";
import { presetOf, presetRow } from "../appearance/color-presets.js";
import { button, segments, toggle } from "../ui/index.js";
import { field, h, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";

const KIND_LABELS: Record<WindowKind, string> = { windows: "Windows", palette: "Palette", pill: "Voice pill", cards: "Cards" };
const PANEL_LABELS: Record<PanelKind, string> = { off: "Off", glass: "Glass", solid: "Solid" };

export interface ColorPickerOptions {
  value: ColorPref;
  onPreview(color: ColorPref): void;
  onCommit(color: ColorPref): void;
}

export interface ColorPicker {
  show(color: ColorPref): void;
  busy(): boolean;
}

type Change = (color: ColorPref) => ColorPref;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function everywhere(on: boolean): Change {
  return (color) => {
    const { windows, ...others } = color.fills;
    const untouched = Object.values(others).every((fill) => same(fill, defaultColor().fills.windows));
    return { ...color, same: on, fills: !on && untouched ? { windows, palette: windows, pill: windows, cards: windows } : color.fills };
  };
}

const panelWith = (patch: Partial<PanelPref>): Change => (color) => ({ ...color, panel: { ...color.panel, ...patch } });

export function mountColorPicker(root: HTMLElement, { value, onPreview, onCommit }: ColorPickerOptions): ColorPicker {
  let saved = value;
  let change: Change | null = null;
  let picked: WindowKind = "windows";

  const kindOf = (color: ColorPref): WindowKind => (color.same ? "windows" : picked);
  const fillWith = (patch: Partial<WindowFill>): Change => (color) => {
    const kind = kindOf(color);
    return { ...color, fills: { ...color.fills, [kind]: { ...color.fills[kind], ...patch } } };
  };

  function preview(next: Change | null): void {
    change = next && !same(next(saved), saved) ? next : null;
    draw();
  }

  function commit(next: Change): void {
    const before = saved;
    saved = next(saved);
    preview(null);
    if (!same(saved, before)) onCommit(saved);
  }

  function settle(): void {
    if (change) commit(change);
  }

  const one = toggle({ checked: value.same, label: nameOf("same-colour"), onChange: (on) => commit(everywhere(on)) });
  one.id = "same-colour";
  const chips = WINDOW_KINDS.map(() => h("i", { className: "wc-chip" }));
  const kinds = segments("Which windows", WINDOW_KINDS.map((kind, n) => ({ value: kind, label: KIND_LABELS[kind], lead: chips[n]! })), (kind) => {
    picked = kind;
    draw();
  });
  kinds.el.classList.add("wc-kinds");
  const all = h("span", { className: "hint", text: "Windows, palette, voice pill and cards." });
  const edited = h("span", { className: "wc-quiet" });
  const name = h("span", { className: "wc-quiet" });
  const presets = presetRow({ label: "Colour", onPick: (dots) => commit(fillWith({ dots })) });
  const mixer = colorMixer({ onPreview: (patch) => preview(fillWith(patch)), onSettle: settle, onCancel: () => preview(null) });
  mixer.el.hidden = true;
  const mix = button("Mix your own", {
    kind: "plain",
    tight: true,
    className: "plain",
    onClick: () => {
      mixer.el.hidden = !mixer.el.hidden;
      mix.setAttribute("aria-expanded", String(!mixer.el.hidden));
    },
    attrs: { "aria-expanded": "false" },
  });
  const panels = segments("Inner panel", (["off", "glass", "solid"] as const).map((kind) => ({ value: kind, label: PANEL_LABELS[kind] })), (kind) => commit(panelWith({ kind })));
  const depth = shareSlider("Depth", { onPreview: (share) => preview(panelWith({ depth: share })), onSettle: settle });
  depth.el.classList.add("wc-line");
  const panelColors = presetRow({
    label: "Panel colour",
    presets: PRESETS.filter(({ dots }) => dots.length === 1),
    nameOf: (preset) => `${preset.name} panel`,
    onPick: (dots) => commit(panelWith({ dot: dots[0]! })),
  });
  panelColors.el.classList.add("wc-small");
  const panelRow = field(nameOf("inner-panel"), panels.el, "Settings, Memory and the typing window.");
  panels.el.before(h("div", { className: "wc-extra" }, [depth.el, panelColors.el]));

  root.replaceChildren(
    h("div", { className: "wc-picker" }, [
      setting("window-colour", h("div", { className: "wc-block" }, [
        h("div", { className: "wc-line" }, [h("div", { className: "wc-title" }, [h("span", { text: nameOf("window-colour") }), edited, name]), mix]),
        presets.el,
        mixer.el,
      ])),
      setting("inner-panel", panelRow),
      setting("same-colour", h("div", { className: "field" }, [
        h("div", { className: "field-text" }, [h("label", { className: "field-label", text: nameOf("same-colour"), attrs: { for: one.id } }), h("div", { className: "wc-which" }, [all, kinds.el])]),
        one,
      ])),
    ]),
  );

  function draw(): void {
    const color = change ? change(saved) : saved;
    const kind = kindOf(color);
    const fill = color.fills[kind];
    const panel = panelKind(color, kind === "palette" ? "palette" : "windows");
    one.checked = color.same;
    kinds.el.hidden = color.same;
    all.hidden = !color.same;
    edited.hidden = color.same;
    edited.textContent = `${KIND_LABELS[kind]}:`;
    kinds.show(kind);
    WINDOW_KINDS.forEach((k, n) => chips[n]!.style.setProperty("--wc-fill", swatch(color.fills[k].dots)));
    name.textContent = presetOf(fill.dots)?.name ?? "Your own";
    presets.show(fill.dots);
    mixer.show(fill);
    panels.show(panel);
    depth.el.hidden = panel !== "glass";
    depth.show(color.panel.depth);
    panelColors.el.hidden = panel !== "solid";
    panelColors.show([color.panel.dot]);
    onPreview(color);
  }
  draw();

  return {
    show(color) {
      saved = color;
      draw();
    },
    busy: () => change !== null,
  };
}
