/**
 * Curated connector catalog: a short, reviewed list of popular MCP servers the user can add in
 * one click (Settings → Connectors → Catalog).
 *
 * - Static and zod-validated at module load: a malformed entry throws on import, so a bad edit
 *   fails every test instead of shipping.
 * - Only official vendor servers or `modelcontextprotocol` reference servers. Each entry records
 *   the page its URL / command was checked against (2026-12-09).
 * - An entry becomes a normal connector through `ConnectorStore.add` (secrets → Keychain as for
 *   every connector). Placeholders the user fills are whole arguments only (`{{NAME}}`), never
 *   spliced into a string, and the stdio transport never runs a shell.
 * - Decision: catalog adds are an explicit click, so they start ENABLED (imports from Claude
 *   Desktop start disabled because the user did not pick each one). They are stored with
 *   source "manual": adding a "catalog" source would change the on-disk schema.
 */
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { hostExecPath, isDirectory, pathExists } from "@agentic/kernel";
import { parseBaseUrl } from "../models/index.js";
import { engineExamplesArgs } from "./examples/engine-examples-server.js";
import { AddConnectorBody, CONNECTOR_ID_RE, ENV_NAME_RE, HEADER_NAME_RE, NON_SECRET_ENV } from "./types.js";
import { zod3Issues } from "./zod3-compat.js";

/** Names of user-filled values (placeholders and secrets): also the keys of the add body. */
export const CATALOG_FIELD_RE = /^[A-Z][A-Z0-9_]{0,31}$/;
const PLACEHOLDER_ARG_RE = /^\{\{([A-Z][A-Z0-9_]{0,31})\}\}$/;
/** Control characters (incl. CR/LF, NUL) are never accepted in a path or a secret. */
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const MAX_VALUE = 4096;
const MAX_SECRET = 16384;

export const CATALOG_CATEGORIES = ["developer", "productivity", "knowledge", "payments", "files", "search", "utilities", "examples"] as const;

const CatalogParam = z
  .object({
    name: z.string().regex(CATALOG_FIELD_RE),
    label: z.string().min(1).max(80),
    /** The only kind so far: an existing folder, given as an absolute path. */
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
      /** Non-secret env only (e.g. LOG_LEVEL). Secrets come from `auth.secrets`. */
      env: z.record(z.string().regex(ENV_NAME_RE), z.string().max(4096)).optional(),
      /**
       * What GET /connectors/catalog shows instead of command/args, for entries whose real ones
       * are absolute local paths (the daemon's bun, a file in the install). Adding uses the real ones.
       */
      display: z.object({ command: z.string().min(1).max(200), args: z.array(z.string().max(200)).max(8) }).strict().optional(),
    })
    .strict(),
]);

export const CatalogEntry = z
  .object({
    id: z.string().regex(CONNECTOR_ID_RE),
    name: z.string().min(1).max(100),
    description: z.string().min(1).max(200),
    category: z.enum(CATALOG_CATEGORIES),
    transport: CatalogTransport,
    params: z.array(CatalogParam).max(4),
    auth: CatalogAuth,
    docs_url: z.string().url().startsWith("https://"),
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

/**
 * The raw list. Remote servers first (no install needed), then local ones.
 * Local entries need Node (npx) or uv (uvx) on the daemon's PATH.
 */
export const RAW_CATALOG: unknown[] = [
  // Source: https://docs.github.com/en/copilot/how-tos/provide-context/use-mcp-in-your-ide/set-up-the-github-mcp-server
  // ("https://api.githubcopilot.com/mcp/"; a personal access token as "Authorization: Bearer").
  // Not OAuth: GitHub's authorization server (https://github.com/.well-known/oauth-authorization-server/login/oauth,
  // checked 2026-12-10) has no registration_endpoint, so an app cannot register itself; one-click
  // sign-in works only for apps GitHub pre-registered (VS Code, Claude). A token works everywhere.
  {
    id: "github",
    name: "GitHub",
    description: "Repositories, issues, pull requests and code search on GitHub.",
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
  // Source: https://developers.notion.com/guides/mcp/get-started-with-mcp
  // (Streamable HTTP "https://mcp.notion.com/mcp", OAuth).
  {
    id: "notion",
    name: "Notion",
    description: "Search, read and edit pages and databases in your Notion workspace.",
    category: "productivity",
    transport: { type: "http", url: "https://mcp.notion.com/mcp" },
    params: [],
    auth: { type: "oauth" },
    docs_url: "https://developers.notion.com/guides/mcp/get-started-with-mcp",
  },
  // Source: https://linear.app/docs/mcp ("https://mcp.linear.app/mcp", OAuth 2.1 + DCR).
  {
    id: "linear",
    name: "Linear",
    description: "Find, create and update Linear issues, projects and comments.",
    category: "productivity",
    transport: { type: "http", url: "https://mcp.linear.app/mcp" },
    params: [],
    auth: { type: "oauth" },
    docs_url: "https://linear.app/docs/mcp",
  },
  // Source: https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/
  // ("https://mcp.atlassian.com/v2/mcp"; v1 is being replaced; OAuth 2.1).
  {
    id: "atlassian",
    name: "Atlassian (Jira & Confluence)",
    description: "Search and update Jira issues and Confluence pages through Atlassian's Rovo MCP server.",
    category: "productivity",
    transport: { type: "http", url: "https://mcp.atlassian.com/v2/mcp" },
    params: [],
    auth: { type: "oauth" },
    docs_url: "https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/",
  },
  // Source: https://mcp.sentry.dev/ (redirect target of https://docs.sentry.io/ai/mcp/):
  // "https://mcp.sentry.dev/mcp", "All connections use OAuth".
  {
    id: "sentry",
    name: "Sentry",
    description: "Look up Sentry errors, issues and releases while you debug.",
    category: "developer",
    transport: { type: "http", url: "https://mcp.sentry.dev/mcp" },
    params: [],
    auth: { type: "oauth" },
    docs_url: "https://docs.sentry.io/product/sentry-mcp/",
  },
  // Source: https://docs.stripe.com/mcp ("https://mcp.stripe.com"; OAuth when the client supports it).
  {
    id: "stripe",
    name: "Stripe",
    description: "Query your Stripe account and search Stripe's documentation.",
    category: "payments",
    transport: { type: "http", url: "https://mcp.stripe.com" },
    params: [],
    auth: { type: "oauth" },
    docs_url: "https://docs.stripe.com/mcp",
  },
  // Source: https://huggingface.co/docs/hub/en/hf-mcp-server and the hf-mcp-server README
  // (https://github.com/huggingface/hf-mcp-server): "https://huggingface.co/mcp"; anonymous
  // callers get read-only discovery tools, an HF token as "Authorization: Bearer" unlocks more.
  // (The OAuth variant needs "?login", a query string the connector URL rule does not allow.)
  {
    id: "hugging-face",
    name: "Hugging Face",
    description: "Search models, datasets, Spaces and papers on the Hugging Face Hub.",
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
  // Source: https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare
  // ("https://docs.mcp.cloudflare.com/mcp") and the server README
  // (github.com/cloudflare/mcp-server-cloudflare/apps/docs-ai-search): "does not require authentication".
  {
    id: "cloudflare-docs",
    name: "Cloudflare Docs",
    description: "Search Cloudflare's developer documentation.",
    category: "knowledge",
    transport: { type: "http", url: "https://docs.mcp.cloudflare.com/mcp" },
    params: [],
    auth: { type: "none" },
    docs_url: "https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/",
  },
  // Source: npm @modelcontextprotocol/server-filesystem 2.4.2 (published 2026-12-05) README,
  // Claude Desktop config: npx -y @modelcontextprotocol/server-filesystem <allowed dir>...
  {
    id: "filesystem",
    name: "Files (one folder)",
    description: "Read, search and edit files inside one folder you choose. Nothing outside it.",
    category: "files",
    transport: { type: "stdio", command: NPX, args: ["-y", "@modelcontextprotocol/server-filesystem", "{{FOLDER}}"] },
    params: [{ name: "FOLDER", label: "Folder", kind: "directory", help: "Absolute path, e.g. /Users/you/Documents/notes" }],
    auth: { type: "none" },
    docs_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem",
  },
  // Source: npm @modelcontextprotocol/server-memory 2.2.3 (2026-12-05) README:
  // npx -y @modelcontextprotocol/server-memory.
  {
    id: "knowledge-graph",
    name: "Knowledge graph",
    description: "The reference MCP memory server: a separate local knowledge graph. It never sees the Engine's own memory.",
    category: "utilities",
    transport: { type: "stdio", command: NPX, args: ["-y", "@modelcontextprotocol/server-memory"] },
    params: [],
    auth: { type: "none" },
    docs_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/memory",
  },
  // Source: npm @modelcontextprotocol/server-sequential-thinking 2.2.1 (2026-12-05) README.
  {
    id: "sequential-thinking",
    name: "Sequential thinking",
    description: "A step-by-step scratchpad tool for working through hard problems.",
    category: "utilities",
    transport: { type: "stdio", command: NPX, args: ["-y", "@modelcontextprotocol/server-sequential-thinking"] },
    params: [],
    auth: { type: "none" },
    docs_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking",
  },
  // Source: PyPI mcp-server-fetch 2026.12.5 README (uvx mcp-server-fetch); repo modelcontextprotocol/servers.
  {
    id: "fetch",
    name: "Web fetch",
    description: "Fetch a web page and turn it into Markdown. Needs uv installed.",
    category: "utilities",
    transport: { type: "stdio", command: UVX, args: ["mcp-server-fetch"] },
    params: [],
    auth: { type: "none" },
    docs_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/fetch",
  },
  // Source: PyPI mcp-server-time 2026.12.5 README (uvx mcp-server-time).
  {
    id: "time",
    name: "Time",
    description: "Current time and time-zone conversions. Needs uv installed.",
    category: "utilities",
    transport: { type: "stdio", command: UVX, args: ["mcp-server-time"] },
    params: [],
    auth: { type: "none" },
    docs_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/time",
  },
  // Source: PyPI mcp-server-git 2026.12.5 README (uvx mcp-server-git --repository path/to/git/repo).
  {
    id: "git",
    name: "Git (one repository)",
    description: "Read history, diffs and status of one local Git repository. Needs uv installed.",
    category: "developer",
    transport: { type: "stdio", command: UVX, args: ["mcp-server-git", "--repository", "{{REPOSITORY}}"] },
    params: [{ name: "REPOSITORY", label: "Repository folder", kind: "directory", help: "Absolute path of a folder that is a Git repository" }],
    auth: { type: "none" },
    docs_url: "https://github.com/modelcontextprotocol/servers/tree/main/src/git",
  },
  // Source: npm @brave/brave-search-mcp-server 2.2.0 (2026-11-30, repo github.com/brave/brave-search-mcp-server)
  // README: npx -y @brave/brave-search-mcp-server --transport stdio, env BRAVE_API_KEY.
  {
    id: "brave-search",
    name: "Brave Search",
    description: "Web and news search through the Brave Search API.",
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
  // First party: shipped in this repo, run with the daemon's own bun (no install, no network).
  {
    id: "engine-examples",
    name: "Engine examples",
    description: "Example widgets that run in the overlay: a focus timer, a checklist, notes that are kept across restarts, and the weather (from Open-Meteo).",
    category: "examples",
    transport: {
      type: "stdio",
      command: hostExecPath(),
      args: engineExamplesArgs(), // `bun <file>` from source; the compiled daemon runs it via a flag
      display: { command: "bun (built in)", args: ["engine-examples"] },
    },
    params: [],
    auth: { type: "none" },
    docs_url: "https://modelcontextprotocol.io/docs/extensions/apps",
  },
];

/** Parsed at module load: a malformed entry throws here. */
export const CATALOG: readonly CatalogEntry[] = Object.freeze(Catalog.parse(RAW_CATALOG));

export function findCatalogEntry(id: string): CatalogEntry | undefined {
  return CATALOG.find((e) => e.id === id);
}

// ── Views ─────────────────────────────────────────────────────────────────

export interface CatalogEntryView {
  id: string;
  name: string;
  description: string;
  category: CatalogEntry["category"];
  transport: { type: "http"; url: string } | { type: "stdio"; command: string; args: string[] };
  params: Array<{ name: string; label: string; kind: "directory"; help?: string }>;
  auth:
    | { type: "none" }
    | { type: "oauth" }
    | { type: "api-key"; secrets: Array<{ name: string; label: string; optional: boolean; help_url?: string }> };
  docs_url: string;
  /** Id of the connector already added from this entry (matched by name), or null. */
  added_id: string | null;
}

export function catalogView(entry: CatalogEntry, addedId: string | null): CatalogEntryView {
  const t = entry.transport;
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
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

// ── Add ───────────────────────────────────────────────────────────────────

export const CatalogAddBody = z
  .object({
    params: z.record(z.string().regex(CATALOG_FIELD_RE), z.string().max(MAX_VALUE)).optional(),
    secrets: z.record(z.string().regex(CATALOG_FIELD_RE), z.string().max(MAX_SECRET)).optional(),
  })
  .strict();
export type CatalogAddBody = z.infer<typeof CatalogAddBody>;

/** An existing folder given as an absolute path; returned normalised (no `..`, no trailing `/`). */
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

/**
 * Turn a catalog entry + the user's values into the normal add body. Every placeholder value is
 * validated by kind; unknown names and missing required values are rejected. Pure apart from
 * the folder existence check; secret values are only copied into the body (the store moves them
 * to the Keychain).
 */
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
  // The same schema POST /connectors applies, so a catalog add can never build what a manual add could not.
  const parsed = zod3Issues(AddConnectorBody).safeParse(body);
  return parsed.success ? { ok: true, body: parsed.data } : { ok: false, message: parsed.error.issues[0]?.message ?? "invalid" };
}
