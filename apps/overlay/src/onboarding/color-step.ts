import type { WindowFill } from "@agentic/contracts";
import { colorMixer } from "../appearance/color-mixer.js";
import { presetRow } from "../appearance/color-presets.js";
import { button, el } from "../ui/ds.js";

const TITLE = "Pick your colour";

export interface ColorStepOptions {
  readonly stored: WindowFill;
  onPick(fill: WindowFill | undefined): void;
  onResize(): void;
}

export interface ColorStep {
  render(body: HTMLElement): void;
  setStored(fill: WindowFill): void;
  picked(): WindowFill | undefined;
}

export function createColorStep({ stored, onPick, onResize }: ColorStepOptions): ColorStep {
  let picked: WindowFill | undefined;
  let settled: WindowFill | undefined;

  const presets = presetRow({
    label: TITLE,
    onPick: (dots) => {
      change({ dots });
      settle();
    },
  });
  const mixer = colorMixer({ onPreview: change, onSettle: settle, onCancel: () => wear(settled) });
  const more = button("", {
    kind: "plain",
    onClick: () => {
      open(mixer.el.hidden === true);
      onResize();
    },
  });
  more.classList.add("ob-more");

  function change(part: Partial<WindowFill>): void {
    wear({ ...(picked ?? stored), ...part });
  }

  function settle(): void {
    settled = picked;
  }

  function wear(fill: WindowFill | undefined): void {
    picked = fill;
    show();
    onPick(fill);
  }

  function show(): void {
    const fill = picked ?? stored;
    presets.show(fill.dots);
    mixer.show(fill);
  }

  function open(on: boolean): void {
    mixer.el.hidden = !on;
    more.textContent = on ? "Fewer options" : "Mix my own";
    more.setAttribute("aria-expanded", String(on));
  }

  show();
  open(false);
  return {
    render(body) {
      body.append(el("div", "ob-color", [
        el("h1", "ob-title ob-center", [TITLE]),
        el("p", "ob-text ob-center", ["All my windows will wear it. Change it any time in Settings."]),
        presets.el,
        more,
        mixer.el,
      ]));
    },
    setStored(fill) {
      stored = fill;
      show();
    },
    picked: () => picked,
  };
}
