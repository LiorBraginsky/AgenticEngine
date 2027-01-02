import { afterEach, expect, test } from "bun:test";
import type { MountAvatar } from "../presence/avatar/index.js";
import { parsePresencePref, type PresencePref } from "../presence/prefs.js";
import { lookChoice, type LookChoice } from "./look-choice.js";
import { sampleView } from "./fixtures.test-util.js";
import type { EngineSettings } from "./types.js";

const calls: string[] = [];
const fake: MountAvatar = () => {
  calls.push("mount");
  const nothing = (): void => {};
  return { setState: (s) => { calls.push(s); }, setLevel: nothing, setMood: nothing, setTheme: nothing, setReducedMotion: nothing, wake: nothing, pose: () => ({ at: 0, values: [] }), paint: nothing, destroy: () => { calls.push("destroy"); } };
};
let made: LookChoice | undefined;
afterEach(() => {
  made?.leave();
  made?.el.remove();
  made = undefined;
  calls.length = 0;
});

function mount(presence: PresencePref) {
  const draft: EngineSettings = { ...sampleView().settings, presence };
  const choice = made = lookChoice({ edit: (m) => { m(draft); choice.show(parsePresencePref(draft.presence)); } }, { mountAvatar: fake });
  document.body.append(choice.el);
  choice.show(presence);
  return {
    choice,
    draft,
    pick(name: string, value: string): void {
      const input = choice.el.querySelector<HTMLInputElement>(`input[name=${name}][value=${value}]`)!;
      input.checked = true;
      input.dispatchEvent(new window.Event("change", { bubbles: true }));
    },
    chosen: () => choice.el.querySelector<HTMLInputElement>("input[name=presence-look]:checked")?.value,
  };
}

test("a press changes only who Engine is, and voice only remembers the character", () => {
  const m = mount({ mode: "orb", character: "bit" });
  const before = structuredClone(m.draft);
  expect(m.chosen()).toBe("orb");
  m.pick("presence-look", "mage");
  expect([m.draft, m.chosen()]).toEqual([{ ...before, presence: { mode: "orb", character: "mage" } }, "mage"]);
  m.pick("presence-look", "voice-only");
  expect(m.draft.presence).toEqual({ mode: "voice-only", character: "mage" });
});

test("one character is alive at a time, only while the page is open", () => {
  const m = mount({ mode: "orb", character: "spirit" });
  expect(calls).toEqual([]);
  m.choice.open();
  m.choice.open();
  const count = (what: string): number => calls.filter((c) => c === what).length;
  expect([count("mount"), count("destroy")]).toEqual([1, 0]);
  m.pick("presence-look", "mage");
  expect([count("mount"), count("destroy")]).toEqual([2, 1]);
  m.choice.leave();
  expect([count("mount"), count("destroy"), m.choice.el.querySelector("canvas")]).toEqual([2, 2, null]);
});

test("a state is only played on the page: nothing is saved, and voice only has none to play", () => {
  const m = mount({ mode: "orb", character: "spirit" });
  const before = structuredClone(m.draft);
  m.choice.open();
  m.pick("presence-state", "working");
  expect([calls.at(-1), m.draft]).toEqual(["working", before]);
  const states = m.choice.el.querySelector<HTMLElement>(".ds-segments")!;
  expect(states.hidden).toBe(false);
  m.pick("presence-look", "voice-only");
  expect(states.hidden).toBe(true);
});

test("a file from the time of the removed characters shows the orb, and a pick writes the new form", () => {
  const m = mount({ mode: "orb", character: "bit" });
  m.draft.presence = { mode: "character", character: "bit" };
  expect(m.chosen()).toBe("orb");
  m.pick("presence-look", "chibi");
  expect(m.draft.presence).toEqual({ mode: "orb", character: "chibi" });
});
