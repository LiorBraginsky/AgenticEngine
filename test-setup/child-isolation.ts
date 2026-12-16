/**
 * Preload for the test process and for every process a test starts (no bun:test import, so a
 * plain `bun file.ts` child can load it). test-isolation.ts imports it; children get it through
 * BUN_OPTIONS, which test-setup/keychain-guard.ts puts in every child's env.
 *
 *   1. Spawning `security` throws (test-setup/keychain-guard.ts), here and in this process's
 *      children, whatever env they are given.
 *   2. Every secrets store that is not handed a backend uses the in-memory fake
 *      (test-setup/fake-keychain.ts), one set of items per entry file.
 *
 * Bun evaluates a module once per process, so a `bun test` child that loads it both from
 * bunfig.toml (through test-isolation.ts) and from BUN_OPTIONS installs everything once.
 * In a `bun build --compile` binary the daemon's modules are bundled copies, so the fake below
 * does not reach them; the guard (and the temporary HOME from the parent) still does.
 */
import { _installTestKeychain } from "../apps/daemon/domains/secrets/cloud-secrets.js";
import { createFakeKeychain } from "./fake-keychain.js";
import { installKeychainGuard } from "./keychain-guard.js";

installKeychainGuard();
_installTestKeychain(createFakeKeychain());
