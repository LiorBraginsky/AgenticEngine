/**
 * Where the daemon listens: the one source of its loopback address for the daemon, the overlay and
 * the tests. Pure data, no runtime imports. The Tauri shell's Rust constant (DAEMON_ADDR in
 * apps/overlay/src-tauri/src/sidecar.rs) is bound to the same values through
 * packages/contracts/fixtures/daemon-address.json, checked by tests on both sides.
 */

/** The daemon binds loopback only. */
export const DAEMON_HOST = "127.0.0.1";
export const DAEMON_PORT = 7777;

/** The daemon's HTTP origin. */
export const DAEMON_HTTP_BASE = `http://${DAEMON_HOST}:${DAEMON_PORT}`;
/** The daemon's WebSocket URL (the conversation socket, at the root path). */
export const DAEMON_WS_URL = `ws://${DAEMON_HOST}:${DAEMON_PORT}`;
