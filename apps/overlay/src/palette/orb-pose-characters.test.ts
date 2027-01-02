import { expect, test } from "bun:test";
import { DRAWN_CHARACTERS } from "../presence/characters.js";
import { Motion as Chibi } from "../presence/vendored/chibi/motion.js";
import { Motion as Mage } from "../presence/vendored/mage/motion.js";
import { Motion as Spirit } from "../presence/vendored/spirit/motion.js";
import { parseOrbPose } from "./orb-pose.js";

const MOTIONS = {
  spirit: () => new Spirit("working", "free", () => {}),
  mage: () => new Mage("working", "free", () => 0.5),
  chibi: () => new Chibi("working", "free"),
} satisfies Record<(typeof DRAWN_CHARACTERS)[number], () => { snapshot(): readonly number[] }>;

test.each(DRAWN_CHARACTERS)("the movement of %s goes whole from one window to the other", (who) => {
  const pose = { at: 1, values: [...MOTIONS[who]().snapshot()] };
  expect(parseOrbPose(pose)).toEqual(pose);
});
