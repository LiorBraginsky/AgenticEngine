interface Place {
  row: string;
  key: string;
}

export interface FocusKeeper {
  redraw(draw: () => void): void;
  stop(): void;
}

function placeOf(control: HTMLElement): Place | undefined {
  const row = control.closest<HTMLElement>("[data-id]")?.dataset["id"];
  const key = control.dataset["key"];
  return row === undefined || key === undefined ? undefined : { row, key };
}

export function keepFocus(list: HTMLElement, fallback: HTMLElement): FocusKeeper {
  const doc = list.ownerDocument;
  const listening = new AbortController();
  let last: Place | undefined;
  list.addEventListener("focusin", (e) => { last = e.target instanceof HTMLElement ? placeOf(e.target) : undefined; });
  doc.addEventListener("pointerdown", () => { last = undefined; }, { capture: true, signal: listening.signal });

  function find({ row, key }: Place): HTMLElement {
    const li = [...list.children].find((n) => n instanceof HTMLElement && n.dataset["id"] === row);
    const controls = [...(li?.querySelectorAll<HTMLElement>("[data-key]") ?? [])];
    return controls.find((c) => c.dataset["key"] === key) ?? controls.find((c) => c.dataset["key"] === "open") ?? fallback;
  }

  return {
    redraw(draw) {
      const active = doc.activeElement;
      const place = active === null || active === doc.body || list.contains(active) ? last : undefined;
      draw();
      if (place !== undefined) find(place).focus({ preventScroll: true });
    },
    stop: () => listening.abort(),
  };
}
