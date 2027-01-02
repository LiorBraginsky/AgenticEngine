import { expect, test } from "bun:test";
import { VOICE_HELPERS, VOICE_MODELS } from "@agentic/contracts";
import { creditOf, licencesOf, thinkingLicences } from "./licences.js";

const said = (els: readonly HTMLElement[]): string => els.map((n) => n.textContent).join(" ");

test("every model Engine can download is named with its licence, and so is everyone who asks for credit", () => {
  const text = said(licencesOf(VOICE_MODELS));
  for (const m of [...VOICE_MODELS.filter((x) => x.sizeMb > 0), ...VOICE_HELPERS]) expect([m.id, text.includes(m.label), text.includes(m.license)]).toEqual([m.id, true, true]);
  for (const credit of VOICE_MODELS.flatMap((m) => [m, ...(m.voices ?? [])]).flatMap((x) => x.credit ?? [])) expect(text).toContain(credit.replace(/\.$/, ""));
  for (const author of ["NVIDIA", "Moondream", "Yuri Ihnatov", "WeSpeaker", "Microsoft"]) expect(text).toContain(author);
});

test("notes the catalogue keeps for its makers are not on the page", () => {
  const text = said(licencesOf(VOICE_MODELS));
  for (const note of VOICE_MODELS.flatMap((m) => m.note ?? [])) expect(text).not.toContain(note);
});

test("a credit that several voices share is said once, with its licence", () => {
  const voice = { lang: "en", gender: "neutral", license: "CC0" } as const;
  const { text } = creditOf({ id: "x", stage: "tts", label: "X", languages: ["en"], sizeMb: 1, license: "MIT", isDefault: false, voices: [
    { ...voice, id: "1", label: "One", credit: "Read by a volunteer." }, { ...voice, id: "2", label: "Two", credit: "Read by a volunteer." }, { ...voice, id: "3", label: "Three" },
  ] });
  expect(text).toBe("MIT. Voices: Read by a volunteer (CC0)");
});

test("the models that think here are named with their licence too", () => {
  const model = { id: "a", name: "Small 4B", file: "", url: "", bytes: 1, sha256: "", licence: "Apache-2.0", licenceUrl: "", recommended: true, note: "" };
  expect(said([thinkingLicences([model])])).toBe("ThinkingSmall 4BApache-2.0");
});
