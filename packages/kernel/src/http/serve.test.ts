import { expect, test } from "bun:test";
import { LOOPBACK_HOST, type LoopbackServeOptions, serve } from "./serve.js";

test("serve binds the loopback address and passes the caller's options through", async () => {
  const server = serve({ port: 0, idleTimeout: 30, fetch: () => new Response("ok") });
  try {
    expect(server.hostname).toBe(LOOPBACK_HOST);
    expect(server.port).toBeGreaterThan(0);
    const res = await fetch(`http://127.0.0.1:${server.port}/`);
    expect(await res.text()).toBe("ok");
  } finally {
    await server.stop(true);
  }
});

test("serve binds 127.0.0.1 even when a caller smuggles a hostname in through a cast", async () => {
  const smuggled = { hostname: "0.0.0.0", port: 0, fetch: () => new Response("ok") } as unknown as LoopbackServeOptions<undefined>;
  const server = serve(smuggled);
  try {
    expect(server.hostname).toBe("127.0.0.1");
    expect(server.url.hostname).toBe("127.0.0.1");
  } finally {
    await server.stop(true);
  }
});

test("the options type has no hostname", () => {
  const options: LoopbackServeOptions<undefined> = {
    // @ts-expect-error the kernel chooses the hostname; a caller cannot pass one
    hostname: "0.0.0.0",
    port: 0,
    fetch: () => new Response("ok"),
  };
  expect(options.port).toBe(0); // built, never served
});

test("the loopback host is 127.0.0.1", () => {
  expect(LOOPBACK_HOST).toBe("127.0.0.1");
});
