import { background } from "../lifecycle/background.js";

export interface PressQueue {
  add(key: string, save: (isNext: boolean) => Promise<void>): void;
}

export function pressQueue(area: string): PressQueue {
  const waiting: { key: string; save(isNext: boolean): Promise<void> }[] = [];
  let running: string | undefined;

  function start(isNext: boolean): void {
    const press = waiting.shift();
    running = press?.key;
    if (press !== undefined) background(press.save(isNext).finally(() => start(true)), area);
  }

  return {
    add(key, save) {
      if (running === key || waiting.some((w) => w.key === key)) return;
      waiting.push({ key, save });
      if (running === undefined) start(false);
    },
  };
}
