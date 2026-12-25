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

export function helperScript(bun: string, heard: string, look: object = BANK_WINDOW, leaveAfterFrame = 0): string {
  return `#!${bun}
import { appendFileSync } from "node:fs";
const note = (line) => appendFileSync(${JSON.stringify(heard)}, line + "\\n");
note("start");
let frames = 0;
for await (const line of console) {
  note(line);
  const ask = JSON.parse(line);
  const answer = ask.do === "look" ? ${JSON.stringify(look)} : { ok: true, shown: ask.do === "frame" ? ask.blocks.length : 0 };
  console.log(JSON.stringify({ ...answer, id: ask.id }));
  if (ask.do === "frame" && ++frames === ${leaveAfterFrame}) console.log(JSON.stringify({ left: ask.look }));
}
`;
}

export function heardBy(log: string): { starts: number; asks: ScreenAsk[] } {
  const lines = log.split("\n").filter((l) => l !== "");
  const asks = lines.filter((l) => l !== "start");
  return { starts: lines.length - asks.length, asks: asks.map((l) => ScreenAsk.parse(JSON.parse(l))) };
}
