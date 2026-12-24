import { join } from "node:path";
import { writeFileAtomic } from "../packages/kernel/src/index.js";

export function turnFactsOn(dataDir: string): void {
  writeFileAtomic(join(dataDir, "settings.json"), JSON.stringify({ memory: { facts: "on" } }), { mode: 0o600, temp: "fixed" });
}
