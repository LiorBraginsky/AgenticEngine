import { appendFileSync } from "node:fs";

const out = process.env["LIVE_TALK_RESULTS"];

export function see(id: string, row: string, seen: string): void {
  if (out) appendFileSync(out, `${id}\t${row}\t${seen}\n`);
}
