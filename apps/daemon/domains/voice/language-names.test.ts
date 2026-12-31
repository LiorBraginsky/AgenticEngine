import { expect, test } from "bun:test";
import { VOICE_LANGUAGES } from "@agentic/contracts";
import { languagesNamed } from "./language-names.js";

const named = (text: string): string => [...languagesNamed(text)].join();

test("the name of every language, written in every language, means that language and no other", () => {
  const wrong = VOICE_LANGUAGES.flatMap((lang) =>
    VOICE_LANGUAGES.flatMap((locale) => {
      const name = new Intl.DisplayNames(locale, { type: "language" }).of(lang) ?? "";
      return named(name) === lang ? [] : [`${name} (${lang} in ${locale}): ${named(name)}`];
    }));
  expect(wrong).toEqual([]);
});

test.each([
  ["add Polish", "pl"],
  ["Додай, будь ласка, польську мову", "pl"],
  ["тепер я говоритиму польською", "pl"],
  ["я буду говорить по-польски", "pl"],
  ["dodaj obsługę polskiego", "pl"],
  ["Přidej polštinu", "pl"],
  ["Add hozzá a lengyelt", "pl"],
  ["Lehçeyi ekle", "pl"],
  ["Πρόσθεσε τα πολωνικά", "pl"],
  ["أضف اللغة البولندية", "pl"],
  ["תוסיף פולנית", "pl"],
  ["पोलिश जोड़ो", "pl"],
  ["поляк тілін қос", "pl"],
  ["Thêm tiếng Ba Lan", "pl"],
  ["폴란드어를 추가해 줘", "pl"],
  ["请添加波兰语", "pl"],
  ["ポーランド語を追加して", "pl"],
  ["เพิ่มภาษาโปแลนด์", "pl"],
  ["請加入日文", "ja"],
  ["請加入德文", "de"],
  ["אני אדבר גם בפולנית", "pl"],
  ["سأتحدث بالبولندية أيضا", "pl"],
  ["добавь поддержку чешского языка", "cs"],
  ["ajoute l'italien", "it"],
  ["додай в'єтнамську", "vi"],
  ["agrega el espanol", "es"],
])("%s names %s", (text, lang) => {
  expect(named(text)).toBe(lang);
});

test.each([
  ["add Slovak", "sk"],
  ["add Slovenian", "sl"],
  ["add Slovene", "sl"],
  ["Додай словацьку", "sk"],
  ["Додай словенську", "sl"],
  ["Pridaj slovenčinu", "sk"],
  ["Dodaj slovenščino", "sl"],
  ["Přidej slovenštinu", "sk"],
  ["Přidej slovinštinu", "sl"],
  ["Füge Slowakisch hinzu", "sk"],
  ["Füge Slowenisch hinzu", "sl"],
  ["スロバキア語を追加", "sk"],
  ["スロベニア語を追加", "sl"],
  ["Thêm tiếng Hà Lan", "nl"],
  ["Thêm tiếng Bồ Đào Nha", "pt"],
  ["Thêm tiếng Tây Ban Nha", "es"],
])("near pairs are told apart: %s is %s", (text, lang) => {
  expect(named(text)).toBe(lang);
});

test("every language in the message counts, and words that name none do not", () => {
  expect([...languagesNamed("Add Polish and Czech, please")].sort()).toEqual(["cs", "pl"]);
  for (const text of ["", "yes, add it", "так, додай", "да, добавь", "好的，添加", "danke, das ist alles", "Summarise this page"]) expect(named(text)).toBe("");
});
