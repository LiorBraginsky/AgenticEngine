import type { ImportCandidate } from "@agentic/contracts";
import { join } from "node:path";
import { z } from "zod";
import { parseBaseUrl } from "../models/index.js";
import { deriveConnectorId, RESERVED_CONNECTOR_IDS } from "./naming.js";
import { ensureDir, homeDir, moveFile, pathExists, readText, registerConnectorValue, writeFileAtomic } from "@agentic/kernel";
import { envAccount, headerAccount, oauthAccount, type ConnectorSecrets } from "./secrets.js";
import {
  ConnectorsFile,
  NON_SECRET_ENV,
  ENV_NAME_RE,
  HEADER_NAME_RE,
  SecretRef,
  type AddConnectorBody,
  type ConnectorRecord,
  type ConnectorChange,
} from "./types.js";

export const CONNECTORS_FILENAME = "connectors.json";

const onThisDisk = (path: string): boolean => pathExists(path.startsWith("~/") ? join(homeDir(), path.slice(2)) : path);

export const DEFAULT_CLAUDE_DESKTOP_CONFIG = join(
  homeDir(),
  "Library",
  "Application Support",
  "Claude",
  "claude_desktop_config.json",
);

export type StoreError = { ok: false; error: "bad_request" | "secret_store_failed"; message: string };

export type ImportError = "not_found" | "unreadable";

export type { ImportCandidate };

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
  private removed: ((id: string) => void) | undefined;
  private readonly path: string;
  private readonly secrets: ConnectorSecrets;
  private readonly claudeDesktopPath: string;
  private connectors: ConnectorRecord[];
  private readonly pendingIds = new Set<string>();
  private readonly instances = new Map<string, string>();

  constructor(opts: ConnectorStoreOpts) {
    this.path = join(opts.dataDir, CONNECTORS_FILENAME);
    this.secrets = opts.secrets;
    this.claudeDesktopPath = opts.claudeDesktopConfigPath ?? DEFAULT_CLAUDE_DESKTOP_CONFIG;
    ensureDir(opts.dataDir);
    this.connectors = this.load();
    for (const c of this.connectors) this.instances.set(c.id, crypto.randomUUID());
  }

  instanceOf(id: string): string | undefined {
    return this.instances.get(id);
  }

  private load(): ConnectorRecord[] {
    if (!pathExists(this.path)) return [];
    try {
      const parsed = ConnectorsFile.safeParse(JSON.parse(readText(this.path)));
      if (parsed.success) {
        const ids = new Set(parsed.data.connectors.map((c) => c.id));
        if (ids.size === parsed.data.connectors.length) {
          const kept = parsed.data.connectors.filter((c) => !RESERVED_CONNECTOR_IDS.has(c.id));
          if (kept.length !== parsed.data.connectors.length) {
            console.error("[connectors] connectors.json holds a reserved connector id; that entry is ignored");
          }
          return kept;
        }
      }
    } catch {
    }
    const bad = `${this.path}.bad-${Date.now()}`;
    try {
      moveFile(this.path, bad);
    } catch (err: unknown) {
      console.error("[connectors] could not move a bad connectors.json aside:", err instanceof Error ? err.message : String(err));
    }
    console.error(`[connectors] connectors.json failed to parse; moved to ${bad}; starting with no connectors`);
    return [];
  }

  private save(): void {
    const file: ConnectorsFile = { version: 1, connectors: this.connectors };
    writeFileAtomic(this.path, JSON.stringify(file, null, 2), { mode: 0o600, temp: "unique" });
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

  update(id: string, patch: ConnectorChange): ConnectorRecord | undefined {
    const c = this.connectors.find((x) => x.id === id);
    if (!c) return undefined;
    const before = { enabled: c.enabled, tools: c.tools };
    if (patch.enabled !== undefined) c.enabled = patch.enabled;
    if (patch.tools) c.tools = { ...c.tools, ...patch.tools };
    if (patch.default_tools) c.tools = Object.fromEntries(Object.entries(c.tools).filter(([name]) => !patch.default_tools!.includes(name)));
    try {
      this.save();
    } catch (err: unknown) {
      c.enabled = before.enabled;
      c.tools = before.tools;
      throw err;
    }
    return structuredClone(c);
  }

  moveProgram(id: string, command: string): void {
    const c = this.connectors.find((x) => x.id === id);
    if (!c || c.transport.type !== "stdio") return;
    c.transport.command = command;
    this.save();
  }

  setOAuth(id: string, oauth: boolean): void {
    const c = this.connectors.find((x) => x.id === id);
    if (!c || c.transport.type !== "http" || c.transport.oauth === oauth) return;
    c.transport.oauth = oauth;
    this.save();
  }

  onRemoved(listener: (id: string) => void): void {
    this.removed = listener;
  }

  async remove(id: string): Promise<boolean> {
    const idx = this.connectors.findIndex((x) => x.id === id);
    if (idx < 0) return false;
    const before = this.connectors;
    const c = before[idx];
    this.connectors = before.filter((x) => x !== c);
    try {
      this.save();
    } catch (err: unknown) {
      this.connectors = before;
      throw err;
    }
    this.instances.delete(id);
    this.removed?.(id);
    const values = c!.transport.type === "stdio" ? Object.values(c!.transport.env) : Object.values(c!.transport.headers);
    for (const v of values) if (typeof v !== "string") await this.secrets.delete(v.$secret);
    await this.secrets.delete(oauthAccount(id));
    return true;
  }

  resolveValues(values: Record<string, SecretRef | string>): { ok: true; values: Record<string, string> } | { ok: false; missing: string } {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(values)) {
      if (typeof v === "string") out[k] = v;
      else {
        const s = this.secrets.get(v.$secret);
        if (s === undefined) return { ok: false, missing: k };
        registerConnectorValue(s, onThisDisk);
        out[k] = s;
      }
    }
    return { ok: true, values: out };
  }

  get secretStore(): ConnectorSecrets {
    return this.secrets;
  }

  private readClaudeDesktop(): { ok: true; entries: Array<{ name: string; body: AddConnectorBody }> } | { ok: false; error: ImportError } {
    if (!pathExists(this.claudeDesktopPath)) return { ok: false, error: "not_found" };
    let raw: unknown;
    try {
      raw = JSON.parse(readText(this.claudeDesktopPath));
    } catch {
      return { ok: false, error: "unreadable" };
    }
    const cfg = ClaudeDesktopConfig.safeParse(raw);
    if (!cfg.success) return { ok: false, error: "unreadable" };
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

  previewClaudeDesktop(): { ok: true; candidates: ImportCandidate[] } | { ok: false; error: ImportError } {
    const r = this.readClaudeDesktop();
    if (!r.ok) return r;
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
  ): Promise<{ ok: true; imported: string[]; skipped: string[] } | { ok: false; error: ImportError }> {
    const r = this.readClaudeDesktop();
    if (!r.ok) return r;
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
