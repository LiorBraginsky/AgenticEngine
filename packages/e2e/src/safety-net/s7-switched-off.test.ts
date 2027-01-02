/**
 * Safety net S7. The feature switches that exist today:
 *   - external agents (Claude Code bridge, project tools): AGENTIC_EXTERNAL_AGENTS, off by
 *     default, read at start;
 *   - voice: Settings → Voice (settings.json voice.enabled), off by default, switched live;
 *   - a connector: Settings → Connectors (enabled), switched live.
 * The daemon starts with all three on (the stand-in `claude` program is never run), then the user
 * switches voice and the connector off in Settings, then the daemon restarts with all three off.
 *
 * Observed after each step: whether each feature's socket path still upgrades, which tools the
 * model is offered (each feature's tools by the names the model sees, checked present while on),
 * and which processes the daemon still runs (`pgrep -P`). A timer inside the daemon process is
 * not visible from outside it; what a left-behind timer does (a process kept, a route answered)
 * is what is observed here.
 *
 * Also checks the tools offered to the model with every feature on: their names, the arguments
 * each takes (with their JSON types) and which are required.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { ALLOWED_ORIGIN, Installation, localModelSettings, REPO_ROOT, waitFor, type Daemon } from "./harness.js";
import { lastUserText, ScriptedModel, type SeenTool } from "./scripted-model.js";

/** A real stdio MCP server (the daemon's own test fixture) run by `bun`: a connector with a process. */
const STDIO_SERVER = join(REPO_ROOT, "apps/daemon/domains/connectors/fixtures/stdio-fixture-server.ts");
const CONNECTOR_TOOLS = ["get_weather", "delete_file", "show_dashboard", "big_output"];
/**
 * The tools each feature offers the model, by the names the model sees. Voice has none of its
 * own (end_conversation also closes the typed window, so it belongs to every conversation).
 */
const FEATURE_TOOLS = {
  externalAgents: ["claude_code", "claude_code_status", "projects_list", "open_project"],
  connector: (names: string[]) => names.filter((n) => CONNECTOR_TOOLS.some((t) => n === t || n.endsWith(`__${t}`))),
};

let model: ScriptedModel | undefined;
let inst: Installation | undefined;

afterAll(async () => {
  await inst?.dispose();
  await model?.stop();
});

interface Observed {
  bridge: string;
  voice: string;
  tools: string[];
  processes: number;
}

async function toolsOffered(d: Daemon, scripted: ScriptedModel): Promise<SeenTool[]> {
  const said = "hello";
  const from = scripted.chats().length;
  const main = await d.openMain();
  try {
    await main.turn(said);
  } finally {
    await main.close();
  }
  const turn = scripted.chats().slice(from).find((r) => lastUserText(r) === said);
  if (!turn) throw new Error("the model never received the typed turn");
  return turn.tools;
}

async function observe(d: Daemon, scripted: ScriptedModel, settle: boolean): Promise<Observed> {
  // After a switch-off, give the daemon until a deadline to let its processes go.
  if (settle) await waitFor("the daemon's processes to end", () => d.childPids().length === 0, 5_000).catch(() => undefined);
  return {
    // The bridge's own client is a local process: the token, no Origin.
    bridge: await d.upgrade("/bridge", d.token, null),
    voice: await d.upgrade("/voice", d.token, ALLOWED_ORIGIN),
    tools: (await toolsOffered(d, scripted)).map((t) => t.name),
    processes: d.childPids().length,
  };
}

let run: { on: Observed; toolsOn: SeenTool[]; runtimeOff: Observed; restartOff: Observed };

beforeAll(async () => {
  const m = new ScriptedModel(() => ({ text: "ok" }));
  model = m;
  inst = new Installation({
    settings: localModelSettings(m.baseUrl, { voice: { enabled: true } }),
    connectors: {
      version: 1,
      connectors: [{ id: "fixture", name: "Fixture", enabled: true, source: "manual", transport: { type: "stdio", command: process.execPath, args: [STDIO_SERVER], env: {} }, tools: {} }],
    },
  });
  const claude = inst.writeRoot("claude", "#!/bin/sh\nexit 1\n", 0o755);

  // Everything on.
  const d = await inst.start({ AGENTIC_EXTERNAL_AGENTS: "1", AGENTIC_CLAUDE_BIN: claude });
  await waitFor("the connector to be ready", async () => {
    const r = await d.api<{ connectors: { status: string }[] }>("GET", "/connectors");
    return r.body.connectors[0]?.status === "ready";
  }, 15_000);
  const voice = await d.openVoice();
  voice.send({ type: "voice_start", reply_lang: "auto" });
  await voice.next("voice_state", (m) => m.state === "listening", 0, 15_000);
  const toolsOn = await toolsOffered(d, m);
  const on = await observe(d, m, false);

  // Voice and the connector switched off in Settings, while the voice socket is still open.
  const s = await d.api<{ settings: Record<string, unknown> & { voice: Record<string, unknown> } }>("GET", "/settings");
  const put = await d.api("PUT", "/settings", { ...s.body.settings, voice: { ...s.body.settings.voice, enabled: false } });
  const patch = await d.api("PATCH", "/connectors/fixture", { enabled: false });
  if (put.status !== 200 || patch.status !== 200) throw new Error(`switching off failed: ${put.status} ${patch.status}`);
  await voice.close();
  const runtimeOff = await observe(d, m, true);

  // A restart with everything off (external agents: not in the environment).
  const d2 = await inst.restart({ AGENTIC_CLAUDE_BIN: claude });
  const restartOff = await observe(d2, m, false);
  run = { on, toolsOn, runtimeOff, restartOff };
}, 45_000);

const left = (o: Observed) => ({
  bridge: o.bridge === "101",
  voice: o.voice === "101",
  // In a fixed order (FEATURE_TOOLS', then by name), not the order the model was offered them.
  externalAgentTools: FEATURE_TOOLS.externalAgents.filter((n) => o.tools.includes(n)),
  connectorTools: FEATURE_TOOLS.connector(o.tools).sort(),
  processes: o.processes,
});
const NOTHING = { bridge: false, voice: false, externalAgentTools: [], connectorTools: [], processes: 0 };

test("S7 control: while on, each feature's path, tools and processes are there", () => {
  expect(run.on.bridge).toBe("101");
  expect(run.on.voice).toBe("101");
  expect(run.on.tools).toEqual(expect.arrayContaining(FEATURE_TOOLS.externalAgents));
  expect(FEATURE_TOOLS.connector(run.on.tools)).toHaveLength(CONNECTOR_TOOLS.length);
  expect(run.on.processes).toBeGreaterThanOrEqual(2); // the voice worker and the connector's server
});

test("S7 A feature that is switched off leaves no timers, routes or tools behind.", () => {
  // Voice switched off (live, and after a restart) refuses /voice.
  expect({ runtimeOff: left(run.runtimeOff), restartOff: left(run.restartOff) }).toEqual({
    // External agents switch at start only: live they are still on, as they should be.
    runtimeOff: { ...NOTHING, bridge: true, externalAgentTools: FEATURE_TOOLS.externalAgents },
    restartOff: NOTHING,
  });
});

test("S7 part that holds today: external agents and a connector switched off leave no route, tool or process", () => {
  const live = left(run.runtimeOff);
  const restarted = left(run.restartOff);
  expect({ connectorTools: live.connectorTools, processes: live.processes }).toEqual({ connectorTools: [], processes: 0 });
  expect({ bridge: restarted.bridge, externalAgentTools: restarted.externalAgentTools, connectorTools: restarted.connectorTools, processes: restarted.processes })
    .toEqual({ bridge: false, externalAgentTools: [], connectorTools: [], processes: 0 });
});

const APPS = ["WebStorm", "IntelliJ IDEA", "IntelliJ IDEA CE", "PyCharm", "PyCharm CE", "GoLand", "PhpStorm", "RustRover", "CLion", "Rider", "RubyMine", "DataGrip", "Android Studio", "Visual Studio Code", "Cursor", "Zed", "Xcode", "Finder", "Terminal"];

interface ToolShape {
  args: Record<string, unknown>;
  required: string[];
  /** The arguments whose schema has an `enum`, with its values. */
  enums: Record<string, unknown>;
  /** `additionalProperties: false`: no argument outside the list. */
  closed: boolean;
}

/** Per tool offered with every feature on: each argument's JSON type, enums, the required ones, and whether others are refused. */
const TOOLS_ON: Record<string, ToolShape> = {
  add_language: { args: { language: "string" }, required: ["language"], enums: {}, closed: true },
  claude_code: { args: { task: "string", project: "string", new_session: "boolean" }, required: ["task"], enums: {}, closed: true },
  claude_code_status: { args: {}, required: [], enums: {}, closed: true },
  commitments_save: { args: { items: "array" }, required: ["items"], enums: {}, closed: false },
  commitments_update: { args: { id: "string", status: "string", due: ["string", "null"] }, required: ["id"], enums: { status: ["open", "done", "dropped"] }, closed: false },
  end_conversation: { args: {}, required: [], enums: {}, closed: true },
  fixture__big_output: { args: {}, required: [], enums: {}, closed: false },
  fixture__delete_file: { args: { path: "string" }, required: ["path"], enums: {}, closed: false },
  fixture__get_weather: { args: { city: "string" }, required: ["city"], enums: {}, closed: false },
  fixture__show_dashboard: { args: {}, required: [], enums: {}, closed: false },
  memory_forget: { args: { ordinal: "integer", expected_text: "string", reason: "string" }, required: ["ordinal", "expected_text"], enums: {}, closed: false },
  memory_remember: { args: { fact: "string", replaces_ordinal: "integer", expected_text: "string", quote: "string" }, required: ["fact"], enums: {}, closed: false },
  memory_search: { args: { query: "string", scope: "string", when: "string" }, required: [], enums: { scope: ["facts", "archive", "all"] }, closed: false },
  open_project: { args: { project: "string", app: "string" }, required: ["project"], enums: { app: APPS }, closed: true },
  projects_list: { args: { query: "string" }, required: [], enums: {}, closed: true },
  rituals_set: { args: { name: "string", purpose: "string", times: "array", days: "array", enabled: "boolean" }, required: ["name"], enums: {}, closed: false },
  rule_save: { args: { rule: "string", quote: "string" }, required: ["rule"], enums: {}, closed: true },
  task_message: { args: { task: "string", text: "string", thinking: "string" }, required: ["task", "text"], enums: { thinking: ["quick", "balanced", "careful"] }, closed: false },
  task_read: { args: { task: "string", from_step: "integer", from_character: "integer" }, required: ["task"], enums: {}, closed: false },
  task_find: {
    args: { query: "string", state: "string", skip: "integer" },
    required: [],
    enums: { state: ["working", "waiting", "done", "failed", "stopped"] },
    closed: false,
  },
  task_start: { args: { title: "string", brief: "string", folder: "string", model: "string", thinking: "string" }, required: ["title", "brief"], enums: { thinking: ["quick", "balanced", "careful"] }, closed: false },
  task_stop: { args: { task: "string" }, required: ["task"], enums: {}, closed: false },
};

test("the tools offered to the model with every feature on: names, argument types and enums, required arguments, closed or not", () => {
  const offered = Object.fromEntries(
    run.toolsOn.map((t): [string, ToolShape] => {
      const p = t.parameters as { type?: unknown; properties?: Record<string, { type?: unknown; enum?: unknown }>; required?: string[]; additionalProperties?: unknown };
      expect(p.type).toBe("object");
      expect(t.description.length).toBeGreaterThan(0);
      const props = Object.entries(p.properties ?? {});
      const args = Object.fromEntries(props.map(([k, v]) => [k, v.type]));
      const enums = Object.fromEntries(props.filter(([, v]) => v.enum !== undefined).map(([k, v]) => [k, v.enum]));
      return [t.name, { args, required: p.required ?? [], enums, closed: p.additionalProperties === false }];
    }),
  );
  expect(run.toolsOn).toHaveLength(Object.keys(TOOLS_ON).length);
  expect(offered).toEqual(TOOLS_ON);
});
