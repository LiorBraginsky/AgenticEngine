import { expect, test } from "bun:test";
import { fittingTools } from "./fitting-tools.js";

test("half of the room goes to the tools the person means, the rest to every connector in turn", () => {
  const named = (id: string, tools: string[]) => tools.map((t) => ({ def: { name: `${id}__${t}`, description: "Does it", inputSchema: { type: "object" } } }));
  const tools = [
    ...named("mail", ["send_letter", "read_letter", "find_letter", "drop_letter", "sign_letter", "copy_letter"]),
    ...["a", "b", "c", "d", "e", "f", "g", "h"].flatMap((id) => named(id, ["one", "two"])),
  ];
  const chosen = fittingTools(tools, "letter", new Set(), Infinity, 8).map((t) => t.def.name);
  expect(chosen).toEqual(["mail__send_letter", "mail__read_letter", "mail__find_letter", "mail__drop_letter", "a__one", "b__one", "c__one", "d__one"]);
});

test("tools already used keep their places before anything else", () => {
  const named = (id: string, count: number) => Array.from({ length: count }, (_, i) => ({ def: { name: `${id}__t${i}`, description: "Does it", inputSchema: { type: "object" } } }));
  const mine = named("mail", 8);
  const chosen = fittingTools([...["a", "b", "c", "d"].flatMap((id) => named(id, 3)), ...mine], "", new Set(mine.map((t) => t.def.name)), Infinity, 8);
  expect(chosen).toEqual(mine);
});

test("tools already used leave a quarter of the room to the ones the person names now", () => {
  const named = (names: string[]) => names.map((name) => ({ def: { name, description: "Does it", inputSchema: { type: "object" } } }));
  const mail = named(Array.from({ length: 10 }, (_, i) => `mail__t${i}`));
  const calendar = named(["calendar__add_event", "calendar__list_events", "calendar__drop_event"]);
  const used = new Set(mail.map((t) => t.def.name));
  const chars = JSON.stringify(mail[0]!.def).length * 8;
  for (const chosen of [fittingTools([...mail, ...calendar], "please add a calendar event", used, chars), fittingTools([...mail, ...calendar], "please add a calendar event", used, Infinity, 8)]) {
    expect(chosen).toContain(calendar[0]!);
    expect(chosen.filter((t) => used.has(t.def.name)).length).toBeGreaterThanOrEqual(5);
  }
});
