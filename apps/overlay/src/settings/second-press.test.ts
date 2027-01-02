import { afterEach, expect, spyOn, test } from "bun:test";
import { ignoreSecondPress, type SecondPress } from "./second-press.js";

let guard: SecondPress | undefined;
let clock: ReturnType<typeof spyOn> | undefined;
afterEach(() => {
  guard?.stop();
  clock?.mockRestore();
  document.body.replaceChildren();
});

test.each([["the page's own", 0], ["an hour behind the page's", 3_600_000]])("with a press clock that is %s, a double click counts once and a later press on the same spot counts", (_name, behind) => {
  let now = 5_000_000;
  clock = spyOn(performance, "now").mockImplementation(() => now);
  const box = document.createElement("div");
  const button = document.createElement("button");
  box.append(button);
  document.body.append(box);
  guard = ignoreSecondPress(box);
  let pressed = 0;
  button.addEventListener("click", () => { pressed++; guard?.moved(); });
  const press = (after: number): number => {
    now += after;
    const e = new window.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, clientX: 40, clientY: 40 });
    Object.defineProperty(e, "timeStamp", { value: now - behind });
    button.dispatchEvent(e as unknown as Event);
    return pressed;
  };
  expect([press(0), press(200), press(700), press(200), press(5000)]).toEqual([1, 1, 2, 2, 3]);
});
