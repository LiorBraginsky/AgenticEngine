import type { SpeechModel, SpeechState } from "@agentic/contracts";

export interface SpeechPart {
  does: string;
  name: string;
}

const nameOnly = ({ name }: SpeechModel): string => name.replace(/ \([^)]*\)$/, "");
const placeOf = ({ via }: SpeechModel): string => (via === undefined ? "on this Mac" : `with ${via}`);

function part(verb: string, found: readonly (SpeechModel | undefined)[]): SpeechPart {
  const models = found.filter((m) => m !== undefined);
  const [place, ...more] = new Set(models.map(placeOf));
  if (place === undefined) return { does: verb, name: "No model right now" };
  if (more.length === 0) return { does: `${verb} ${place}`, name: [...new Set(models.map(nameOnly))].join(", ") };
  return { does: verb, name: [...new Set(models.map((m) => `${nameOnly(m)} ${placeOf(m)}`))].join(", ") };
}

export function speechParts(speech: SpeechState | undefined): SpeechPart[] {
  if (speech === undefined || speech === "off") return [];
  if (speech === "failed") return [{ does: "Voice", name: "Not working now" }];
  return [part("Listens", [speech.hears, ...speech.hearsAgain.map((h) => h.model)]), part("Speaks", speech.speaks.map((s) => s.model))];
}
