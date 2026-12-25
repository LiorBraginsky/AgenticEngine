import { hasOpenList } from "../ui/index.js";

export interface HeldDraw {
  pressed(): boolean;
  hold(): void;
  done(): void;
  listClosed(): void;
  release(): void;
  stop(): void;
}

export function heldDraw(list: HTMLElement, busy: () => boolean, draw: () => void): HeldDraw {
  const listening = new AbortController();
  const { signal } = listening;
  let held = false;
  let pressed = false;

  function release(): void {
    if (held && !pressed && !signal.aborted && !busy()) draw();
  }
  const afterThisClick = (): void => void setTimeout(release, 0);
  function lifted(): void {
    if (!pressed) return;
    pressed = false;
    afterThisClick();
  }

  window.addEventListener("pointerdown", (e) => {
    lifted();
    pressed = hasOpenList(list) || (e.target instanceof Node && list.contains(e.target));
  }, { capture: true, signal });
  for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, lifted, { capture: true, signal });
  window.addEventListener("pointermove", (e) => { if (e.buttons === 0) lifted(); }, { capture: true, signal });
  window.addEventListener("keydown", lifted, { capture: true, signal });
  window.addEventListener("blur", lifted, { signal });

  return {
    pressed: () => pressed,
    hold: () => { held = true; },
    done: () => { held = false; },
    listClosed: afterThisClick,
    release,
    stop: () => listening.abort(),
  };
}
