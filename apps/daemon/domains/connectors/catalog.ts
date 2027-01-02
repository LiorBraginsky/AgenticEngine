import { ACTION_SUMMARY_MAX, ConnectorLogo, type CatalogEntryView as CatalogEntryReply } from "@agentic/contracts";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { hostEnv, hostExecPath, isDirectory, pathExists } from "@agentic/kernel";
import { parseBaseUrl } from "../models/index.js";
import { LOGOS } from "./catalog-logos.js";
import { engineExamplesArgs } from "./examples/engine-examples-server.js";
import { AddConnectorBody, CONNECTOR_ID_RE, type ConnectorRecord, ENV_NAME_RE, HEADER_NAME_RE, NON_SECRET_ENV } from "./types.js";
import { zod3Issues } from "./zod3-compat.js";

export const CATALOG_FIELD_RE = /^[A-Z][A-Z0-9_]{0,31}$/;
export const PLACEHOLDER_ARG_RE = /^\{\{([A-Z][A-Z0-9_]{0,31})\}\}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const MAX_VALUE = 4096;
const MAX_SECRET = 16384;

export const CATALOG_CATEGORIES = ["developer", "productivity", "knowledge", "payments", "files", "search", "utilities", "examples"] as const;

const CatalogParam = z
  .object({
    name: z.string().regex(CATALOG_FIELD_RE),
    label: z.string().min(1).max(80),
    kind: z.literal("directory"),
    help: z.string().max(200).optional(),
  })
  .strict();

const CatalogSecret = z
  .object({
    name: z.string().regex(CATALOG_FIELD_RE),
    label: z.string().min(1).max(80),
    optional: z.boolean(),
    target: z.discriminatedUnion("type", [
      z.object({ type: z.literal("env"), env: z.string().regex(ENV_NAME_RE) }).strict(),
      z.object({ type: z.literal("header"), header: z.string().regex(HEADER_NAME_RE), prefix: z.string().max(32) }).strict(),
    ]),
    help_url: z.string().url().startsWith("https://").optional(),
  })
  .strict();

const CatalogAuth = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }).strict(),
  z.object({ type: z.literal("oauth") }).strict(),
  z.object({ type: z.literal("api-key"), secrets: z.array(CatalogSecret).min(1).max(4) }).strict(),
]);

const CatalogTransport = z.discriminatedUnion("type", [
  z.object({ type: z.literal("http"), url: z.string().min(1).max(4096) }).strict(),
  z
    .object({
      type: z.literal("stdio"),
      command: z.string().min(1).max(4096),
      args: z.array(z.string().max(4096)).max(64),
      env: z.record(z.string().regex(ENV_NAME_RE), z.string().max(4096)).optional(),
      display: z.object({ command: z.string().min(1).max(200), args: z.array(z.string().max(200)).max(8) }).strict().optional(),
    })
    .strict(),
]);

const CardWords = z.object({ ask: z.string().min(1).max(120), note: z.string().min(1).max(300) }).strict();
export type CardWords = z.infer<typeof CardWords>;

export const CatalogEntry = z
  .object({
    id: z.string().regex(CONNECTOR_ID_RE),
    name: z.string().min(1).max(100),
    description: z.string().min(1).max(200),
    short: z.string().min(1).max(40).optional(),
    says: z.array(z.string().min(1).max(60)).max(3).optional(),
    logo: z.custom<ConnectorLogo>((raw) => ConnectorLogo.strict().safeParse(raw).success, "is not a logo").optional(),
    category: z.enum(CATALOG_CATEGORIES),
    transport: CatalogTransport,
    params: z.array(CatalogParam).max(4),
    auth: CatalogAuth,
    docs_url: z.string().url().startsWith("https://"),
    whole_work: CardWords.optional(),
    did: z.record(z.string().min(1).max(ACTION_SUMMARY_MAX)).optional(),
    offer: CardWords.extend({ when: z.string().min(1).max(600) }).optional(),
  })
  .strict()
  .superRefine((e, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${e.id}: ${message}` });
    const declared = new Set(e.params.map((p) => p.name));
    const secrets = e.auth.type === "api-key" ? e.auth.secrets : [];
    const names = [...e.params.map((p) => p.name), ...secrets.map((s) => s.name)];
    if (new Set(names).size !== names.length) issue("param and secret names must be unique");
    if (e.transport.type === "http") {
      if (!parseBaseUrl(e.transport.url).ok) issue("url must be https:// with no query");
      if (e.params.length > 0) issue("http entries take no params");
      if (secrets.some((s) => s.target.type !== "header")) issue("http secrets go in headers");
    } else {
      if (e.auth.type === "oauth") issue("oauth needs an http transport");
      if (secrets.some((s) => s.target.type !== "env")) issue("stdio secrets go in env");
      if (secrets.some((s) => s.target.type === "env" && NON_SECRET_ENV.has(s.target.env))) issue("a secret env name is on the non-secret list");
      const used = new Set<string>();
      for (const a of e.transport.args) {
        const m = a.match(PLACEHOLDER_ARG_RE);
        if (m) {
          if (!declared.has(m[1]!)) issue(`placeholder ${m[1]} is not declared`);
          used.add(m[1]!);
        } else if (a.includes("{{")) issue("a placeholder must be a whole argument");
      }
      for (const p of declared) if (!used.has(p)) issue(`param ${p} is not used`);
    }
  });
export type CatalogEntry = z.infer<typeof CatalogEntry>;

const Catalog = z.array(CatalogEntry).superRefine((entries, ctx) => {
  const ids = entries.map((e) => e.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "catalog ids must be unique" });
  const names = entries.map((e) => e.name);
  if (new Set(names).size !== names.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "catalog names must be unique" });
});

const NPX = "npx";
const UVX = "uvx";

export function macControlEntry(program: string | undefined): unknown[] {
  if (!program) return [];
  return [
    {
      id: "mac-control",
      name: "Control this Mac",
      description: "Lets Engine switch windows, press, type and scroll in your apps. What you ask for, it does and sends at once. It asks before it pays or deletes, and before anything you did not ask for.",
      short: "Apps and windows on this Mac",
      says: ["Open my notes and add a line", "Close this window"],
      logo: LOGOS["mac-control"],
      category: "utilities",
      transport: { type: "stdio", command: program, args: [], display: { command: "Engine Control (built in)", args: [] } },
      params: [],
      auth: { type: "none" },
      docs_url: "https://support.apple.com/guide/mac-help/allow-accessibility-apps-to-access-your-mac-mh43185/mac",
      whole_work: { ask: "Let Engine control this Mac?", note: "Until you finish. It still asks before it pays or deletes, and before it sends what you did not ask for." },
      did: {
        list_windows: "Looked at the open windows",
        read_window: "Read the window in front",
        switch_to: "Switched to a window",
        close_window: "Closed a window",
        open_app: "Opened an app",
        press: "Pressed a button",
        press_final: "Pressed a button",
        press_enter: "Pressed Enter",
        press_enter_final: "Pressed Enter",
        type_text: "Typed text",
        scroll: "Scrolled",
        do_steps: "Did several steps",
      },
      offer: {
        ask: "Turn on Control this Mac?",
        note: "Engine will open apps, press, type and send for you when you ask. It still asks before it pays or deletes. Turn it off any time in Settings → Connectors.",
        when: "the user asks you to do something in their apps or on their screen (open or close an app or a window, switch, press, type, scroll, send), or asks you to turn on control of the Mac",
      },
    },
  ];
}

export function entryOf(record: ConnectorRecord, catalog: readonly CatalogEntry[]): CatalogEntry | undefined {
  const { transport } = record;
  if (transport.type !== "stdio") return undefined;
  return catalog.find((e) => e.transport.type === "stdio" && e.transport.display !== undefined && e.transport.command === transport.command);
}

export const RAW_CATALOG: unknown[] = [
  ...macControlEntry(hostEnv()["AGENTIC_MAC_CONTROL"]),
  // Token, not OAuth: no registration_endpoint in https://github.com/.well-known/oauth-authorization-server/login/oauth
  {
    id: "github",
    name: "GitHub",
    description: "Repositories, issues, pull requests and code search on GitHub.",
    short: "Repositories, issues and code",
    says: ["What changed in my repository this week?", "Open an issue about the broken link"],
    logo: LOGOS.github,
    category: "developer",
    transport: { type: "http", url: "https://api.githubcopilot.com/mcp/" },
    params: [],
    auth: {
      type: "api-key",
      secrets: [
        {
          name: "GITHUB_TOKEN",
          label: "GitHub personal access token",
          optional: false,
          target: { type: "header", header: "Authorization", prefix: "Bearer " },
          help_url: "https://github.com/settings/personal-access-tokens/new",
        },
      ],
    },
    docs_url: "https://docs.github.com/en/copilot/how-tos/provide-context/use-mcp-in-your-ide/set-up-the-github-mcp-server",
  },
  {
    id: "notion",
    name: "Notion",
    description: "Search, read and edit pages and databases in your Notion workspace.",
    short: "Pages and databases",
    says: ["Find my notes about the trip", "Add this to my reading list"],
    logo: LOGOS.notion,
    category: "productivity",
    transport: { type: "http", url: "https://mcp.notion.com/mcp" },
    params: [],
    auth: { type: "oauth" },
    docs_url: "https://developers.notion.com/guides/mcp/get-started-with-mcp",
  },
  {
    id: "linear",
    name: "Linear",
    description: "Find, create and update Linear issues, projects and comments.",
    short: "Issues and projects",
    says: ["What is on my list today?", "Move this issue to done"],
    logo: LOGOS.linear,
    category: "productivity",
    transport: { type: "http", url: "https://mcp.linear.app/mcp" },
    params: [],
    auth: { type: "oauth" },
    docs_url: "https://linear.app/docs/mcp",
  },
  {
    id: "atlassian",
    name: "Atlassian (Jira & Confluence)",
    description: "Search and update Jira issues and Confluence pages through Atlassian's Rovo MCP server.",
    short: "Issues and pages",
    says: ["Which issues are waiting for me?", "Find the page about the release"],
    logo: LOGOS.atlassian,
    category: "productivity",
    transport: { type: "http", url: "https://mcp.atlassian.com/v2/mcp" },
    params: [],
    auth: { type: "oauth" },
    docs_url: "https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/",
  },
  {
    id: "sentry",
    name: "Sentry",
    description: "Look up Sentry errors, issues and releases while you debug.",
    short: "Errors and releases",
    says: ["What broke after the last release?"],
    logo: LOGOS.sentry,
    category: "developer",
    transport: { type: "http", url: "https://mcp.sentry.dev/mcp" },
    params: [],
    auth: { type: "oauth" },
    docs_url: "https://docs.sentry.io/product/sentry-mcp/",
  },
  {
    id: "stripe",
    name: "Stripe",
    description: "Query your Stripe account and search Stripe's documentation.",
    short: "Payments and customers",
    says: ["How many payments came in yesterday?"],
    logo: LOGOS.stripe,
    category: "payments",
    transport: { type: "http", url: "https://mcp.stripe.com" },
    params: [],
    auth: { type: "oauth" },
    docs_url: "https://docs.stripe.com/mcp",
  },
  // Token, not OAuth: OAuth needs "?login", which the URL rule refuses: https://huggingface.co/docs/hub/en/hf-mcp-server
  {
    id: "hugging-face",
    name: "Hugging Face",
    description: "Search models, datasets, Spaces and papers on the Hugging Face Hub.",
    short: "Models, datasets and papers",
    says: ["Find a small speech model"],
    logo: LOGOS["hugging-face"],
    category: "knowledge",
    transport: { type: "http", url: "https://huggingface.co/mcp" },
    params: [],
    auth: {
      type: "api-key",
      secrets: [
        {
          name: "HF_TOKEN",
          label: "Hugging Face token (optional)",
          optional: true,
          target: { type: "header", header: "Authorization", prefix: "Bearer " },
          help_url: "https://huggingface.co/settings/tokens",
        },
      ],
    },
    docs_url: "https://huggingface.co/docs/hub/en/hf-mcp-server",
  },
  {
    id: "cloudflare-docs",
    name: "Cloudflare Docs",
    description: "Search Cloudflare's developer documentation.",
    short: "Developer documentation",
    says: ["How do I set up a tunnel?"],
    logo: LOGOS["cloudflare-docs"],
    category: "knowledge",
    transport: { type: "http", url: "https://docs.mcp.cloudflare.com/mcp" },
    params: [],
    auth: { type: "none" },
    docs_url: "https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/",
  },
  {
    id: "filesystem",
    name: "Files (one folder)",
    description: "Read, search and edit files inside one folder you choose. Nothing outside it.",
    short: "One folder on this Mac",
    says: ["Find the contract from March", "Put these notes in a file"],
    logo: LOGOS.filesystem,
    category: "files",
    transport: { type: "stdio", command: NPX, args: ["-y", "@modelcontextprotocol/server-filesystem", "{{FOLDER}}"] },
    params: [{ name: "FOLDER", label: "Folder", kind: "directory", help: "Absolute path, e.g. /Users/you/Documents/notes" }],
    auth: { type: "none" },
    docs_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem",
  },
  {
    id: "knowledge-graph",
    name: "Knowledge graph",
    description: "The reference MCP memory server: a separate local knowledge graph. It never sees the Engine's own memory.",
    short: "Its own notes, apart from Memory",
    says: ["Write down how these people are related"],
    logo: LOGOS["knowledge-graph"],
    category: "utilities",
    transport: { type: "stdio", command: NPX, args: ["-y", "@modelcontextprotocol/server-memory"] },
    params: [],
    auth: { type: "none" },
    docs_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/memory",
  },
  {
    id: "sequential-thinking",
    name: "Sequential thinking",
    description: "A step-by-step scratchpad tool for working through hard problems.",
    short: "Takes a problem step by step",
    says: ["Think this plan through step by step"],
    logo: LOGOS["sequential-thinking"],
    category: "utilities",
    transport: { type: "stdio", command: NPX, args: ["-y", "@modelcontextprotocol/server-sequential-thinking"] },
    params: [],
    auth: { type: "none" },
    docs_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking",
  },
  {
    id: "fetch",
    name: "Web fetch",
    description: "Fetch a web page and turn it into Markdown. Needs uv installed.",
    short: "Reads a page you name",
    says: ["Read this article and tell me the main point"],
    logo: LOGOS.fetch,
    category: "utilities",
    transport: { type: "stdio", command: UVX, args: ["mcp-server-fetch"] },
    params: [],
    auth: { type: "none" },
    docs_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/fetch",
  },
  {
    id: "time",
    name: "Time",
    description: "Current time and time-zone conversions. Needs uv installed.",
    short: "Time zones",
    says: ["What time is it in Tokyo?"],
    logo: LOGOS.time,
    category: "utilities",
    transport: { type: "stdio", command: UVX, args: ["mcp-server-time"] },
    params: [],
    auth: { type: "none" },
    docs_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/time",
  },
  {
    id: "git",
    name: "Git (one repository)",
    description: "Read history, diffs and status of one local Git repository. Needs uv installed.",
    short: "One repository on this Mac",
    says: ["What did I change yesterday?"],
    logo: LOGOS.git,
    category: "developer",
    transport: { type: "stdio", command: UVX, args: ["mcp-server-git", "--repository", "{{REPOSITORY}}"] },
    params: [{ name: "REPOSITORY", label: "Repository folder", kind: "directory", help: "Absolute path of a folder that is a Git repository" }],
    auth: { type: "none" },
    docs_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/git",
  },
  {
    id: "brave-search",
    name: "Brave Search",
    description: "Web and news search through the Brave Search API.",
    short: "Web and news",
    says: ["What is new about the train strike?"],
    logo: LOGOS["brave-search"],
    category: "search",
    transport: { type: "stdio", command: NPX, args: ["-y", "@brave/brave-search-mcp-server", "--transport", "stdio"] },
    params: [],
    auth: {
      type: "api-key",
      secrets: [
        {
          name: "BRAVE_API_KEY",
          label: "Brave Search API key",
          optional: false,
          target: { type: "env", env: "BRAVE_API_KEY" },
          help_url: "https://brave.com/search/api/",
        },
      ],
    },
    docs_url: "https://github.com/brave/brave-search-mcp-server",
  },
  {
    id: "engine-examples",
    name: "Engine examples",
    description: "Example widgets that run in the overlay: a focus timer, a checklist, notes that are kept across restarts, and the weather (from Open-Meteo).",
    short: "A timer, a list, notes, weather",
    says: ["Start a timer for ten minutes"],
    logo: LOGOS["engine-examples"],
    category: "examples",
    transport: {
      type: "stdio",
      command: hostExecPath(),
      args: engineExamplesArgs(),
      display: { command: "bun (built in)", args: ["engine-examples"] },
    },
    params: [],
    auth: { type: "none" },
    docs_url: "https://modelcontextprotocol.io/docs/extensions/apps",
  },
];

export const CATALOG: readonly CatalogEntry[] = Object.freeze(Catalog.parse(RAW_CATALOG));

export function findCatalogEntry(id: string): CatalogEntry | undefined {
  return CATALOG.find((e) => e.id === id);
}

export interface CatalogEntryView extends Omit<CatalogEntryReply, "category"> {
  category: CatalogEntry["category"];
}

export function catalogView(entry: CatalogEntry, addedId: string | null): CatalogEntryView {
  const t = entry.transport;
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    ...(entry.short !== undefined ? { short: entry.short } : {}),
    ...(entry.says !== undefined ? { says: [...entry.says] } : {}),
    ...(entry.logo !== undefined ? { logo: entry.logo } : {}),
    category: entry.category,
    transport:
      t.type === "http"
        ? { type: "http", url: t.url }
        : { type: "stdio", command: t.display?.command ?? t.command, args: [...(t.display?.args ?? t.args)] },
    params: entry.params.map((p) => ({ ...p })),
    auth:
      entry.auth.type === "api-key"
        ? {
            type: "api-key",
            secrets: entry.auth.secrets.map((s) => ({
              name: s.name,
              label: s.label,
              optional: s.optional,
              ...(s.help_url !== undefined ? { help_url: s.help_url } : {}),
            })),
          }
        : { type: entry.auth.type },
    docs_url: entry.docs_url,
    added_id: addedId,
  };
}

export const CatalogAddBody = z
  .object({
    params: z.record(z.string().regex(CATALOG_FIELD_RE), z.string().max(MAX_VALUE)).optional(),
    secrets: z.record(z.string().regex(CATALOG_FIELD_RE), z.string().max(MAX_SECRET)).optional(),
  })
  .strict();
export type CatalogAddBody = z.infer<typeof CatalogAddBody>;

export function checkDirectory(raw: string): { ok: true; path: string } | { ok: false; message: string } {
  const v = raw.trim();
  if (v.length === 0) return { ok: false, message: "is empty" };
  if (CONTROL_RE.test(v)) return { ok: false, message: "contains control characters" };
  if (!isAbsolute(v)) return { ok: false, message: "must be an absolute path (starting with /)" };
  const path = resolve(v);
  try {
    if (!pathExists(path) || !isDirectory(path)) return { ok: false, message: "is not an existing folder" };
  } catch {
    return { ok: false, message: "is not an existing folder" };
  }
  return { ok: true, path };
}

export function buildCatalogConnector(
  entry: CatalogEntry,
  input: CatalogAddBody,
): { ok: true; body: AddConnectorBody } | { ok: false; message: string } {
  const params = input.params ?? {};
  const secretsIn = input.secrets ?? {};
  const declaredSecrets = entry.auth.type === "api-key" ? entry.auth.secrets : [];

  for (const k of Object.keys(params)) {
    if (!entry.params.some((p) => p.name === k)) return { ok: false, message: `unknown param ${k}` };
  }
  for (const k of Object.keys(secretsIn)) {
    if (!declaredSecrets.some((s) => s.name === k)) return { ok: false, message: `unknown secret ${k}` };
  }

  const values = new Map<string, string>();
  for (const p of entry.params) {
    const raw = Object.hasOwn(params, p.name) ? params[p.name] : undefined;
    if (raw === undefined) return { ok: false, message: `${p.label} is required` };
    const checked = checkDirectory(raw);
    if (!checked.ok) return { ok: false, message: `${p.label} ${checked.message}` };
    values.set(p.name, checked.path);
  }

  const env: Record<string, string> = {};
  const headers: Record<string, string> = {};
  for (const s of declaredSecrets) {
    const raw = Object.hasOwn(secretsIn, s.name) ? secretsIn[s.name]!.trim() : "";
    if (raw.length === 0) {
      if (s.optional) continue;
      return { ok: false, message: `${s.label} is required` };
    }
    if (CONTROL_RE.test(raw)) return { ok: false, message: `${s.label} contains control characters` };
    if (s.target.type === "env") env[s.target.env] = raw;
    else headers[s.target.header] = `${s.target.prefix}${raw}`;
  }

  const t = entry.transport;
  const body: AddConnectorBody =
    t.type === "http"
      ? { name: entry.name, transport: { type: "http", url: t.url, headers } }
      : {
          name: entry.name,
          transport: {
            type: "stdio",
            command: t.command,
            args: t.args.map((a) => {
              const m = a.match(PLACEHOLDER_ARG_RE);
              return m ? values.get(m[1]!)! : a;
            }),
            env: { ...(t.env ?? {}), ...env },
          },
        };
  const parsed = zod3Issues(AddConnectorBody).safeParse(body);
  return parsed.success ? { ok: true, body: parsed.data } : { ok: false, message: parsed.error.issues[0]?.message ?? "invalid" };
}
