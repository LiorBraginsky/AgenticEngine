import type { WindowFill } from "@agentic/contracts";
import { el } from "../ui/ds.js";
import { colorField } from "./color-field.js";
import { isPlain } from "./color.js";

export interface ShareSlider {
  readonly el: HTMLElement;
  show(share: number, on?: boolean): void;
}

export function shareSlider(label: string, { onPreview, onSettle }: { onPreview(share: number): void; onSettle(): void }): ShareSlider {
  const input = el("input");
  input.type = "range";
  input.min = "0";
  input.max = "100";
  let keyHeld = false;
  const release = (): void => {
    keyHeld = false;
    onSettle();
  };
  input.addEventListener("input", () => onPreview(Number(input.value) / 100));
  input.addEventListener("change", () => { if (!keyHeld) onSettle(); });
  input.addEventListener("keydown", () => { keyHeld = true; });
  input.addEventListener("keyup", release);
  input.addEventListener("blur", release);
  return {
    el: el("label", "wc-slider", [el("span", undefined, [label]), input]),
    show(at, on = true) {
      const percent = String(Math.round(at * 100));
      if (input.value !== percent) input.value = percent;
      input.setAttribute("aria-valuetext", `${percent}%`);
      input.disabled = !on;
    },
  };
}

export interface ColorMixerEvents {
  onPreview(change: Partial<WindowFill>): void;
  onSettle(): void;
  onCancel(): void;
}

export interface ColorMixer {
  readonly el: HTMLElement;
  show(fill: WindowFill): void;
}

export function colorMixer({ onPreview, onSettle, onCancel }: ColorMixerEvents): ColorMixer {
  const field = colorField({
    onPreview: (dots) => onPreview({ dots }),
    onCommit: (dots) => {
      onPreview({ dots });
      onSettle();
    },
    onCancel,
  });
  const intensity = shareSlider("Intensity", { onPreview: (share) => onPreview({ intensity: share }), onSettle });
  const grain = shareSlider("Grain", { onPreview: (share) => onPreview({ grain: share }), onSettle });
  return {
    el: el("div", "wc-mixer", [field.el, el("div", "wc-sliders", [intensity.el, grain.el])]),
    show(fill) {
      field.show(fill.dots);
      intensity.show(fill.intensity, !isPlain(fill));
      grain.show(fill.grain, !isPlain(fill));
    },
  };
}
