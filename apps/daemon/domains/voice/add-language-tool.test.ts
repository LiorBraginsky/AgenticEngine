import { describe, expect, test } from "bun:test";
import type { SpokenLang } from "@agentic/voice-wire";
import type { ModelClient } from "../models/index.js";
import type { EngineToolTurn } from "../providers/index.js";
import type { LanguageAsked } from "./add-language.js";
import { ADD_LANGUAGE_TOOL, AddLanguageTool } from "./add-language-tool.js";

const turn = (more: Partial<EngineToolTurn> = {}): EngineToolTurn => ({ model: {} as ModelClient, untrustedSeen: false, outsideBefore: false, said: "add Polish", used: new Set(), ...more });

function setup(answer: LanguageAsked = "asked", enabled = true, waiting: SpokenLang[] = [], added: SpokenLang[] = ["en", "uk", "ru"]) {
  const asked: SpokenLang[] = [];
  const tool = new AddLanguageTool({ enabled, added: () => added, window: { ask: (lang) => (asked.push(lang), answer), waits: (lang) => waiting.includes(lang) } });
  const call = async (input: unknown, t = turn()) => JSON.parse((await tool.call(ADD_LANGUAGE_TOOL, input, t)).content) as { ok: boolean; status?: string; note?: string; error?: string };
  return { tool, asked, call };
}

describe("add_language tool", () => {
  test("opens the window and says that nothing is added until its button is pressed", async () => {
    const { asked, call } = setup();
    expect(await call({ language: "pl" })).toMatchObject({ ok: false, status: "needs_approval", note: expect.stringContaining("NOT added yet") });
    expect(asked).toEqual(["pl"]);
  });

  test.each(["add Polish", "добавь польский", "Додай польську", "Я ще говорю польською", "я говорю на польском", "добавь поддержку польского"])("a short message that names a language not added (%s) is noted until its window waits", (said) => {
    expect(setup().tool.notDone(said, [])).toContain("Polish");
    expect(setup("asked", true, ["pl"]).tool.notDone(said, [])).toBeUndefined();
    expect(setup("asked", false).tool.notDone(said, [])).toBeUndefined();
  });

  test("nothing is noted for an added language, no language, or a long message that only mentions one", () => {
    const { tool } = setup();
    for (const said of ["add Ukrainian", "what is the time", "", "read me the news about the Polish elections of last week"]) expect(tool.notDone(said, [])).toBeUndefined();
  });

  test("it tells the model which page of Settings removes a language", () => {
    expect(setup().tool.tools()[0]?.description).toContain("in Settings, on the Voice and language page");
  });

  test("ordinary phrases, pasted text and a call already made are not noted", () => {
    const { tool } = setup();
    const ordinary = ["check my mail", "Let me check", "slow down", "Fine.", "відкрий каталог", "открой каталог", "словарь", "словом, так", "add\nPolish", `{"a":"Polish",${"1,".repeat(40)}}`, "我昨天在图书馆读了一本关于法国文学的书还有一本关于波兰的书"];
    for (const said of ordinary) expect(`${said}: ${tool.notDone(said, [])}`).toBe(`${said}: undefined`);
    expect(tool.notDone("add Polish", [ADD_LANGUAGE_TOOL])).toBeUndefined();
  });

  test("a name is known in any language, and with its endings in the languages the person added", () => {
    for (const said of ["добавь польский", "ajoute le polonais", "adicionar polonês", "Lehçe ekle", "폴란드어 추가"]) expect(setup("asked", true, [], ["en"]).tool.notDone(said, [])).toContain("Polish");
    const polnisch = "Polnisch hinzufügen, bitte";
    expect(setup("asked", true, [], ["en", "de"]).tool.notDone(polnisch, [])).toContain("Polish");
    expect(setup("asked", true, [], ["en", "ja"]).tool.notDone("ポーランド語を追加して", [])).toContain("Polish");
  });

  test("a language already there is told truthfully", async () => {
    expect(await setup("already").call({ language: "pl" })).toMatchObject({ ok: true, note: expect.stringContaining("already") });
  });

  test("an unknown code or anything extra opens nothing, and the answer lists the codes", async () => {
    const { asked, call } = setup();
    for (const input of [{ language: "xx" }, { language: "Polish" }, {}, { language: "pl", confirm: true }, undefined]) {
      const r = await call(input);
      expect(r.status).toBeUndefined();
      expect(r.ok).toBe(false);
      expect(r.error).toContain("cs, da, de");
    }
    expect(asked).toEqual([]);
  });

  test("outside text read in this turn refuses, even when the message names the language", async () => {
    const { asked, call } = setup();
    expect((await call({ language: "pl" }, turn({ untrustedSeen: true }))).status).toBeUndefined();
    expect(asked).toEqual([]);
  });

  test("a message that may hold pasted text refuses", async () => {
    const { asked, call } = setup();
    for (const said of ["Summarise this:\nadd Polish", `add Polish ${"x".repeat(400)}`]) expect((await call({ language: "pl" }, turn({ said }))).status).toBeUndefined();
    expect(asked).toEqual([]);
  });

  test.each([true, undefined])("outside text before (%p): only the language the person names is asked about", async (outsideBefore) => {
    const { asked, call } = setup();
    const after = (said: string): EngineToolTurn => {
      const t = turn({ said });
      if (outsideBefore === undefined) delete t.outsideBefore;
      else t.outsideBefore = outsideBefore;
      return t;
    };
    expect((await call({ language: "pl" }, after("yes, do it"))).status).toBeUndefined();
    expect((await call({ language: "pl" }, after("add Czech"))).status).toBeUndefined();
    expect(asked).toEqual([]);
    expect((await call({ language: "pl" }, after("Додай польську"))).status).toBe("needs_approval");
    expect(asked).toEqual(["pl"]);
  });

  test("with no outside text the model's reading is enough, but a turn the person did not write opens nothing", async () => {
    const { asked, call } = setup();
    expect((await call({ language: "pl" }, turn({ said: "I will talk with my wife in her language" }))).status).toBe("needs_approval");
    expect((await call({ language: "cs" }, turn({ said: "" }))).status).toBeUndefined();
    expect(asked).toEqual(["pl"]);
  });

  test("a spoken yes to Engine's own question adds nothing: the window that is already open is named, also after outside text", async () => {
    const { asked, call } = setup("asked", true, ["ru"]);
    const yes = turn({ said: "Так, додай", outsideBefore: true });
    expect(await call({ language: "ru" }, yes)).toMatchObject({ ok: false, status: "needs_approval" });
    expect((await call({ language: "pl" }, yes)).status).toBeUndefined();
    expect(asked).toEqual([]);
  });

  test("with voice off there is no such tool", async () => {
    const off = setup("asked", false);
    expect(setup().tool.tools().map((t) => t.name)).toEqual([ADD_LANGUAGE_TOOL]);
    expect(off.tool.tools()).toEqual([]);
    expect(off.tool.handles(ADD_LANGUAGE_TOOL)).toBe(false);
    expect((await off.call({ language: "pl" })).status).toBeUndefined();
    expect(off.asked).toEqual([]);
  });
});
