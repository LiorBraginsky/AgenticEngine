import { serve } from "@agentic/kernel";

const BELOW_THE_PORTS_OF_THE_SYSTEM = 20_000;
const COUNT = 10_000;
const TRIES = 50;

const anyPort = (): number => BELOW_THE_PORTS_OF_THE_SYSTEM + Math.floor(Math.random() * COUNT);

export async function freePort(pick = anyPort): Promise<number> {
  for (let tries = 0; tries < TRIES; tries++) {
    const port = pick();
    try {
      await serve({ port, fetch: () => new Response() }).stop(true);
      return port;
    } catch (err) {
      if ((err as { code?: string }).code !== "EADDRINUSE") throw err;
    }
  }
  throw new Error("no free port");
}
