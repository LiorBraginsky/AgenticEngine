import { expect, test } from "bun:test";
import { freePort } from "./free-port.js";

const FIRST_PORT_OF_THE_SYSTEM = 32_768;

test("a free port is never one the system can give to another server", async () => {
  for (let i = 0; i < 50; i++) expect(await freePort()).toBeLessThan(FIRST_PORT_OF_THE_SYSTEM);
});

test("a port in use is passed over", async () => {
  const free = await freePort();
  const other = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  try {
    const picks = [other.port!, free];
    expect(await freePort(() => picks.shift()!)).toBe(free);
  } finally {
    await other.stop(true);
  }
});
