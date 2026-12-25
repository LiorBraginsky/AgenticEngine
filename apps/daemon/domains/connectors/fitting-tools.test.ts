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
