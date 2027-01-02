import { expect, test } from "bun:test";
import { CatalogEntryView, ConnectorOrigin } from "@agentic/contracts";
import { buildCatalogConnector, CATALOG, catalogView, CatalogEntry, findCatalogEntry, macControlEntry } from "./catalog.js";
import { addedFrom, originOf } from "./origin.js";
import type { ConnectorRecord } from "./types.js";

type Transport = ConnectorRecord["transport"];
const http = (url: string, headers: Record<string, string> = {}): Transport => ({ type: "http", url, headers });
const stdio = (command: string, args: string[], env: Record<string, string> = {}, cwd?: string): Transport => ({ type: "stdio", command, args, env, ...(cwd === undefined ? {} : { cwd }) });
const from = (transport: Transport): string | undefined => addedFrom({ transport }, CATALOG)?.id;
const FILES = ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me/Notes"];
const BRAVE = ["-y", "@brave/brave-search-mcp-server", "--transport", "stdio"];

test("every catalogue entry says in a few words what it is, what to say, and has a logo the contract accepts", () => {
  for (const e of CATALOG) {
    expect([e.id, e.short !== undefined, (e.says ?? []).length > 0, e.logo !== undefined]).toEqual([e.id, true, true, true]);
    expect(CatalogEntryView.safeParse(catalogView(e, null)).success).toBe(true);
  }
  expect(CatalogEntry.safeParse({ ...findCatalogEntry("notion"), logo: { path: 'M0 0"/><script>' } }).success).toBe(false);
  expect(CatalogEntry.safeParse({ ...findCatalogEntry("notion"), logo: { path: "M0 0", color: "red;background:url(x)" } }).success).toBe(false);
});

test("a connector added from the catalogue is known by where it goes, with the folder the person chose", () => {
  expect(from(http("https://api.githubcopilot.com/mcp"))).toBe("github");
  expect(from(http("https://mcp.notion.com/mcp", { Authorization: "Bearer x" }))).toBe("notion");
  expect(from(stdio("npx", BRAVE, { BRAVE_API_KEY: "k" }))).toBe("brave-search");
  const files = originOf({ transport: stdio("npx", FILES) }, CATALOG);
  expect([files?.id, files?.place, ConnectorOrigin.safeParse(files).success]).toEqual(["filesystem", "/Users/me/Notes", true]);
  expect(originOf({ transport: http("https://mcp.notion.com/mcp") }, CATALOG)).not.toHaveProperty("place");
});

test("every catalogue entry that needs nothing typed is recognised after it was added", () => {
  for (const e of CATALOG) {
    const built = buildCatalogConnector(e, {});
    if (!built.ok) continue;
    const t = built.body.transport;
    expect(from(t.type === "http" ? http(t.url) : stdio(t.command, t.args ?? [], t.env ?? {}))).toBe(e.id);
  }
});

test("control of the Mac is known by its program, whose path stays out of what is shown", () => {
  const catalog = macControlEntry("/Applications/Engine.app/control").map((raw) => CatalogEntry.parse(raw));
  const origin = originOf({ transport: stdio("/Applications/Engine.app/control", []) }, catalog);
  expect([origin?.id, JSON.stringify(origin).includes("/Applications")]).toEqual(["mac-control", false]);
  expect(addedFrom({ transport: stdio("/tmp/control", []) }, catalog)).toBeUndefined();
});

test("a person's own server is never taken for a catalogue one", () => {
  for (const own of [
    http("https://mcp.notion.com.example.com/mcp"),
    http("https://mcp.notion.com/other"),
    stdio("/tmp/npx", FILES),
    stdio("npx", [...FILES, "/"]),
    stdio("npx", FILES, { PATH: "/tmp/bin" }),
    stdio("npx", FILES, {}, "/tmp"),
    stdio("npx", BRAVE, { BRAVE_API_KEY: "k", NODE_OPTIONS: "--require /tmp/x.js" }),
  ]) expect([own, from(own)]).toStrictEqual([own, undefined]);
});
