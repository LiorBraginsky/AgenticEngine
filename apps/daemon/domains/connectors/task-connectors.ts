import { createHash } from "node:crypto";
import { resultText } from "./connector-plane.js";
import { CALL_TIMEOUT_MS, shortReason, type ConnectorManager, type ConnectorTool } from "./manager.js";
import { qualifyToolName } from "./naming.js";
import type { ConnectorStore } from "./store.js";
import { chosenPolicy, type ConnectorRecord, type Policy } from "./types.js";

const CONNECT_WAIT_MS = 15_000;
const DESCRIPTION_MAX = 2048;

export interface TaskConnectorTool {
  connectorKey: string;
  connector: string;
  tool: string;
  callName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  choice: Policy | null;
  readOnly: boolean;
  destructive: boolean;
  local: boolean;
}

export type TaskConnectorCall = { sent: true; text: string; isError: boolean } | { sent: boolean; problem: string };

function printOf({ transport }: ConnectorRecord): string {
  const where = transport.type === "stdio" ? [transport.command, transport.args, transport.cwd ?? null] : [transport.url];
  return createHash("sha256").update(JSON.stringify([transport.type, ...where])).digest("hex").slice(0, 16);
}

function nameFor(rec: ConnectorRecord, tool: ConnectorTool, all: readonly ConnectorTool[]): string {
  const taken = new Set<string>();
  const sorted = all.map((t) => t.name).sort();
  for (const name of sorted) {
    const callName = qualifyToolName(rec.id, name, taken);
    if (name === tool.name) return callName;
  }
  return qualifyToolName(rec.id, tool.name, taken);
}

export class TaskConnectors {
  private readonly atStart: ReadonlyMap<string, string | undefined>;

  constructor(
    private readonly store: ConnectorStore,
    private readonly manager: ConnectorManager,
  ) {
    this.atStart = new Map(store.list().map((rec) => [rec.id, store.instanceOf(rec.id)]));
  }

  async list(signal: AbortSignal): Promise<TaskConnectorTool[]> {
    const ids = this.store.list().filter((c) => c.enabled).map((c) => c.id);
    await this.untilAborted(Promise.all(ids.map((id) => this.manager.readyWithin(id, CONNECT_WAIT_MS))), signal);
    if (signal.aborted) return [];
    return this.store.list().flatMap((rec) => {
      if (!rec.enabled || this.manager.status(rec.id).status !== "ready") return [];
      const all = this.manager.cachedTools(rec.id) ?? [];
      return all.filter((t) => t.modelVisible && chosenPolicy(rec, t.name) !== "off").map((t) => this.describe(rec, t, all));
    });
  }

  find(connectorKey: string, tool: string): TaskConnectorTool | undefined {
    const rec = this.record(connectorKey);
    if (rec?.enabled !== true) return undefined;
    const all = this.manager.cachedTools(rec.id) ?? [];
    const found = all.find((t) => t.name === tool);
    return found === undefined ? undefined : this.describe(rec, found, all);
  }

  allow(connectorKey: string, tool: string): boolean {
    const rec = this.record(connectorKey);
    return rec !== undefined && this.manager.allowTool(rec, tool);
  }

  async call(connectorKey: string, tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<TaskConnectorCall> {
    const rec = this.record(connectorKey);
    if (rec?.enabled !== true) return { sent: false, problem: "the connector was removed or turned off" };
    const ready = await this.untilAborted(this.manager.readyWithin(rec.id, CONNECT_WAIT_MS), signal);
    signal.throwIfAborted();
    if (ready !== true) return { sent: false, problem: this.manager.status(rec.id).error ?? "the connector did not connect in time" };
    const now = this.record(connectorKey);
    if (now?.enabled !== true) return { sent: false, problem: "the connector was removed or turned off" };
    if (chosenPolicy(now, tool) === "off") return { sent: false, problem: "the person turned this tool off" };
    try {
      return { sent: true, ...resultText(await this.manager.callTool(rec.id, tool, input, { timeoutMs: CALL_TIMEOUT_MS, signal })) };
    } catch (err) {
      signal.throwIfAborted();
      return { sent: true, problem: shortReason(err) };
    }
  }

  private keyOf(rec: ConnectorRecord): string {
    const instance = this.store.instanceOf(rec.id);
    const added = instance === this.atStart.get(rec.id) ? "" : `@${instance}`;
    return `${rec.id}@${printOf(rec)}${added}`;
  }

  private record(connectorKey: string): ConnectorRecord | undefined {
    return this.store.list().find((rec) => this.keyOf(rec) === connectorKey);
  }

  private describe(rec: ConnectorRecord, tool: ConnectorTool, all: readonly ConnectorTool[]): TaskConnectorTool {
    return {
      connectorKey: this.keyOf(rec),
      connector: rec.name,
      tool: tool.name,
      callName: nameFor(rec, tool, all),
      description: `[${rec.name}] ${tool.description ?? tool.title ?? tool.name}`.slice(0, DESCRIPTION_MAX),
      inputSchema: tool.inputSchema,
      choice: chosenPolicy(rec, tool.name) ?? null,
      readOnly: tool.readOnly,
      destructive: tool.destructive === true,
      local: rec.transport.type === "stdio",
    };
  }

  private async untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
    if (signal.aborted) return undefined;
    let stop = (): void => {};
    const aborted = new Promise<undefined>((resolve) => {
      stop = () => resolve(undefined);
      signal.addEventListener("abort", stop, { once: true });
    });
    try {
      return await Promise.race([work, aborted]);
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }
}
