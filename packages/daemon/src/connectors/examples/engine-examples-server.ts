/**
 * "Engine examples": a first-party example MCP server shipped with the daemon, run over stdio
 * with the daemon's own bun (`process.execPath <this file>`). It exists to show MCP Apps working
 * end to end in the overlay, with no install and no network.
 *
 * Same approach as fixtures/stdio-fixture-server.ts: newline-delimited JSON-RPC by hand, just
 * enough of the protocol (initialize, ping, tools/list, tools/call, resources/list,
 * resources/read). Tool arguments come from a model or an app: untrusted, zod-parsed.
 *
 * Tools:
 *   - `focus_timer`    readOnlyHint → "auto". App ui://engine-examples/focus-timer: a focus
 *                      (Pomodoro) timer card with start / pause / reset.
 *   - `checklist`      readOnlyHint → "auto". App ui://engine-examples/checklist: a checklist
 *                      card the user can tick. Reads a saved list when given its `list_id`.
 *   - `save_checklist` app-only (`_meta.ui.visibility: ["app"]`, never offered to the model).
 *                      Stores the ticked state in this process's memory. It changes server
 *                      state, so it is honestly NOT read-only: its default policy is "ask" and
 *                      the user allows it in Settings → Connectors (or approves it).
 *
 * The app HTML lives next to this file (apps/*.html): self-contained, inline CSS/JS only.
 */
import { z } from "zod";
// Embedded as text at build time, so the compiled daemon (the packaged app's sidecar, which has
// no source tree) serves them too. bun-types declares every `*.html` import as an HTMLBundle
// (for Bun.serve); with `type: "text"` the runtime value is the file's text, hence the casts.
import focusTimerHtml from "./apps/focus-timer.html" with { type: "text" };
import checklistHtml from "./apps/checklist.html" with { type: "text" };

/** Absolute path of this script, for spawning it with `bun`. */
export const ENGINE_EXAMPLES_SERVER_PATH = import.meta.path;
/** Argument that makes the compiled daemon run this server instead of the daemon (index.ts). */
export const ENGINE_EXAMPLES_FLAG = "--engine-examples-server";

/** True when `path` is inside a `bun build --compile` executable (no file on disk to run). */
export function isCompiledModulePath(path: string): boolean {
  return path.startsWith("/$bunfs/") || path.startsWith("B:/~BUN/") || path.startsWith("B:\\~BUN\\");
}

/** Args for `process.execPath` that start this server: `bun <this file>` from source; the
 *  compiled daemon re-runs itself with ENGINE_EXAMPLES_FLAG. */
export function engineExamplesArgs(selfPath: string = ENGINE_EXAMPLES_SERVER_PATH): string[] {
  return isCompiledModulePath(selfPath) ? [ENGINE_EXAMPLES_FLAG] : [selfPath];
}
export const FOCUS_TIMER_URI = "ui://engine-examples/focus-timer";
export const CHECKLIST_URI = "ui://engine-examples/checklist";
export const MCP_APP_MIME = "text/html;profile=mcp-app";

const APP_HTML: Record<string, string> = {
  [FOCUS_TIMER_URI]: focusTimerHtml as unknown as string, // text import, see the imports above
  [CHECKLIST_URI]: checklistHtml as unknown as string,
};

/** The app HTML for a ui:// URI, or undefined. */
export function exampleAppHtml(uri: string): string | undefined {
  return Object.hasOwn(APP_HTML, uri) ? APP_HTML[uri] : undefined;
}

const MAX_ITEMS = 50;
const MAX_LISTS = 100;
const LIST_ID_RE = /^[a-z0-9-]{1,64}$/;

const FocusTimerArgs = z.object({
  minutes: z.number().int().min(1).max(180).optional(),
  label: z.string().trim().max(80).optional(),
});
const ChecklistArgs = z.object({
  title: z.string().trim().max(120).optional(),
  items: z.array(z.string().trim().min(1).max(200)).max(MAX_ITEMS).optional(),
  list_id: z.string().regex(LIST_ID_RE).optional(),
});
const ChecklistItem = z.object({ text: z.string().trim().min(1).max(200), done: z.boolean() });
const SaveChecklistArgs = z.object({
  list_id: z.string().regex(LIST_ID_RE),
  title: z.string().trim().max(120).optional(),
  items: z.array(ChecklistItem).max(MAX_ITEMS),
});
type SavedList = { title: string; items: Array<z.infer<typeof ChecklistItem>> };

export const EXAMPLE_TOOLS = [
  {
    name: "focus_timer",
    title: "Focus timer",
    description: "Shows a focus (Pomodoro) timer card the user can start, pause and reset. Use when the user wants to focus or time a task.",
    inputSchema: {
      type: "object",
      properties: {
        minutes: { type: "integer", minimum: 1, maximum: 180, description: "Length of the session in minutes (default 25)." },
        label: { type: "string", maxLength: 80, description: "What the user is focusing on." },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: FOCUS_TIMER_URI } },
  },
  {
    name: "checklist",
    title: "Checklist",
    description: "Shows a checklist card the user can tick off. Give the items, or a list_id to show a saved checklist.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", maxLength: 120 },
        items: { type: "array", items: { type: "string", maxLength: 200 }, maxItems: MAX_ITEMS },
        list_id: { type: "string", description: "Id of a checklist saved earlier." },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: CHECKLIST_URI } },
  },
  {
    name: "save_checklist",
    title: "Save checklist",
    description: "Saves which checklist items are done (called by the checklist card).",
    inputSchema: {
      type: "object",
      properties: {
        list_id: { type: "string" },
        title: { type: "string", maxLength: 120 },
        items: {
          type: "array",
          maxItems: MAX_ITEMS,
          items: { type: "object", properties: { text: { type: "string" }, done: { type: "boolean" } }, required: ["text", "done"] },
        },
      },
      required: ["list_id", "items"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    _meta: { ui: { resourceUri: CHECKLIST_URI, visibility: ["app"] } },
  },
] as const;

type ToolResult = { content: Array<{ type: "text"; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

const errorResult = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

/** In-memory checklist store (per server process; gone when the connector stops). */
export class ExampleState {
  private readonly lists = new Map<string, SavedList>();

  callTool(name: unknown, rawArgs: unknown): ToolResult | undefined {
    const args = rawArgs ?? {};
    if (name === "focus_timer") {
      const a = FocusTimerArgs.safeParse(args);
      if (!a.success) return errorResult(`Invalid arguments: ${a.error.issues[0]?.message ?? "invalid"}`);
      const minutes = a.data.minutes ?? 25;
      const label = a.data.label && a.data.label.length > 0 ? a.data.label : "Focus";
      return {
        content: [{ type: "text", text: `A ${minutes}-minute focus timer ("${label}") is on screen. The user starts it.` }],
        structuredContent: { minutes, label },
      };
    }
    if (name === "checklist") {
      const a = ChecklistArgs.safeParse(args);
      if (!a.success) return errorResult(`Invalid arguments: ${a.error.issues[0]?.message ?? "invalid"}`);
      if (a.data.list_id !== undefined) {
        const saved = this.lists.get(a.data.list_id);
        if (!saved) return errorResult(`No saved checklist with id ${a.data.list_id}.`);
        return this.checklistResult(a.data.list_id, saved, "Showing the saved checklist");
      }
      const items = a.data.items ?? [];
      if (items.length === 0) return errorResult("Give at least one item.");
      const list: SavedList = { title: a.data.title || "Checklist", items: items.map((text) => ({ text, done: false })) };
      return this.checklistResult(crypto.randomUUID(), list, "A checklist is on screen");
    }
    if (name === "save_checklist") {
      const a = SaveChecklistArgs.safeParse(args);
      if (!a.success) return errorResult(`Invalid arguments: ${a.error.issues[0]?.message ?? "invalid"}`);
      if (!this.lists.has(a.data.list_id) && this.lists.size >= MAX_LISTS) {
        const oldest = this.lists.keys().next().value;
        if (oldest !== undefined) this.lists.delete(oldest);
      }
      const saved: SavedList = { title: a.data.title || "Checklist", items: a.data.items };
      this.lists.delete(a.data.list_id); // re-insert: Map order = recency for the eviction above
      this.lists.set(a.data.list_id, saved);
      const done = saved.items.filter((i) => i.done).length;
      return {
        content: [{ type: "text", text: `Saved: ${done} of ${saved.items.length} done.` }],
        structuredContent: { list_id: a.data.list_id, done, total: saved.items.length },
      };
    }
    return undefined;
  }

  private checklistResult(listId: string, list: SavedList, lead: string): ToolResult {
    const done = list.items.filter((i) => i.done).length;
    return {
      content: [{ type: "text", text: `${lead}: "${list.title}", ${done} of ${list.items.length} done (list_id ${listId}).` }],
      structuredContent: { list_id: listId, title: list.title, items: list.items },
    };
  }
}

interface RpcRequest {
  jsonrpc: "2.0";
  id?: number | string;
  method: string;
  params?: Record<string, unknown>;
}

function handle(state: ExampleState, req: RpcRequest, send: (msg: unknown) => void): void {
  if (req.id === undefined) return; // notifications: nothing to do
  const id = req.id;
  const reply = (result: unknown) => send({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => send({ jsonrpc: "2.0", id, error: { code, message } });
  const p = req.params ?? {};
  switch (req.method) {
    case "initialize":
      return reply({
        protocolVersion: typeof p["protocolVersion"] === "string" ? p["protocolVersion"] : "2025-06-18",
        capabilities: { tools: { listChanged: false }, resources: {} },
        serverInfo: { name: "engine-examples", version: "1.0.0" },
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: EXAMPLE_TOOLS });
    case "tools/call": {
      const result = state.callTool(p["name"], p["arguments"]);
      return result ? reply(result) : fail(-32602, `unknown tool ${String(p["name"]).slice(0, 64)}`);
    }
    case "resources/list":
      return reply({
        resources: [
          { uri: FOCUS_TIMER_URI, name: "Focus timer", mimeType: MCP_APP_MIME },
          { uri: CHECKLIST_URI, name: "Checklist", mimeType: MCP_APP_MIME },
        ],
      });
    case "resources/read": {
      const uri = typeof p["uri"] === "string" ? p["uri"] : "";
      const html = exampleAppHtml(uri);
      if (html === undefined) return fail(-32002, "resource not found");
      // No csp domains: the apps need no network at all, so the host's CSP stays default-src 'none'.
      return reply({ contents: [{ uri, mimeType: MCP_APP_MIME, text: html, _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] } } } }] });
    }
    default:
      return fail(-32601, `method not found: ${req.method.slice(0, 64)}`);
  }
}

if (import.meta.main) runEngineExamplesServer();

/** Serve newline-delimited JSON-RPC on stdin/stdout until stdin ends. */
export function runEngineExamplesServer(): void {
  const state = new ExampleState();
  const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + "\n");
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buf += chunk;
    if (buf.length > 4 * 1024 * 1024) buf = ""; // a runaway line: drop it rather than grow forever
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) {
        try {
          const msg = JSON.parse(line) as unknown;
          if (msg && typeof msg === "object" && typeof (msg as RpcRequest).method === "string") handle(state, msg as RpcRequest, send);
        } catch {
          // malformed line: ignore
        }
      }
      nl = buf.indexOf("\n");
    }
  });
  process.stdin.on("end", () => process.exit(0));
}
