/**
 * ConnectorStore (Phase 3a spec D1): `<dataDir>/connectors.json` + Keychain secrets.
 *
 * - The file is zod-parsed on load; a file that fails is moved aside to
 *   `connectors.json.bad-<ts>` and the store starts empty (logged, never throws).
 * - Writes are atomic (temp file with mode 0600, then rename).
 * - Every env value (except a short non-secret list) and every header value goes to the
 *   Keychain BEFORE the file is written; the file holds only `{ $secret }`.
 * - Import from Claude Desktop is two-step (preview → confirm); imported connectors start
 *   disabled; names that already exist are skipped. Secret VALUES are never returned.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { parseBaseUrl } from "../models/config.js";
import { deriveConnectorId, RESERVED_CONNECTOR_IDS } from "./naming.js";
import { registerConnectorValue } from "@agentic/kernel";
import { envAccount, headerAccount, oauthAccount, type ConnectorSecrets } from "./secrets.js";
import {
  ConnectorsFile,
  NON_SECRET_ENV,
  ENV_NAME_RE,
  HEADER_NAME_RE,
  SecretRef,
  type AddConnectorBody,
  type ConnectorRecord,
  type PatchConnectorBody,
} from "./types.js";

export const CONNECTORS_FILENAME = "connectors.json";

/** For `registerConnectorValue`: a path-shaped value names a file or folder here (`~/` is the home folder). */
const onThisDisk = (path: string): boolean => existsSync(path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);

export const DEFAULT_CLAUDE_DESKTOP_CONFIG = join(
  homedir(),
  "Library",
  "Application Support",
  "Claude",
  "claude_desktop_config.json",
);

export type StoreError = { ok: false; error: "bad_request" | "secret_store_failed"; message: string };

export interface ImportCandidate {
  name: string;
  id: string;
  transport: { type: "stdio"; command: string; args: string[] } | { type: "http"; url: string };
  secret_keys: string[];
  exists: boolean;
}

/** Claude Desktop's `mcpServers` entries (only the fields we map; the rest is ignored). */
const ClaudeDesktopServer = z.object({
  command: z.string().min(1).max(4096).optional(),
  args: z.array(z.string().max(4096)).max(256).optional(),
  env: z.record(z.string(), z.string().max(16384)).optional(),
  type: z.string().optional(),
  url: z.string().max(4096).optional(),
  headers: z.record(z.string(), z.string().max(16384)).optional(),
});
const ClaudeDesktopConfig = z.object({
  mcpServers: z.record(z.string().min(1).max(100), z.unknown()).optional(),
});

const HTTP_TYPES = new Set(["http", "sse", "streamable-http", "streamableHttp"]);

export interface ConnectorStoreOpts {
  dataDir: string;
  secrets: ConnectorSecrets;
  claudeDesktopConfigPath?: string;
}

export class ConnectorStore {
  private readonly path: string;
  private readonly secrets: ConnectorSecrets;
  private readonly claudeDesktopPath: string;
  private connectors: ConnectorRecord[];
  /**
   * Ids handed out by an add() that has not finished yet (it awaits the Keychain). Reserved
   * synchronously, before the first await, so concurrent adds and imports never share an id.
   */
  private readonly pendingIds = new Set<string>();
  /**
   * In memory only (not in connectors.json): a fresh nonce per record instance, set when a record
   * is loaded or added and dropped when it is removed. A connector removed and added again under
   * the same id gets a NEW instance, so anything bound to the old one (a pending approval) is stale.
   */
  private readonly instances = new Map<string, string>();

  constructor(opts: ConnectorStoreOpts) {
    this.path = join(opts.dataDir, CONNECTORS_FILENAME);
    this.secrets = opts.secrets;
    this.claudeDesktopPath = opts.claudeDesktopConfigPath ?? DEFAULT_CLAUDE_DESKTOP_CONFIG;
    mkdirSync(opts.dataDir, { recursive: true });
    this.connectors = this.load();
    for (const c of this.connectors) this.instances.set(c.id, crypto.randomUUID());
  }

  /** The current record instance of `id` (undefined when there is no such connector). */
  instanceOf(id: string): string | undefined {
    return this.instances.get(id);
  }

  private load(): ConnectorRecord[] {
    if (!existsSync(this.path)) return [];
    try {
      const parsed = ConnectorsFile.safeParse(JSON.parse(readFileSync(this.path, "utf8")));
      if (parsed.success) {
        const ids = new Set(parsed.data.connectors.map((c) => c.id));
        if (ids.size === parsed.data.connectors.length) {
          // A reserved id (the Engine's own "engine") can only come from a hand edit: drop it.
          const kept = parsed.data.connectors.filter((c) => !RESERVED_CONNECTOR_IDS.has(c.id));
          if (kept.length !== parsed.data.connectors.length) {
            console.error("[connectors] connectors.json holds a reserved connector id; that entry is ignored");
          }
          return kept;
        }
      }
    } catch {
      // fall through to quarantine
    }
    const bad = `${this.path}.bad-${Date.now()}`;
    try {
      renameSync(this.path, bad);
    } catch (err: unknown) {
      console.error("[connectors] could not move a bad connectors.json aside:", err instanceof Error ? err.message : String(err));
    }
    console.error(`[connectors] connectors.json failed to parse; moved to ${bad}; starting with no connectors`);
    return [];
  }

  private save(): void {
    const file: ConnectorsFile = { version: 1, connectors: this.connectors };
    const tmp = `${this.path}.tmp-${process.pid}-${crypto.randomUUID()}`;
    writeFileSync(tmp, JSON.stringify(file, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600); // an existing umask cannot widen it
    renameSync(tmp, this.path);
  }

  list(): ConnectorRecord[] {
    return this.connectors.map((c) => structuredClone(c));
  }

  get(id: string): ConnectorRecord | undefined {
    const c = this.connectors.find((x) => x.id === id);
    return c ? structuredClone(c) : undefined;
  }

  hasEnabled(): boolean {
    return this.connectors.some((c) => c.enabled);
  }

  /** Add a connector. Secrets go to the Keychain first; on any failure nothing is kept. */
  async add(
    body: AddConnectorBody,
    source: ConnectorRecord["source"] = "manual",
    enabled = true,
  ): Promise<{ ok: true; record: ConnectorRecord } | StoreError> {
    const id = deriveConnectorId(body.name, this.takenIds());
    this.pendingIds.add(id);
    try {
      return await this.addWithId(id, body, source, enabled);
    } finally {
      this.pendingIds.delete(id);
    }
  }

  /** Ids in the file plus ids reserved by adds still in flight. */
  private takenIds(): Set<string> {
    return new Set([...this.connectors.map((c) => c.id), ...this.pendingIds]);
  }

  private async addWithId(
    id: string,
    body: AddConnectorBody,
    source: ConnectorRecord["source"],
    enabled: boolean,
  ): Promise<{ ok: true; record: ConnectorRecord } | StoreError> {
    const written: string[] = [];
    /** Moves each value to the Keychain (except `inline` names) → `{ $secret }`; null on the first failure. */
    const putSecrets = async (
      values: Record<string, string>,
      account: (name: string) => string,
      inline: (name: string) => boolean = () => false,
    ): Promise<Record<string, SecretRef | string> | null> => {
      const out: Record<string, SecretRef | string> = {};
      for (const [k, v] of Object.entries(values)) {
        if (inline(k)) {
          out[k] = v;
          continue;
        }
        if (!(await this.secrets.set(account(k), v))) return null;
        written.push(account(k));
        out[k] = { $secret: account(k) };
      }
      return out;
    };
    const rollback = async (): Promise<StoreError> => {
      for (const a of written) await this.secrets.delete(a);
      return { ok: false, error: "secret_store_failed", message: "could not store a secret in the Keychain" };
    };

    let transport: ConnectorRecord["transport"];
    if (body.transport.type === "stdio") {
      const env = await putSecrets(body.transport.env ?? {}, (k) => envAccount(id, k), (k) => NON_SECRET_ENV.has(k));
      if (!env) return rollback();
      transport = { type: "stdio", command: body.transport.command, args: body.transport.args ?? [], env };
    } else {
      const url = parseBaseUrl(body.transport.url);
      if (!url.ok) return { ok: false, error: "bad_request", message: `url ${url.detail}` };
      const headers = await putSecrets(body.transport.headers ?? {}, (k) => headerAccount(id, k));
      if (!headers) return rollback();
      transport = { type: "http", url: url.value.url, headers };
    }
    const record: ConnectorRecord = { id, name: body.name, enabled, source, transport, tools: {} };
    this.connectors.push(record);
    try {
      this.save();
    } catch (err: unknown) {
      this.connectors = this.connectors.filter((c) => c !== record);
      console.error("[connectors] write failed:", err instanceof Error ? err.message : String(err));
      await rollback();
      throw err;
    }
    this.instances.set(id, crypto.randomUUID());
    return { ok: true, record: structuredClone(record) };
  }

  /**
   * Apply a PATCH (Settings) or an "Always allow" (one tool → auto). Tool keys are spread as OWN
   * properties. If the file write fails, the in-memory record is put back and the error is
   * rethrown, so memory and connectors.json never disagree.
   */
  update(id: string, patch: PatchConnectorBody): ConnectorRecord | undefined {
    const c = this.connectors.find((x) => x.id === id);
    if (!c) return undefined;
    const before = { enabled: c.enabled, tools: c.tools };
    if (patch.enabled !== undefined) c.enabled = patch.enabled;
    if (patch.tools) c.tools = { ...c.tools, ...patch.tools };
    try {
      this.save();
    } catch (err: unknown) {
      c.enabled = before.enabled;
      c.tools = before.tools;
      throw err;
    }
    return structuredClone(c);
  }

  setOAuth(id: string, oauth: boolean): void {
    const c = this.connectors.find((x) => x.id === id);
    if (!c || c.transport.type !== "http" || c.transport.oauth === oauth) return;
    c.transport.oauth = oauth;
    this.save();
  }

  /** Remove the connector and delete its Keychain accounts. */
  async remove(id: string): Promise<boolean> {
    const idx = this.connectors.findIndex((x) => x.id === id);
    if (idx < 0) return false;
    const [c] = this.connectors.splice(idx, 1);
    this.instances.delete(id);
    this.save();
    const values = c!.transport.type === "stdio" ? Object.values(c!.transport.env) : Object.values(c!.transport.headers);
    for (const v of values) if (typeof v !== "string") await this.secrets.delete(v.$secret);
    await this.secrets.delete(oauthAccount(id));
    return true;
  }

  /** Resolve `{ $secret }` refs. A missing secret is reported by NAME only, never value. */
  resolveValues(values: Record<string, SecretRef | string>): { ok: true; values: Record<string, string> } | { ok: false; missing: string } {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(values)) {
      if (typeof v === "string") out[k] = v;
      else {
        const s = this.secrets.get(v.$secret);
        if (s === undefined) return { ok: false, missing: k };
        registerConnectorValue(s, onThisDisk); // never in a log line, whoever quotes it back (the server's stderr, an error)
        out[k] = s;
      }
    }
    return { ok: true, values: out };
  }

  get secretStore(): ConnectorSecrets {
    return this.secrets;
  }

  // ── Import from Claude Desktop ──────────────────────────────────────────

  private readClaudeDesktop(): { ok: true; entries: Array<{ name: string; body: AddConnectorBody }> } | { ok: false } {
    if (!existsSync(this.claudeDesktopPath)) return { ok: false };
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.claudeDesktopPath, "utf8"));
    } catch {
      return { ok: true, entries: [] };
    }
    const cfg = ClaudeDesktopConfig.safeParse(raw);
    if (!cfg.success) return { ok: true, entries: [] };
    const entries: Array<{ name: string; body: AddConnectorBody }> = [];
    for (const [name, value] of Object.entries(cfg.data.mcpServers ?? {})) {
      const s = ClaudeDesktopServer.safeParse(value);
      if (!s.success) continue;
      const d = s.data;
      if (d.command) {
        const env = Object.fromEntries(Object.entries(d.env ?? {}).filter(([k]) => ENV_NAME_RE.test(k)));
        entries.push({ name, body: { name, transport: { type: "stdio", command: d.command, args: d.args ?? [], env } } });
      } else if (d.url && (d.type === undefined || HTTP_TYPES.has(d.type)) && parseBaseUrl(d.url).ok) {
        const headers = Object.fromEntries(Object.entries(d.headers ?? {}).filter(([k]) => HEADER_NAME_RE.test(k)));
        entries.push({ name, body: { name, transport: { type: "http", url: d.url, headers } } });
      }
    }
    return { ok: true, entries };
  }

  previewClaudeDesktop(): { ok: true; candidates: ImportCandidate[] } | { ok: false; error: "not_found" } {
    const r = this.readClaudeDesktop();
    if (!r.ok) return { ok: false, error: "not_found" };
    const names = new Set(this.connectors.map((c) => c.name));
    const taken = this.takenIds();
    const candidates = r.entries.map(({ name, body }): ImportCandidate => {
      const exists = names.has(name);
      const id = exists ? this.connectors.find((c) => c.name === name)!.id : deriveConnectorId(name, taken);
      if (!exists) taken.add(id);
      const t = body.transport;
      return t.type === "stdio"
        ? {
            name,
            id,
            transport: { type: "stdio", command: t.command, args: t.args ?? [] },
            secret_keys: Object.keys(t.env ?? {}).filter((k) => !NON_SECRET_ENV.has(k)),
            exists,
          }
        : { name, id, transport: { type: "http", url: t.url }, secret_keys: Object.keys(t.headers ?? {}), exists };
    });
    return { ok: true, candidates };
  }

  async importClaudeDesktop(
    names?: string[],
  ): Promise<{ ok: true; imported: string[]; skipped: string[] } | { ok: false; error: "not_found" }> {
    const r = this.readClaudeDesktop();
    if (!r.ok) return { ok: false, error: "not_found" };
    const wanted = names ? new Set(names) : undefined;
    const imported: string[] = [];
    const skipped: string[] = [];
    for (const { name, body } of r.entries) {
      if (wanted && !wanted.has(name)) continue;
      if (this.connectors.some((c) => c.name === name)) {
        skipped.push(name);
        continue;
      }
      const added = await this.add(body, "claude-desktop", false);
      if (added.ok) imported.push(added.record.id);
      else skipped.push(name);
    }
    return { ok: true, imported, skipped };
  }
}
