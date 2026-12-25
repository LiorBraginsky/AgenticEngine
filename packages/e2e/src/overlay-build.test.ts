import { expect, test } from "bun:test";
import { join } from "node:path";

test("test files that run at once each build the overlay for themselves", async () => {
  const script = `import { buildOverlay, closeBrowser } from ${JSON.stringify(join(import.meta.dir, "harness.ts"))};
    try { await buildOverlay(); } finally { await closeBrowser(); }`;
  const builds = Array.from({ length: 3 }, () => Bun.spawn(["bun", "-e", script], { stdout: "ignore", stderr: "pipe" }));
  const failures = await Promise.all(builds.map(async (b) => ((await b.exited) === 0 ? "" : new Response(b.stderr).text())));
  expect(failures.filter((f) => f !== "")).toEqual([]);
}, 60_000);
