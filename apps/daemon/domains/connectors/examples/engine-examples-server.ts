/**
 * "Engine examples": a first-party example MCP server shipped with the daemon, run over stdio
 * with the daemon's own bun (`process.execPath <this file>`). It exists to show MCP Apps working
 * end to end in the overlay, with no install. Only the weather tool uses the network, from this
 * server process (never from an app): the keyless Open-Meteo APIs.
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
 *   - `notes`          readOnlyHint → "auto". App ui://engine-examples/notes: a card listing the
 *                      saved notes (optional `query` filters them).
 *   - `add_note`       model-visible, NOT read-only → "ask". Saves a note, then shows the card.
 *   - `delete_note`    app-only, destructive → "ask". The card's delete button.
 *                      Notes persist in `<dataDir>/examples/notes.json` (notes-store.ts).
 *   - `weather`        readOnlyHint → "auto". App ui://engine-examples/weather: current weather
 *                      and a 1–7 day forecast for a place or coordinates. This server fetches
 *                      Open-Meteo (weather.ts); the card only renders the tool result.
 *
 * The app HTML lives next to this file (apps/*.html): self-contained, inline CSS/JS only.
 */
import { z } from "zod";
import { MAX_NOTE_CHARS, MAX_NOTE_TITLE, NotesFullError, NotesStore, defaultNotesPath, type Note } from "./notes-store.js";
import { DEFAULT_WEATHER_TIMEOUT_MS, WeatherArgs, lookupWeather, weatherLabel, type FetchLike } from "./weather.js";
// Embedded as text at build time, so the compiled daemon (the packaged app's sidecar, which has
// no source tree) serves them too. bun-types declares every `*.html` import as an HTMLBundle
// (for Bun.serve); with `type: "text"` the runtime value is the file's text, hence the casts.
import focusTimerHtml from "./apps/focus-timer.html" with { type: "text" };
import checklistHtml from "./apps/checklist.html" with { type: "text" };
import notesHtml from "./apps/notes.html" with { type: "text" };
import weatherHtml from "./apps/weather.html" with { type: "text" };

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
export const NOTES_URI = "ui://engine-examples/notes";
export const WEATHER_URI = "ui://engine-examples/weather";
export const MCP_APP_MIME = "text/html;profile=mcp-app";

const APP_HTML: Record<string, string> = {
  [FOCUS_TIMER_URI]: focusTimerHtml as unknown as string, // text import, see the imports above
  [CHECKLIST_URI]: checklistHtml as unknown as string,
  [NOTES_URI]: notesHtml as unknown as string,
  [WEATHER_URI]: weatherHtml as unknown as string,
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
const NotesArgs = z.object({ query: z.string().trim().max(200).optional() });
const AddNoteArgs = z.object({
  text: z.string().trim().min(1).max(MAX_NOTE_CHARS, `A note can be at most ${MAX_NOTE_CHARS} characters.`),
  title: z.string().trim().max(MAX_NOTE_TITLE, `A title can be at most ${MAX_NOTE_TITLE} characters.`).optional(),
});
const DeleteNoteArgs = z.object({ id: z.string().uuid() });
/** How many notes the text result shows the model (the card shows them all). */
const NOTES_IN_TEXT = 50;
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
  {
    name: "notes",
    title: "Notes",
    description: "Shows the user's saved notes in a card. Give a query to show only notes that contain it.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", maxLength: 200, description: "Only notes whose title or text contains this (case-insensitive)." } },
    },
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri: NOTES_URI } },
  },
  {
    name: "add_note",
    title: "Add note",
    description: "Saves a note for the user (kept across restarts), then shows the notes card.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", maxLength: MAX_NOTE_CHARS, description: "The note." },
        title: { type: "string", maxLength: MAX_NOTE_TITLE, description: "Optional short title." },
      },
      required: ["text"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    _meta: { ui: { resourceUri: NOTES_URI } },
  },
  {
    name: "delete_note",
    title: "Delete note",
    description: "Deletes a saved note (called by the notes card).",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    _meta: { ui: { resourceUri: NOTES_URI, visibility: ["app"] } },
  },
  {
    name: "weather",
    title: "Weather",
    description: "Shows the current weather and a short forecast for a place (or latitude/longitude) in a card. Data from Open-Meteo.",
    inputSchema: {
      type: "object",
      properties: {
        place: { type: "string", maxLength: 100, description: "A place name, e.g. \"Paris\"." },
        latitude: { type: "number", minimum: -90, maximum: 90 },
        longitude: { type: "number", minimum: -180, maximum: 180 },
        days: { type: "integer", minimum: 1, maximum: 7, description: "Forecast days (default 3)." },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    _meta: { ui: { resourceUri: WEATHER_URI } },
  },
] as const;

type ToolResult = { content: Array<{ type: "text"; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

const errorResult = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

const invalid = (error: z.ZodError): ToolResult => errorResult(`Invalid arguments: ${error.issues[0]?.message ?? "invalid"}`);

export interface ExampleStateOptions {
  /** Where notes are kept. Default: `defaultNotesPath()` (from AGENTIC_DATA_DIR or HOME). */
  notesPath?: string;
  /** The fetch the weather tool uses. Default: the global fetch. Tests inject a fake. */
  fetch?: FetchLike;
  /** Per-request timeout of the weather tool, in ms. */
  weatherTimeoutMs?: number;
}

/**
 * The server's state: checklists in memory (per process; gone when the connector stops), notes on
 * disk (NotesStore), and the weather tool's fetch.
 */
export class ExampleState {
  private readonly lists = new Map<string, SavedList>();
  private readonly notes: NotesStore;
  private readonly fetchFn: FetchLike;
  private readonly weatherTimeoutMs: number;

  constructor(opts: ExampleStateOptions = {}) {
    this.notes = new NotesStore(opts.notesPath ?? defaultNotesPath());
    this.fetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
    this.weatherTimeoutMs = opts.weatherTimeoutMs ?? DEFAULT_WEATHER_TIMEOUT_MS;
  }

  async callTool(name: unknown, rawArgs: unknown): Promise<ToolResult | undefined> {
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
    if (name === "notes") {
      const a = NotesArgs.safeParse(args);
      if (!a.success) return invalid(a.error);
      return this.notesResult(a.data.query || undefined, undefined);
    }
    if (name === "add_note") {
      const a = AddNoteArgs.safeParse(args);
      if (!a.success) return invalid(a.error);
      try {
        const note = this.notes.add({ text: a.data.text, ...(a.data.title ? { title: a.data.title } : {}) });
        return this.notesResult(undefined, note.id);
      } catch (err: unknown) {
        if (err instanceof NotesFullError) return errorResult(err.message);
        throw err;
      }
    }
    if (name === "delete_note") {
      const a = DeleteNoteArgs.safeParse(args);
      if (!a.success) return invalid(a.error);
      if (!this.notes.delete(a.data.id)) return errorResult("That note no longer exists.");
      return this.notesResult(undefined, undefined, "Deleted the note");
    }
    if (name === "weather") {
      const a = WeatherArgs.safeParse(args);
      if (!a.success) return invalid(a.error);
      const out = await lookupWeather(a.data, this.fetchFn, this.weatherTimeoutMs);
      if (!out.ok) return errorResult(out.message);
      const r = out.report;
      const c = r.current;
      const days = r.daily
        .map((d) => `${d.date}: ${d.weather_code === null ? "?" : weatherLabel(d.weather_code)}, ${d.min ?? "?"}–${d.max ?? "?"}${r.units.temperature}`)
        .join("; ");
      return {
        content: [
          {
            type: "text",
            text:
              `Weather for ${r.place} is on screen. Now: ${weatherLabel(c.weather_code)}, ${c.temperature}${r.units.temperature} ` +
              `(feels like ${c.apparent_temperature}${r.units.temperature}), wind ${c.wind_speed} ${r.units.wind}, humidity ${c.humidity}%. ` +
              `Forecast: ${days}. Data: Open-Meteo.`,
          },
        ],
        structuredContent: r,
      };
    }
    return undefined;
  }

  private notesResult(query: string | undefined, addedId: string | undefined, lead?: string): ToolResult {
    const all = this.notes.list();
    const q = query?.toLowerCase();
    const shown = q === undefined ? all : all.filter((n) => n.text.toLowerCase().includes(q) || (n.title ?? "").toLowerCase().includes(q));
    const newestFirst = [...shown].reverse();
    const head =
      lead ??
      (addedId !== undefined ? "Saved the note" : q === undefined ? "The notes card is on screen" : `The notes card is on screen, filtered by "${query}"`);
    const lines = newestFirst.slice(0, NOTES_IN_TEXT).map((n: Note) => `- [${n.id}] ${n.title ? `${n.title}: ` : ""}${n.text}`);
    const more = newestFirst.length > NOTES_IN_TEXT ? `\n(${newestFirst.length - NOTES_IN_TEXT} older notes not listed; use a query.)` : "";
    return {
      content: [{ type: "text", text: `${head}. ${shown.length} of ${all.length} notes${lines.length ? ":\n" + lines.join("\n") : "."}${more}` }],
      structuredContent: { notes: newestFirst, total: all.length, ...(query !== undefined ? { query } : {}), ...(addedId !== undefined ? { added_id: addedId } : {}) },
    };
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
      state.callTool(p["name"], p["arguments"]).then(
        (result) => (result ? reply(result) : fail(-32602, `unknown tool ${String(p["name"]).slice(0, 64)}`)),
        (err: unknown) => {
          console.error("[engine-examples] tool failed:", err instanceof Error ? err.message : String(err));
          fail(-32603, "internal error");
        },
      );
      return;
    }
    case "resources/list":
      return reply({
        resources: [
          { uri: FOCUS_TIMER_URI, name: "Focus timer", mimeType: MCP_APP_MIME },
          { uri: CHECKLIST_URI, name: "Checklist", mimeType: MCP_APP_MIME },
          { uri: NOTES_URI, name: "Notes", mimeType: MCP_APP_MIME },
          { uri: WEATHER_URI, name: "Weather", mimeType: MCP_APP_MIME },
        ],
      });
    case "resources/read": {
      const uri = typeof p["uri"] === "string" ? p["uri"] : "";
      const html = exampleAppHtml(uri);
      if (html === undefined) return fail(-32002, "resource not found");
      // No csp domains: the apps need no network at all (weather data comes in the tool result), so the host's CSP stays default-src 'none'.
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
