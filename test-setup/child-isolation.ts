import { _installTestKeychain } from "../apps/daemon/domains/secrets/test-keychain.js";
import { createFakeKeychain } from "./fake-keychain.js";
import { installKeychainGuard } from "./keychain-guard.js";

installKeychainGuard();
_installTestKeychain(createFakeKeychain());
