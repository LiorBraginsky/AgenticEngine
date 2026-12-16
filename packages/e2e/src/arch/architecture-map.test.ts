/** ARCHITECTURE.md is generated: it must match the code, and the renderer is checked on a tiny graph. */
import { describe, expect, test } from "bun:test";
import { mapFromRepo } from "./architecture-map-repo.js";
import { BASELINE_PATH, MAP_COMMAND, MAP_MAX_LINES, MAP_PATH, pathCallLiterals, renderArchitectureMap, unitOf, type MapInput } from "./architecture-map.js";
import { buildGraph, countLines, type SourceText, type WorkspacePackage } from "./graph.js";
import { layout, type Layout } from "./layout.js";
import { readRepoText } from "./repo-graph.js";

const fixtureLayout: Layout = {
  ...layout,
  daemonRoot: "apps/d/domains",
  domains: ["low", "high"],
  domainOrder: ["low", "high"],
  overlayApp: "apps/o",
  daemonPackage: "apps/d",
  contracts: ["packages/c"],
  kernel: "packages/k",
  kernelDoor: "packages/k/src/index.ts",
};

const packages: WorkspacePackage[] = [
  { name: "@w/o", dir: "apps/o", entry: "apps/o/src/main.ts" },
  { name: "@w/d", dir: "apps/d", entry: "apps/d/src/index.ts" },
  { name: "@w/c", dir: "packages/c", entry: "packages/c/src/index.ts" },
  { name: "@w/k", dir: "packages/k", entry: "packages/k/src/index.ts" },
  { name: "@w/client", dir: "packages/client", entry: "packages/client/src/index.ts" },
];

const files: Record<string, string> = {
  "apps/o/src/main.ts": `import { get } from "@w/client"; export const o = get;`,
  "apps/o/src/main.test.ts": `import { k } from "@w/k"; export const t = k;`,
  "apps/d/src/index.ts": `import { high } from "../domains/high/index.js"; export const d = high;`,
  "apps/d/domains/low/index.ts": `import { k } from "@w/k"; export const low = k;`,
  "apps/d/domains/high/index.ts": `import { resolve } from "node:path"; import { low } from "../low/index.js"; export const high = low + resolve("x", "../../../../packages/worker/run.py");`,
  "apps/d/domains/low/note.ts": `// see packages/worker/run.py\nexport const doc = "packages/worker/run.py is the worker";`,
  "packages/k/src/index.ts": `import { c } from "@w/c"; export const k = c;`,
  "packages/c/src/index.ts": `export const c = 1;`,
  "packages/client/src/index.ts": `import { c } from "@w/c"; export const get = c;`,
};

function fixtureInput(): MapInput {
  const sources = Object.entries(files).map(([path, text]): SourceText => ({ path, text }));
  const tracked = [...Object.keys(files), "packages/worker/run.py"].sort();
  return {
    graph: buildGraph(sources, packages, { tracked }),
    packages,
    layout: fixtureLayout,
    sources,
    routeTable: "packages/c/src/routes.ts",
    routes: [
      { surface: "things", auth: "token" },
      { surface: "socket", auth: "socket" },
      { surface: "things", auth: "oauth-state" },
      { surface: "things", auth: "token" },
    ],
  };
}

describe("architecture map renderer", () => {
  const text = renderArchitectureMap(fixtureInput());
  const lines = text.split("\n");

  test("units are domains first, then workspace packages by folder name", () => {
    expect(unitOf("apps/d/domains/low/x.ts", packages, fixtureLayout)).toBe("low");
    expect(unitOf("apps/d/src/index.ts", packages, fixtureLayout)).toBe("d");
    expect(unitOf("packages/client/src/index.ts", packages, fixtureLayout)).toBe("client");
    expect(unitOf("scripts/x.ts", packages, fixtureLayout)).toBeNull();
  });

  test("says it is generated and how to regenerate it", () => {
    expect(lines[0]).toContain("generated");
    expect(lines[0]).toContain(`\`${MAP_COMMAND}\``);
  });

  test("draws aggregated import edges of non-test files in layer order, and process edges", () => {
    const edges = lines.filter((l) => l.includes("-->") || l.includes("-.->"));
    expect(edges).toEqual([
      "  o --> client",
      "  d --> high",
      "  low --> k",
      "  high --> low",
      "  high -.->|runs| worker",
      "  k --> c",
      "  client --> c",
    ]);
    expect(text).toContain('worker[/"worker (process)"/]');
    expect(text).toContain('subgraph domains["domains, lowest first: low < high"]');
  });

  test("a process edge needs a path or spawn call argument; a comment or a plain constant naming the folder is not one", () => {
    expect(text).not.toContain("low -.->");
    const literals = pathCallLiterals({
      path: "x.ts",
      text: `// spawn("packages/worker/a.py")\nconst a = "packages/worker/b.py";\nBun.spawn(["python3"]); join(root, "packages/worker/c.py"); runProcess("packages/worker/d.py", []);`,
    });
    expect(literals).toEqual(["packages/worker/c.py", "packages/worker/d.py"]);
  });

  test("states the layer and door rules as rules and points at the open exceptions", () => {
    expect(lines[2]).toContain("Rule: dependencies");
    expect(lines[4]).toBe(`The exceptions still open are listed in \`${BASELINE_PATH}\`.`);
  });

  test("lists domains in order with what each may import and imports", () => {
    expect(text).toContain("| 1 | low | no domain | none |");
    expect(text).toContain("| 2 | high | low | low |");
  });

  test("counts routes per surface in table order with their auth levels", () => {
    expect(text).toContain("`packages/c/src/routes.ts`, 4 routes");
    expect(text).toContain("| things | 3 | token 2, oauth-state 1 |");
    expect(text).toContain("| socket | 1 | socket 1 |");
  });

  test("is deterministic", () => {
    expect(renderArchitectureMap(fixtureInput())).toBe(text);
  });
});

describe(MAP_PATH, () => {
  test(`matches the code (run \`${MAP_COMMAND}\` when this fails)`, async () => {
    const expected = await mapFromRepo();
    const actual = readRepoText(MAP_PATH);
    if (actual !== expected) throw new Error(`${MAP_PATH} is out of date: run \`${MAP_COMMAND}\` and commit the result.`);
    expect(countLines(actual)).toBeLessThanOrEqual(MAP_MAX_LINES);
  });
});
