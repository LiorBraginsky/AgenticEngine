import type { Activity, MountAvatar } from "./avatar/index.js";
import { mountAvatar as mountMage } from "./vendored/mage/index.js";
import { mountAvatar as mountChibi } from "./vendored/chibi/index.js";
import { STILLS as CHIBI_STILLS } from "./chibi-stills.js";
import { STILLS as MAGE_STILLS } from "./mage-stills.js";
import { mountAvatar as mountSpirit } from "./vendored/spirit/index.js";
import { STILLS as SPIRIT_STILLS } from "./spirit-stills.js";

export interface Character {
  readonly name: string;
  readonly says: string;
  readonly mount: MountAvatar;
  readonly stills: Readonly<Record<Activity, string>>;
}

export const CHARACTERS = {
  spirit: { name: "Forest spirit", says: "A small forest light that keeps you company.", mount: mountSpirit, stills: SPIRIT_STILLS },
  mage: { name: "Pixel mage", says: "I look things up in my book.", mount: mountMage, stills: MAGE_STILLS },
  chibi: { name: "Chibi", says: "I type it up while you talk.", mount: mountChibi, stills: CHIBI_STILLS },
} as const satisfies Readonly<Record<string, Character>>;

export type DrawnCharacter = keyof typeof CHARACTERS;

export const DRAWN_CHARACTERS = Object.keys(CHARACTERS) as DrawnCharacter[];

const drawn = (id: string): id is DrawnCharacter => Object.hasOwn(CHARACTERS, id);

export const characterOf = (id: string): Character | undefined => (drawn(id) ? CHARACTERS[id] : undefined);
