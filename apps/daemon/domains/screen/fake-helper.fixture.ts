import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScreenAsk } from "@agentic/contracts";

const RECT = { x: 0, y: 0, w: 800, h: 600 };
const node = (n: number, parent: number | null, role: string, words: { label?: string; value?: string } = {}): object => ({ n, parent, role, rect: RECT, ...words });

export const BANK_WINDOW = {
  ok: true,
  window: { app: "Bank", title: "Home", rect: RECT },
  nodes: [
    node(0, null, "AXWindow", { label: "Home" }),
    node(1, 0, "AXGroup", { label: "Balance" }),
    node(2, 1, "AXStaticText", { value: "$ 1,204" }),
    node(3, 0, "AXButton", { label: "Send" }),
    node(4, 0, "AXButton", { label: "Request" }),
  ],
  partial: false,
  blind: false,
};

export interface FakeHelper {
  program: string;
  asks(): ScreenAsk[];
  starts(): number;
}

export function fakeHelper(dir: string, look: object = BANK_WINDOW): FakeHelper {
  const program = join(dir, "screen-helper");
  const heard = join(dir, "heard.jsonl");
  const script = `#!${process.execPath}
import { appendFileSync } from "node:fs";
const note = (line) => appendFileSync(${JSON.stringify(heard)}, line + "\\n");
note("start");
for await (const line of console) {
  note(line);
  const ask = JSON.parse(line);
  if (ask.do === "die") process.exit(1);
  const answer = ask.do === "look" ? ${JSON.stringify(look)} : { ok: true, shown: ask.do === "frame" ? ask.blocks.length : 0 };
  console.log(JSON.stringify({ ...answer, id: ask.id }));
}
`;
  writeFileSync(program, script);
  chmodSync(program, 0o755);
  const lines = (): string[] => (existsSync(heard) ? readFileSync(heard, "utf8").trim().split("\n") : []);
  return {
    program,
    asks: () => lines().filter((l) => l !== "start").map((l) => ScreenAsk.parse(JSON.parse(l))),
    starts: () => lines().filter((l) => l === "start").length,
  };
}
