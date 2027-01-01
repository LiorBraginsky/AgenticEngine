import "./platform/test-isolation-guard.js";
export { TokenStore } from "./auth/token-store.js";
export { isOriginAllowed } from "./http/origin.js";
export { MAX_REPLY_BYTES, readCapped, readJsonBody, type FetchFn, type JsonBody } from "./http/read-capped.js";
export { hostAddresses, pinnedGet, type HostAddress, type PinnedGetOptions, type PinnedReply } from "./http/pinned-get.js";
export { LOOPBACK_HOST, serve, type LoopbackServeOptions } from "./http/serve.js";
export {
  CALLER_GUARDED_HOST,
  createRouter,
  createSurfaceRouter,
  Upgrade,
  type Bindings,
  type CheckedBinding,
  type Fallback,
  type FallbackContext,
  type Handler,
  type HandleOptions,
  type HttpBinding,
  type HttpSurfaceBinding,
  type RouteContext,
  type Router,
  type SocketBinding,
  type SurfaceHandleOptions,
  type SocketSurfaceBinding,
  type SurfaceRouter,
  type TokenVerifier,
} from "./http/router.js";
export {
  _clearRegisteredSecrets,
  _setClockForTests,
  CUT_MARK,
  KEY_BLOCK_BEGIN,
  KEY_BLOCK_END,
  MAX_LINE_CHARS,
  readAhead,
  redact,
  REDACTED,
  registerConnectorValue,
  registerSecret,
} from "./log/redact.js";
export { DEFAULT_MAX_LOG_BYTES, fdIsFile, KEPT_LOGS, LogCap } from "./log/log-cap.js";
export type { TimedEntry, TraceEntry, TraceSink } from "./log/trace-types.js";
export { TurnTrace } from "./log/turn-trace.js";
export { background } from "./platform/background.js";
export { defaultDataDir, openDataDir, resolveDataDir } from "./platform/data-dir.js";
export { acquireLock, type Lock, type LockOpts } from "./platform/file-lock.js";
export { changedAt, ensureDir, isDirectory, moveFile, pathEntry, pathExists, readText, readTextAsync, readTextStart, realPath, removeFolder, writeFileAtomic, type PathEntry } from "./platform/files.js";
export { deleteUserFile, listFolder, listUserFolder, readUserFile, replaceUserFile, userFileFacts, type FolderEntry, type UserFile, type UserFileFacts } from "./platform/user-files.js";
export { DownloadError, downloadToFile, listFiles, removeFile, type DownloadOptions } from "./platform/download.js";
export { homeDir, hostEnv, hostExecPath, hostPlatform, ownProcessId, parentProcessId, tempDir } from "./platform/host.js";
export { keychainFind, keychainInteractive, keychainRemove, type KeychainFindProcess } from "./platform/keychain.js";
export { openDb, type Database, type DbOptions, type Statement } from "./platform/db.js";
export {
  markGroup,
  runProcess,
  startProcess,
  startProcessGroup,
  stopMarkedGroup,
  which,
  type ChildProcess,
  type GroupMark,
  type ProcessGroup,
  type StartOptions,
  type Stdio,
} from "./platform/process.js";
export {
  openSandbox,
  type Sandbox,
  type SandboxOpened,
  type SandboxOptions,
  type SandboxProblem,
  type SandboxStart,
} from "./platform/sandbox.js";
export { lineSplitter, serveStdioLines, writeStdout, type LineSplitOptions } from "./platform/stdio.js";
export {
  connectUnix,
  listenUnix,
  removeSocketFile,
  type UnixListener,
  type UnixSocket,
  type UnixSocketHandlers,
} from "./platform/unix-socket.js";
