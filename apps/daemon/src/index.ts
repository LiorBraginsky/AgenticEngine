import { main } from "./compose.js";

export { DAEMON_HTTP_IDLE_TIMEOUT_S, DAEMON_PORT, requestFailed, startDaemon } from "./compose.js";

if (import.meta.main) main();
