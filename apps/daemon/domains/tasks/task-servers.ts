import { background, serve } from "@agentic/kernel";

const LOOK_EVERY_MS = 100;
const LOOK_TIMEOUT_MS = 1_000;
const PORT_TRIES = 5;

interface TaskServer {
  port: number;
  stop: () => Promise<unknown>;
}

export class TaskServers {
  private readonly running = new Map<string, TaskServer>();

  portOf(taskId: string): number | undefined {
    return this.running.get(taskId)?.port;
  }

  add(taskId: string, server: TaskServer, ended: Promise<unknown>): void {
    this.running.set(taskId, server);
    const forget = (): void => {
      if (this.running.get(taskId) === server) this.running.delete(taskId);
    };
    background(ended.finally(forget), "tasks");
  }

  async stop(taskId: string): Promise<void> {
    await this.running.get(taskId)?.stop();
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.running.values()].map((server) => server.stop()));
  }
}

async function unusedPort(): Promise<number> {
  const holder = serve({ port: 0, fetch: () => new Response(null) });
  const { port } = holder;
  await holder.stop(true);
  if (port === undefined) throw new Error("no free port");
  return port;
}

export async function freePort(pick = unusedPort): Promise<number | undefined> {
  for (let tries = 0; tries < PORT_TRIES; tries++) {
    const port = await pick();
    if (!(await somethingAnswers(port))) return port;
  }
  return undefined;
}

async function answers(host: string, port: number): Promise<boolean> {
  try {
    await fetch(`http://${host}:${port}/`, { redirect: "manual", signal: AbortSignal.timeout(LOOK_TIMEOUT_MS) });
    return true;
  } catch (err) {
    return (err as { name?: string }).name === "TimeoutError";
  }
}

const somethingAnswers = async (port: number): Promise<boolean> => (await Promise.all(["127.0.0.1", "[::1]"].map((host) => answers(host, port)))).includes(true);

export async function untilAnswers(port: number, goOn: () => boolean): Promise<boolean> {
  while (goOn()) {
    if (await somethingAnswers(port)) return goOn();
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
  }
  return false;
}
