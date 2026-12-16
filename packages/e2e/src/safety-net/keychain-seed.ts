/**
 * Preload for a daemon child process (S8): puts items into that process's in-memory fake Keychain
 * (test-setup/fake-keychain.ts, installed by test-setup/child-isolation.ts, which BUN_OPTIONS
 * loads before this file), so the daemon starts on a Keychain that already holds an installation's
 * items. The items come from the JSON file named by SAFETY_NET_KEYCHAIN_SEED. The real Keychain
 * is never reached: without the fake installed this file throws instead of seeding anything.
 */
import { readFileSync } from "node:fs";
import { testKeychain } from "../../../../apps/daemon/domains/secrets/cloud-secrets.js";

export interface SeedItem {
  service: string;
  account: string;
  value: string;
}

const file = process.env["SAFETY_NET_KEYCHAIN_SEED"];
if (file !== undefined && file !== "") {
  const fake = testKeychain();
  if (fake === undefined) throw new Error("[safety-net] no fake Keychain in this process: refusing to seed");
  const items = JSON.parse(readFileSync(file, "utf8")) as SeedItem[];
  for (const item of items) {
    const r = await fake.set(item.service, item.account, item.value);
    if (!r.ok) throw new Error(`[safety-net] the fake Keychain refused ${item.account}: ${r.detail}`);
  }
}
