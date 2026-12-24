import { WINDOW_KINDS, defaultColor, type ColorPref, type PanelKind, type PanelPref, type WindowFill, type WindowKind } from "@agentic/contracts";
import { PRESETS, isPlain, panelKind, swatch } from "../appearance/color.js";
import { colorField } from "../appearance/color-field.js";
import { presetOf, presetRow } from "../appearance/color-presets.js";
import { segments, toggle } from "../ui/ds.js";
import { field, h } from "./dom.js";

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

  function slider(label: string, to: (share: number) => Change): { el: HTMLElement; show(share: number, on?: boolean): void } {
    const input = h("input", { attrs: { type: "range", min: "0", max: "100" } });
    const share = (): Change => to(Number(input.value) / 100);
    let keyHeld = false;
    const release = (): void => {
      keyHeld = false;
      if (change) commit(change);
    };
    input.addEventListener("input", () => preview(share()));
    input.addEventListener("change", () => { if (!keyHeld) commit(share()); });
    input.addEventListener("keydown", () => { keyHeld = true; });
    input.addEventListener("keyup", release);
    input.addEventListener("blur", release);
    return {
      el: h("label", { className: "wc-slider" }, [h("span", { text: label }), input]),
      show(at, on = true) {
        const percent = String(Math.round(at * 100));
        if (input.value !== percent) input.value = percent;
        input.setAttribute("aria-valuetext", `${percent}%`);
        input.disabled = !on;
      },
    };
  }

  const one = toggle({ checked: value.same, onChange: (on) => commit(everywhere(on)) });
  const chips = WINDOW_KINDS.map(() => h("i", { className: "wc-chip" }));
  const kinds = segments("Which windows", WINDOW_KINDS.map((kind, n) => ({ value: kind, label: KIND_LABELS[kind], lead: chips[n]! })), (kind) => {
    picked = kind;
    draw();
  });
  kinds.el.classList.add("wc-kinds");
  const name = h("span", { className: "wc-quiet" });
  const presets = presetRow({ label: "Colour", onPick: (dots) => commit(fillWith({ dots })) });
  const mix = colorField({
    onPreview: (dots) => preview(fillWith({ dots })),
    onCommit: (dots) => commit(fillWith({ dots })),
    onCancel: () => preview(null),
  });
  const intensity = slider("Intensity", (share) => fillWith({ intensity: share }));
  const grain = slider("Grain", (share) => fillWith({ grain: share }));
  const panels = segments("Inner panel", (["off", "glass", "solid"] as const).map((kind) => ({ value: kind, label: PANEL_LABELS[kind] })), (kind) => commit(panelWith({ kind })));
  const depth = slider("Depth", (share) => panelWith({ depth: share }));
  depth.el.classList.add("wc-line");
  const panelColors = presetRow({
    label: "Panel colour",
    presets: PRESETS.filter(({ dots }) => dots.length === 1),
    nameOf: (preset) => `${preset.name} panel`,
    onPick: (dots) => commit(panelWith({ dot: dots[0]! })),
  });
  panelColors.el.classList.add("wc-small");
  const solid = h("div", { className: "wc-line" }, [h("span", { className: "wc-quiet", text: "Panel colour" }), panelColors.el]);

  root.replaceChildren(
    h("h2", { className: "card-title", text: "Window colour" }),
    h("div", { className: "card-body wc-picker" }, [
      h("div", {}, [field("Same colour everywhere", one), kinds.el]),
      h("div", { className: "wc-block" }, [h("div", { className: "wc-line" }, [h("span", { text: "Colour" }), name]), presets.el, mix.el, h("div", { className: "wc-sliders" }, [intensity.el, grain.el])]),
      h("div", {}, [h("div", { className: "field" }, [h("span", { className: "field-label", text: "Inner panel" }), panels.el, h("span", { className: "hint", text: "Settings, Memory and the palette." })]), depth.el, solid]),
    ]),
  );

  function draw(): void {
    const color = change ? change(saved) : saved;
    const kind = kindOf(color);
    const fill = color.fills[kind];
    const panel = panelKind(color, kind === "palette" ? "palette" : "windows");
    one.checked = color.same;
    kinds.el.hidden = color.same;
    kinds.show(kind);
    WINDOW_KINDS.forEach((k, n) => chips[n]!.style.setProperty("--wc-fill", swatch(color.fills[k].dots)));
    name.textContent = presetOf(fill.dots)?.name ?? "Your own";
    presets.show(fill.dots);
    mix.show(fill.dots);
    intensity.show(fill.intensity, !isPlain(fill));
    grain.show(fill.grain, !isPlain(fill));
    panels.show(panel);
    depth.el.hidden = panel !== "glass";
    depth.show(color.panel.depth);
    solid.hidden = panel !== "solid";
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
