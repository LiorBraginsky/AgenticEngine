/** `bun run map`: writes ARCHITECTURE.md from the code. The architecture-map test fails when it is out of date. */
import { posix } from "node:path";
import { writeFileAtomic } from "@agentic/kernel";
import { mapFromRepo } from "../src/arch/architecture-map-repo.js";
import { MAP_PATH } from "../src/arch/architecture-map.js";
import { REPO_ROOT } from "../src/arch/repo-graph.js";

const text = await mapFromRepo();
writeFileAtomic(posix.join(REPO_ROOT, MAP_PATH), text, { mode: 0o644, temp: "fixed" });
console.log(`wrote ${MAP_PATH} (${text.split("\n").length - 1} lines)`);
