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
import { registerSecret } from "@agentic/kernel";

export const OAUTH_CALLBACK_PATH = "/connectors/oauth/callback";
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

const StoredOAuth = z.object({
  tokens: z.object({ access_token: z.string(), token_type: z.string() }).passthrough().optional(),
  client: z.object({ client_id: z.string() }).passthrough().optional(),
});
type StoredOAuth = z.infer<typeof StoredOAuth>;

function registerOAuthSecrets(stored: StoredOAuth): void {
  for (const part of [stored.tokens, stored.client] as Array<Record<string, unknown> | undefined>) {
    for (const name of ["access_token", "refresh_token", "id_token", "client_secret"]) {
      const v = part?.[name];
      if (typeof v === "string") registerSecret(v, { remote: true });
    }
  }
}

export class SavedSignInUnreadableError extends UnauthorizedError {
  constructor() {
    super("the saved sign-in could not be read; sign in again");
  }
}

export class ConnectorOAuthProvider implements OAuthClientProvider {
  authorizationUrl: URL | undefined;
  private verifier: string | undefined;
  private discovery: OAuthDiscoveryState | undefined;
  private stored: StoredOAuth | undefined;
  private unreadable = false;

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
    return this.flowState ?? crypto.randomUUID();
  }

  private read(): StoredOAuth {
    this.stored ??= this.parseStored();
    return this.stored;
  }

  get savedSignInUnreadable(): boolean {
    this.read();
    return this.unreadable;
  }

  private parseStored(): StoredOAuth {
    this.unreadable = false;
    const raw = this.secrets.get(oauthAccount(this.connectorId));
    if (raw === undefined) return {};
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return this.reportUnreadable("not JSON");
    }
    const parsed = StoredOAuth.safeParse(json);
    if (!parsed.success) return this.reportUnreadable("unexpected shape");
    registerOAuthSecrets(parsed.data);
    return parsed.data;
  }

  private reportUnreadable(why: string): StoredOAuth {
    this.unreadable = true;
    console.error(`[connectors] the saved sign-in of ${this.connectorId} could not be read (${why}); the next sign-in replaces it`);
    return {};
  }

  private async write(next: StoredOAuth): Promise<void> {
    this.stored = undefined;
    registerOAuthSecrets(next);
    const ok = await this.secrets.set(oauthAccount(this.connectorId), JSON.stringify(next));
    if (!ok) console.error(`[connectors] could not store OAuth credentials for ${this.connectorId} in the Keychain`);
  }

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

export function backgroundAuthProvider(oauth: ConnectorOAuthProvider, fetchFn?: typeof globalThis.fetch): AuthProvider {
  return {
    token: async () => oauth.tokens()?.access_token,
    async onUnauthorized(ctx) {
      if (oauth.tokens()?.refresh_token && oauth.clientInformation()) {
        const r = await auth(oauth, { serverUrl: ctx.serverUrl, fetchFn: fetchFn ?? ctx.fetchFn }).catch(() => "REDIRECT" as const);
        if (r === "AUTHORIZED") return;
      }
      throw oauth.savedSignInUnreadable ? new SavedSignInUnreadableError() : new UnauthorizedError("sign-in required");
    },
  };
}

export interface PendingFlow {
  connectorId: string;
  provider: ConnectorOAuthProvider;
  serverUrl: string;
  expiresAt: number;
}

export class PendingOAuthFlows {
  private readonly flows = new Map<string, PendingFlow>();
  constructor(private readonly now: () => number = Date.now) {}

  add(state: string, flow: Omit<PendingFlow, "expiresAt">): void {
    this.prune();
    this.flows.set(state, { ...flow, expiresAt: this.now() + OAUTH_STATE_TTL_MS });
  }

  dropFor(connectorId: string): void {
    for (const [k, f] of this.flows) if (f.connectorId === connectorId) this.flows.delete(k);
  }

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
