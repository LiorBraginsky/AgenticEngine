import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODEL_SERVER_PORT, ModelServer, modelServerArgv } from "./model-server.js";

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function fakeStart() {
  const started: { argv: string[]; env: Record<string, string> }[] = [];
  const kills: number[] = [];
  const start = (argv: string[], env: Record<string, string>) => {
    let done: (code: number) => void = () => {};
    const exited = new Promise<number>((r) => (done = r));
    started.push({ argv, env });
    return {
      exited,
      kill: () => {
        kills.push(started.length);
        done(0);
      },
    } as unknown as ReturnType<NonNullable<ConstructorParameters<typeof ModelServer>[0]["start"]>>;
  };
  return { started, kills, start };
}

function setup(withProgram = true) {
  dir = mkdtempSync(join(tmpdir(), "ms-"));
  const program = join(dir, "server");
  if (withProgram) writeFileSync(program, "");
  const models = join(dir, "models");
  rmSync(models, { recursive: true, force: true });
  mkdirSync(models);
  return { program, models };
}

test("runs in router mode over the folder, on loopback, one model at a time, with a bare env", () => {
  expect(modelServerArgv("/p", "/m")).toEqual(["/p", "--models-dir", "/m", "--host", "127.0.0.1", "--port", String(MODEL_SERVER_PORT), "--models-max", "1", "--no-webui"]);
  const { program, models } = setup();
  writeFileSync(join(models, "a.gguf"), "x");
  const f = fakeStart();
  const s = new ModelServer({ program, modelsDir: models, start: f.start });
  s.ensure();
  expect(f.started.length).toBe(1);
  expect(Object.keys(f.started[0]!.env).sort()).toEqual(["HOME", "PATH"]);
  s.ensure();
  expect(f.started.length).toBe(1);
  s.stop();
});

test("nothing starts without the program or without a finished model", () => {
  const { program, models } = setup();
  const f = fakeStart();
  writeFileSync(join(models, "a.gguf.part"), "x");
  new ModelServer({ program, modelsDir: models, start: f.start }).ensure();
  writeFileSync(join(models, "a.gguf"), "x");
  new ModelServer({ program: undefined, modelsDir: models, start: f.start }).ensure();
  new ModelServer({ program: join(dir, "missing"), modelsDir: models, start: f.start }).ensure();
  expect(f.started).toEqual([]);
});

test("restart stops the running server before starting it again; stop is final", async () => {
  const { program, models } = setup();
  writeFileSync(join(models, "a.gguf"), "x");
  const f = fakeStart();
  const s = new ModelServer({ program, modelsDir: models, start: f.start });
  s.ensure();
  await s.restart();
  expect(f.kills).toEqual([1]);
  expect(f.started.length).toBe(2);
  expect(s.running).toBe(true);
  s.stop();
  s.ensure();
  expect(f.started.length).toBe(2);
  expect(s.running).toBe(false);
});
