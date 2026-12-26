import type { ProviderEntry } from "@agentic/contracts";
import type { ApiKeyName, ResolveOpts } from "../secrets/index.js";
import type { RoleTarget } from "./config.js";
import type { ModelPrice } from "./cost.js";
import type { RoleClientOptions, RoleCredential } from "./role-client.js";
import type { ModelClient, VendorModelList } from "./types.js";

export type ChatTransport = Omit<RoleClientOptions, "model" | "env">;

export type ChatRow = Omit<ProviderEntry, "vendor" | "connection" | "keyProvider">;

export type ChatAccess =
  | { kind: "key"; secret: ApiKeyName; label: string }
  | { kind: "sign-in"; check(opts?: ResolveOpts): RoleCredential }
  | { kind: "endpoint" };

export interface ChatConnection {
  id: string;
  access: ChatAccess;
  rows: readonly ChatRow[];
  create(target: RoleTarget, transport: ChatTransport): ModelClient;
  list?: VendorModelList;
  prices?: Readonly<Record<string, ModelPrice>>;
  priceChanges?: Readonly<Record<string, { fromUtc: number; price: ModelPrice }>>;
}
