/**
 * OAuth for remote connectors (Phase 3a spec D2), over the SDK's OAuthClientProvider.
 *
 * - Redirect URI: http://127.0.0.1:<port>/connectors/oauth/callback (loopback, RFC 8252 native app).
 * - Tokens and the registered client live in ONE Keychain account `connector.<id>.oauth` (JSON).
 * - The PKCE verifier and discovery state stay in memory for the pending flow only.
 * - `state` is minted per flow, bound to one connector, single use, 10 minute TTL
 *   (PendingOAuthFlows). The SDK does not check state; the callback route does.
 */
import { UnauthorizedError, auth } from "@modelcontextprotocol/client";
import type {
  AuthProvider,
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthDiscoveryState,
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import { z } from "zod";
import { oauthAccount, type ConnectorSecrets } from "./secrets.js";
import { registerSecret } from "../../src/log-guard.js";

export const OAUTH_CALLBACK_PATH = "/connectors/oauth/callback";
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

/** Minimal shape check of what we read back from the Keychain; the SDK re-validates on use. */
const StoredOAuth = z.object({
  tokens: z.object({ access_token: z.string(), token_type: z.string() }).passthrough().optional(),
  client: z.object({ client_id: z.string() }).passthrough().optional(),
});
type StoredOAuth = z.infer<typeof StoredOAuth>;

/** Access/refresh/id tokens and the client secret must never reach a log line (log-guard.ts). */
function registerOAuthSecrets(stored: StoredOAuth): void {
  for (const part of [stored.tokens, stored.client] as Array<Record<string, unknown> | undefined>) {
    for (const name of ["access_token", "refresh_token", "id_token", "client_secret"]) {
      const v = part?.[name];
      if (typeof v === "string") registerSecret(v, { remote: true }); // the server chose it
    }
  }
}

export class ConnectorOAuthProvider implements OAuthClientProvider {
  /** Set by redirectToAuthorization (the SDK calls it during auth()). */
  authorizationUrl: URL | undefined;
  private verifier: string | undefined;
  private discovery: OAuthDiscoveryState | undefined;
  /** The parsed Keychain entry; dropped on every write so the next read sees the stored value. */
  private stored: StoredOAuth | undefined;

  constructor(
    private readonly connectorId: string,
    private readonly secrets: ConnectorSecrets,
    private readonly redirect: string,
    private readonly flowState?: string,
  ) {}

  get redirectUrl(): string {
    return this.redirect;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "Agentic Engine",
      redirect_uris: [this.redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  state(): string {
    // A background (re)connect has no flow: a random state nobody can redeem.
    return this.flowState ?? crypto.randomUUID();
  }

  private read(): StoredOAuth {
    this.stored ??= this.parseStored();
    return this.stored;
  }

  private parseStored(): StoredOAuth {
    const raw = this.secrets.get(oauthAccount(this.connectorId));
    if (raw === undefined) return {};
    try {
      const parsed = StoredOAuth.safeParse(JSON.parse(raw));
      if (!parsed.success) return {};
      registerOAuthSecrets(parsed.data);
      return parsed.data;
    } catch {
      return {};
    }
  }

  private async write(next: StoredOAuth): Promise<void> {
    this.stored = undefined;
    registerOAuthSecrets(next);
    const ok = await this.secrets.set(oauthAccount(this.connectorId), JSON.stringify(next));
    if (!ok) console.error(`[connectors] could not store OAuth credentials for ${this.connectorId} in the Keychain`);
  }

  // The casts below: the Keychain JSON was written by saveTokens/saveClientInformation from the
  // SDK's own types and shape-checked by StoredOAuth on read; the SDK validates again on use.
  clientInformation(): StoredOAuthClientInformation | undefined {
    return this.read().client as StoredOAuthClientInformation | undefined;
  }

  async saveClientInformation(info: StoredOAuthClientInformation): Promise<void> {
    await this.write({ ...this.read(), client: info as StoredOAuth["client"] });
  }

  tokens(): StoredOAuthTokens | undefined {
    return this.read().tokens as StoredOAuthTokens | undefined;
  }

  async saveTokens(tokens: StoredOAuthTokens): Promise<void> {
    await this.write({ ...this.read(), tokens: tokens as StoredOAuth["tokens"] });
  }

  redirectToAuthorization(url: URL): void {
    // The daemon never opens a browser itself: the overlay opens the URL it gets from oauth/start.
    this.authorizationUrl = url;
  }

  saveCodeVerifier(v: string): void {
    this.verifier = v;
  }

  codeVerifier(): string {
    if (this.verifier === undefined) throw new Error("no PKCE verifier for this flow");
    return this.verifier;
  }

  saveDiscoveryState(s: OAuthDiscoveryState): void {
    this.discovery = s;
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.discovery;
  }

  async invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): Promise<void> {
    if (scope === "verifier") this.verifier = undefined;
    else if (scope === "discovery") this.discovery = undefined;
    else if (scope === "all") {
      this.stored = undefined;
      await this.secrets.delete(oauthAccount(this.connectorId));
    } else {
      const cur = { ...this.read() };
      if (scope === "tokens") delete cur.tokens;
      else delete cur.client;
      await this.write(cur);
    }
  }
}

/**
 * The provider used by BACKGROUND connects: sends the stored access token and, on 401, only
 * tries a refresh (when a refresh token exists). It never starts an interactive flow or a
 * dynamic client registration; any 401 it cannot fix surfaces as UnauthorizedError, which
 * the manager maps to `needs_auth`. Interactive sign-in is POST /connectors/:id/oauth/start.
 */
export function backgroundAuthProvider(oauth: ConnectorOAuthProvider, fetchFn?: typeof globalThis.fetch): AuthProvider {
  return {
    token: async () => oauth.tokens()?.access_token,
    async onUnauthorized(ctx) {
      if (oauth.tokens()?.refresh_token && oauth.clientInformation()) {
        const r = await auth(oauth, { serverUrl: ctx.serverUrl, fetchFn: fetchFn ?? ctx.fetchFn }).catch(() => "REDIRECT" as const);
        if (r === "AUTHORIZED") return;
      }
      throw new UnauthorizedError("sign-in required");
    },
  };
}

export interface PendingFlow {
  connectorId: string;
  provider: ConnectorOAuthProvider;
  serverUrl: string;
  expiresAt: number;
}

/** One-time OAuth `state` values: bound to a connector, 10 min TTL, consumed on first use. */
export class PendingOAuthFlows {
  private readonly flows = new Map<string, PendingFlow>();
  constructor(private readonly now: () => number = Date.now) {}

  add(state: string, flow: Omit<PendingFlow, "expiresAt">): void {
    this.prune();
    this.flows.set(state, { ...flow, expiresAt: this.now() + OAUTH_STATE_TTL_MS });
  }

  /** Forget every pending flow of a connector (removed or disconnected): its callback then fails. */
  dropFor(connectorId: string): void {
    for (const [k, f] of this.flows) if (f.connectorId === connectorId) this.flows.delete(k);
  }

  /** Returns the flow once; a second call with the same state, or an expired one, gets undefined. */
  take(state: string): PendingFlow | undefined {
    const f = this.flows.get(state);
    this.flows.delete(state);
    if (!f || f.expiresAt <= this.now()) return undefined;
    return f;
  }

  private prune(): void {
    const t = this.now();
    for (const [k, f] of this.flows) if (f.expiresAt <= t) this.flows.delete(k);
  }
}
