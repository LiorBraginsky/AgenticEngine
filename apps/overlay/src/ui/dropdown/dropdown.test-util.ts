function fire(target: EventTarget, type: string, init: Record<string, unknown> = {}): void {
  target.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), init) as unknown as Event);
}

function press(target: EventTarget, x: number, y: number): void {
  for (const type of ["pointerdown", "pointerup"]) fire(target, type, { button: 0, clientX: x, clientY: y });
}

export const pressKey = (key: string): void => fire(document.activeElement ?? document.body, "keydown", { key });

export interface ListOnPage {
  trigger: HTMLButtonElement;
  isOpen(): boolean;
  open(): void;
  labels(): (string | null | undefined)[];
  row(label: string): HTMLElement;
  pick(label: string): void;
}

export function listOn(page: ParentNode, name: string): ListOnPage {
  const trigger = [...page.querySelectorAll<HTMLButtonElement>(".dd-trigger")].find((b) => b.name === name);
  const box = trigger?.closest(".dd");
  if (trigger === undefined || !box) throw new Error(`no list ${name}`);
  const isOpen = (): boolean => trigger.getAttribute("aria-expanded") === "true";
  const open = (): void => {
    if (!isOpen()) press(trigger, 0, 0);
    if (!isOpen()) throw new Error(`the list ${name} did not open`);
  };
  const rows = (): HTMLElement[] => [...box.querySelectorAll<HTMLElement>(".dd-option")].filter((r) => !r.hidden);
  const labelOf = (r: HTMLElement): string | null | undefined => r.querySelector(".dd-label")?.textContent;
  const row = (label: string): HTMLElement => {
    const found = rows().find((r) => labelOf(r) === label);
    if (found === undefined) throw new Error(`no row ${label} in ${name}`);
    return found;
  };
  return {
    trigger, isOpen, open, row,
    labels: () => rows().map(labelOf),
    pick(label) {
      open();
      press(row(label), 0, 40);
    },
  };
}
