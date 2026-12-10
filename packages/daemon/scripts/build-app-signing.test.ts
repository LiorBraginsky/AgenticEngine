import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { LOCAL_SIGNING_NAME, TAURI_APPLE_VARS, chooseSigningIdentity, findIdentityHash, signingEnv } from "./build-app-signing.js";

const HASH = "0123456789ABCDEF0123456789ABCDEF01234567";
const OTHER = "FEDCBA9876543210FEDCBA9876543210FEDCBA98";
const listing = (...lines: string[]): string =>
  [...lines, `     ${lines.length} valid identities found`, ""].join("\n");

test("findIdentityHash picks the SHA-1 of the identity with exactly our name", () => {
  const out = listing(
    `  1) ${OTHER} "Apple Development: someone@example.com (TEAMID1234)"`,
    `  2) ${HASH} "${LOCAL_SIGNING_NAME}"`,
  );
  expect(findIdentityHash(out)).toBe(HASH);
});

test("findIdentityHash ignores a name that only contains ours, and an empty listing", () => {
  expect(findIdentityHash(listing(`  1) ${OTHER} "${LOCAL_SIGNING_NAME} (old)"`))).toBeNull();
  expect(findIdentityHash("     0 valid identities found\n")).toBeNull();
});

test("an identity the caller set in APPLE_SIGNING_IDENTITY wins over the local certificate", () => {
  const out = listing(`  1) ${HASH} "${LOCAL_SIGNING_NAME}"`);
  expect(chooseSigningIdentity({ APPLE_SIGNING_IDENTITY: "Developer ID Application: X" }, out))
    .toEqual({ identity: "Developer ID Application: X", source: "env" });
});

test("the local certificate is used when present, by hash", () => {
  expect(chooseSigningIdentity({}, listing(`  1) ${HASH} "${LOCAL_SIGNING_NAME}"`)))
    .toEqual({ identity: HASH, source: "local-cert" });
});

test("no certificate (CI, Linux, setup not run) keeps today's ad-hoc build", () => {
  expect(chooseSigningIdentity({}, null)).toEqual({ identity: null, source: "ad-hoc" });
  expect(chooseSigningIdentity({}, listing())).toEqual({ identity: null, source: "ad-hoc" });
  expect(chooseSigningIdentity({ APPLE_SIGNING_IDENTITY: "" }, null)).toEqual({ identity: null, source: "ad-hoc" });
});

test("AGENTIC_SIGNING=adhoc opts out even when the certificate exists", () => {
  const out = listing(`  1) ${HASH} "${LOCAL_SIGNING_NAME}"`);
  expect(chooseSigningIdentity({ AGENTIC_SIGNING: "adhoc" }, out)).toEqual({ identity: null, source: "ad-hoc" });
});

// A Bun-compiled sidecar needs the JIT, which the hardened runtime forbids without entitlements;
// the hardened runtime only matters for notarization, which local builds do not do.
test("the bundle config turns the hardened runtime off for identity-signed local builds", () => {
  const conf = JSON.parse(
    readFileSync(resolve(import.meta.dir, "../../../apps/overlay/src-tauri/tauri.bundle.conf.json"), "utf8"),
  ) as { bundle?: { macOS?: { hardenedRuntime?: unknown } } };
  expect(conf.bundle?.macOS?.hardenedRuntime).toBe(false);
});

test("signingEnv: the local certificate drops Tauri's notarization and certificate-import variables", () => {
  const env = { PATH: "/bin", APPLE_ID: "a@example.com", APPLE_TEAM_ID: "T", APPLE_CERTIFICATE: "x", APPLE_CERTIFICATE_PASSWORD: "y" };
  const out = signingEnv({ identity: HASH, source: "local-cert" }, env);
  expect(out["APPLE_SIGNING_IDENTITY"]).toBe(HASH);
  expect(out["PATH"]).toBe("/bin");
  for (const k of TAURI_APPLE_VARS) expect(out[k]).toBeUndefined();
});

test("signingEnv: a caller-set identity keeps the caller's whole environment; ad hoc sets no identity", () => {
  const env = { APPLE_SIGNING_IDENTITY: "Developer ID Application: X", APPLE_ID: "a@example.com" };
  expect(signingEnv({ identity: env.APPLE_SIGNING_IDENTITY, source: "env" }, env)).toEqual(env);
  const adhoc = signingEnv({ identity: null, source: "ad-hoc" }, { AGENTIC_SIGNING: "adhoc", APPLE_SIGNING_IDENTITY: "Z" });
  expect(adhoc["APPLE_SIGNING_IDENTITY"]).toBeUndefined();
});
