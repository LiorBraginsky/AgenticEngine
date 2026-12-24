import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "vite";
import { pageCsp } from "./csp.js";

const OVERLAY = join(import.meta.dir, "..");
const PAGES = { main: "index.html", widget: "widget.html", orb: "orb.html", tasks: "tasks.html", task: "task.html", memory: "memory.html", settings: "settings.html" };
const built = new Map<string, string>();
let root = "";

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "overlay-pages-")));
  for (const page of Object.values(PAGES)) {
    cpSync(join(OVERLAY, page), join(root, page));
    const html = await Bun.file(join(root, page)).text();
    for (const [, path] of html.matchAll(/(?:src|href)="\/(src\/[^"]+)"/g)) {
      const file = join(root, path!);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, file.endsWith(".css") ? "body { margin: 0; }" : `document.title = ${JSON.stringify(path)};`);
    }
  }
  const input = Object.fromEntries(Object.entries(PAGES).map(([name, page]) => [name, join(root, page)]));
  const out = await build({
    configFile: join(OVERLAY, "vite.config.ts"),
    root,
    logLevel: "silent",
    build: { write: false, rollupOptions: { input } },
  });
  if (!("output" in out)) throw new Error("expected one build result");
  for (const f of out.output) if (f.type === "asset" && f.fileName.endsWith(".html")) built.set(f.fileName, String(f.source));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

for (const page of Object.values(PAGES)) {
  test(`${page} as built: its policy comes before every script and stylesheet, so none runs without it`, () => {
    const html = (built.get(page) ?? "").replaceAll("&#39;", "'");
    const policy = html.indexOf(`<meta http-equiv="Content-Security-Policy" content="${pageCsp(page, false)}">`);
    expect(policy).toBeGreaterThan(-1);
    for (const loads of ["<script", "<link"]) expect(html.indexOf(loads)).toBeGreaterThan(policy);
  });
}
