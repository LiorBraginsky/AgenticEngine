import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SavedKeysDaemon, type Sent } from "../../src/saved-keys.test-util.js";
import { PROVIDERS } from "./catalog.js";

const OLD = "https://old.invalid";
const NEW = "https://new.invalid";
const KEY = ["test", "lab", "not-a-real-key"].join("-");
const at = (origin: string) => ({ baseUrl: `${origin}/v1`, profile: "generic" as const });
const uses = (server: string) => ({ brain: `openai-compat:m@${server}`, fast: null, memory: null });
const NOTHING = { brain: null, fast: null, memory: null };
const auth = (sent: Sent[]) => [...new Set(sent.map((s) => `${s.origin} ${s.headers.get("authorization")}`))];
const SAVED = [`${OLD} Bearer ${KEY}`];

const dirs: string[] = [];
let d: SavedKeysDaemon;
afterEach(async () => {
  await d.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function daemon(file: object, keys: Record<string, string> = { COMPAT_LAB_API_KEY: KEY }): Promise<SavedKeysDaemon> {
  const dir = mkdtempSync(join(tmpdir(), "server-keys-"));
  dirs.push(dir);
  d = new SavedKeysDaemon(dir, file);
  for (const [account, value] of Object.entries(keys)) await d.keep(account, value);
  await d.start();
  return d;
}

const withLab = () => daemon({ endpoints: { lab: at(OLD) }, models: uses("lab") });

test("a server saved before keeps its key through a save and a restart, and its item is not touched", async () => {
  await withLab();
  expect([await d.state("compat:lab"), auth(await d.turn())]).toEqual(["present", SAVED]);
  await d.change((s) => { s.usage = "voice"; });
  expect((await d.onDisk()).serverKeys).toEqual({ lab: OLD });
  await d.start();
  expect([await d.state("compat:lab"), auth(await d.turn()), d.kept("COMPAT_LAB_API_KEY")]).toEqual(["present", SAVED, KEY]);
});

test("a changed address asks for the key again and gets no request; the old address finds its key", async () => {
  await withLab();
  await d.change((s) => { s.endpoints["lab"] = at(NEW); });
  expect([await d.state("compat:lab"), auth(await d.turn())]).toEqual(["missing", []]);
  await d.start();
  expect([await d.state("compat:lab"), auth(await d.turn())]).toEqual(["missing", []]);
  await d.change((s) => { s.endpoints["lab"] = at(OLD); });
  expect([await d.state("compat:lab"), auth(await d.turn())]).toEqual(["present", SAVED]);
});

test("another server with the name of a removed one does not get its key", async () => {
  await withLab();
  await d.change((s) => { s.endpoints = {}; s.models = NOTHING; });
  await d.change((s) => { s.endpoints = { lab: at(NEW) }; s.models = uses("lab"); });
  expect([await d.state("compat:lab"), auth(await d.turn())]).toEqual(["missing", []]);
});

test("the key of a service goes only to the address of that service, not to an own server with its name", async () => {
  const { name, baseUrl } = PROVIDERS.find((p) => p.endpoint !== undefined)!.endpoint!;
  const account = `COMPAT_${name.toUpperCase()}_API_KEY`;
  await daemon({ endpoints: { [name]: at(NEW) }, models: uses(name) }, { [account]: KEY });
  expect([await d.state(`compat:${name}`), auth(await d.turn())]).toEqual(["missing", []]);
  await d.stop();
  await daemon({ endpoints: { [name]: { baseUrl, profile: "generic" } }, models: uses(name) }, { [account]: KEY });
  expect([await d.state(`compat:${name}`), auth(await d.turn())]).toEqual(["present", [`${new URL(baseUrl).origin} Bearer ${KEY}`]]);
});

test("a server added later never takes a key that waits under the old kind of name, also after a restart", async () => {
  await daemon({});
  await d.change((s) => { s.endpoints = { lab: at(NEW) }; s.models = uses("lab"); });
  expect([await d.state("compat:lab"), auth(await d.turn()), (await d.onDisk()).serverKeys]).toEqual(["missing", [], {}]);
  await d.start();
  expect([await d.state("compat:lab"), auth(await d.turn())]).toEqual(["missing", []]);
});

test("a request cannot say which address a key belongs to", async () => {
  await withLab();
  const view = await d.change((s) => { s.endpoints["lab"] = at(NEW); s["serverKeys"] = { lab: NEW }; });
  expect(view.settings).not.toHaveProperty("serverKeys");
  expect([await d.state("compat:lab"), auth(await d.turn()), (await d.onDisk()).serverKeys]).toEqual(["missing", [], { lab: OLD }]);
  await d.change((s) => { s["serverKeys"] = "nonsense"; });
  expect((await d.onDisk()).serverKeys).toEqual({ lab: OLD });
});

test("a key pasted for the address the person saw is used there, and one for another address is not stored", async () => {
  await withLab();
  await d.change((s) => { s.endpoints["lab"] = at(NEW); });
  const typed = ["typed", "not-a-real-key"].join("-");
  const send = (address: string) => d.call("POST", "/settings/key", { provider: "compat:lab", value: typed, address });
  const refused = await send(`${OLD}/v1`);
  expect([refused.status, await refused.json()]).toMatchObject([409, { error: "address_changed" }]);
  expect([await d.state("compat:lab"), d.kept("COMPAT_LAB_API_KEY")]).toEqual(["missing", KEY]);
  expect((await send(`${NEW}/v1`)).status).toBe(200);
  expect([await d.state("compat:lab"), auth(await d.turn()), d.kept("COMPAT_LAB_API_KEY")]).toEqual(["present", [`${NEW} Bearer ${typed}`], KEY]);
});

test("a file whose servers or record can't be read gives no key to anyone; a file with servers only on this Mac gets no new field", async () => {
  for (const broken of [{ serverKeys: { lab: `${OLD}/v1` } }, { serverKeys: { lab: 5 } }, { serverKeys: [] }]) {
    await daemon({ endpoints: { lab: at(OLD) }, models: uses("lab"), ...broken });
    expect([await d.state("compat:lab"), auth(await d.turn())]).toEqual(["missing", []]);
    await d.stop();
  }
  await daemon({ endpoints: { lab: { baseUrl: 5 } }, serverKeys: { lab: OLD } });
  await d.change((s) => { s.endpoints = { lab: at(OLD) }; });
  expect([await d.state("compat:lab"), (await d.onDisk()).serverKeys]).toEqual(["missing", {}]);
  await d.stop();
  await daemon({});
  await d.change((s) => { s.usage = "voice"; });
  expect("serverKeys" in (await d.onDisk())).toBe(false);
});
