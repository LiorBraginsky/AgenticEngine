import { describe, expect, test } from "bun:test";
import type { SpokenLang } from "@agentic/voice-wire";
import type { ModelClient } from "../models/index.js";
import type { EngineToolTurn } from "../providers/index.js";
import type { LanguageAdded } from "./add-language.js";
import { ADD_LANGUAGE_TOOL, AddLanguageTool } from "./add-language-tool.js";

const ADDED: LanguageAdded = { kind: "added", heard: "now", fetching: undefined };

const turn = (more: Partial<EngineToolTurn> = {}): EngineToolTurn => ({ model: {} as ModelClient, untrustedSeen: false, outsideBefore: false, said: "add Polish", used: new Set(), ...more });

function setup(answer: LanguageAdded = ADDED, enabled = true) {
  const added: SpokenLang[] = [];
  const tool = new AddLanguageTool({ enabled, add: (lang) => (added.push(lang), answer) });
  const call = async (input: unknown, t = turn()) => JSON.parse((await tool.call(ADD_LANGUAGE_TOOL, input, t)).content) as { ok: boolean; note?: string; error?: string };
  return { tool, added, call };
}

describe("add_language tool", () => {
  test("adds the language and says that the next phrase is heard in it", async () => {
    const { added, call } = setup();
    const r = await call({ language: "pl" });
    expect(r.ok).toBe(true);
    expect(r.note).toContain("next phrase");
    expect(r.note).not.toContain("downloading");
    expect(added).toEqual(["pl"]);
  });

  test("says what is downloading and who speaks meanwhile, and when the listening model does not know the language", async () => {
    const fetching = await setup({ kind: "added", heard: "now", fetching: { label: "Pokka", mb: 325 } }).call({ language: "pl" });
    expect(fetching.note).toContain("Pokka (325 MB), its voice, is downloading");
    expect(fetching.note).toContain("the Mac's own voice");
    const deaf = await setup({ kind: "added", heard: "not known", fetching: undefined }).call({ language: "ja" }, turn({ said: "add Japanese" }));
    expect(deaf.note).toContain("Settings, Voice");
    expect(deaf.note).not.toContain("next phrase");
    const later = await setup({ kind: "added", heard: "once here", fetching: undefined }).call({ language: "pl" });
    expect(later.note).toContain("listening model is still downloading");
    expect(later.note).not.toContain("next phrase");
  });

  test("a language already there, and settings that were not saved, are told truthfully", async () => {
    expect(await setup({ kind: "already" }).call({ language: "pl" })).toMatchObject({ ok: true, note: expect.stringContaining("already") });
    expect(await setup({ kind: "failed" }).call({ language: "pl" })).toMatchObject({ ok: false, error: expect.stringContaining("could not be saved") });
  });

  test("an unknown code or anything extra adds nothing, and the answer lists the codes", async () => {
    const { added, call } = setup();
    for (const input of [{ language: "xx" }, { language: "Polish" }, {}, { language: "pl", confirm: true }, undefined]) {
      const r = await call(input);
      expect(r.ok).toBe(false);
      expect(r.error).toContain("cs, da, de");
    }
    expect(added).toEqual([]);
  });

  test("outside text read in this turn refuses, even when the message names the language", async () => {
    const { added, call } = setup();
    expect((await call({ language: "pl" }, turn({ untrustedSeen: true }))).ok).toBe(false);
    expect(added).toEqual([]);
  });

  test("a message that may hold pasted text refuses", async () => {
    const { added, call } = setup();
    for (const said of ["Summarise this:\nadd Polish", `add Polish ${"x".repeat(400)}`]) expect((await call({ language: "pl" }, turn({ said }))).ok).toBe(false);
    expect(added).toEqual([]);
  });

  test.each([true, undefined])("outside text before (%p): only the language the person names is added", async (outsideBefore) => {
    const { added, call } = setup();
    const after = (said: string): EngineToolTurn => {
      const t = turn({ said });
      if (outsideBefore === undefined) delete t.outsideBefore;
      else t.outsideBefore = outsideBefore;
      return t;
    };
    expect((await call({ language: "pl" }, after("yes, do it"))).ok).toBe(false);
    expect((await call({ language: "pl" }, after("add Czech"))).ok).toBe(false);
    expect(added).toEqual([]);
    expect((await call({ language: "pl" }, after("Додай польську"))).ok).toBe(true);
    expect(added).toEqual(["pl"]);
  });

  test("with no outside text the model's reading is enough, but a turn the person did not write adds nothing", async () => {
    const { added, call } = setup();
    expect((await call({ language: "pl" }, turn({ said: "I will talk with my wife in her language" }))).ok).toBe(true);
    expect((await call({ language: "cs" }, turn({ said: "" }))).ok).toBe(false);
    expect(added).toEqual(["pl"]);
  });

  test("with voice off there is no such tool", async () => {
    const off = setup(ADDED, false);
    expect(setup().tool.tools().map((t) => t.name)).toEqual([ADD_LANGUAGE_TOOL]);
    expect(off.tool.tools()).toEqual([]);
    expect(off.tool.handles(ADD_LANGUAGE_TOOL)).toBe(false);
    expect((await off.call({ language: "pl" })).ok).toBe(false);
    expect(off.added).toEqual([]);
  });
});
