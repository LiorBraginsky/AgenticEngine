import "./test-isolation-guard.js";
import { constants, fstatSync, lstatSync, readdirSync, renameSync, rmSync, unlinkSync, type BigIntStats } from "node:fs";
import { mkdir, open, readdir } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { background } from "./background.js";
import { pathEntry, realPath, type PathEntry } from "./files.js";
import { homeDir } from "./host.js";

export interface UserFileFacts {
  mode: number;
  size: number;
  stamp: string;
}

export type UserFile = ({ bytes: Uint8Array } & UserFileFacts) | { problem: "missing" | "not_a_file" | "too_large" | "moved" };

const DEPTH = 3;
const lastIn = new Map<string, Promise<unknown>>();

function topFolder(path: string): string {
  const home = realPath(homeDir()) ?? homeDir();
  const depth = path.startsWith(home + sep) ? home.split(sep).length : DEPTH;
  return path.split(sep).slice(0, depth + 1).join(sep);
}

async function inTurn<T>(path: string, work: () => Promise<T>): Promise<T> {
  const folder = topFolder(path);
  const turn = (lastIn.get(folder) ?? Promise.resolve()).then(work);
  const settled = turn.then(() => undefined, () => undefined);
  lastIn.set(folder, settled);
  try {
    return await turn;
  } finally {
    if (lastIn.get(folder) === settled) lastIn.delete(folder);
  }
}

const factsOf = (s: BigIntStats): UserFileFacts => ({ mode: Number(s.mode) & 0o777, size: Number(s.size), stamp: `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` });

export function userFileFacts(path: string): UserFileFacts | undefined {
  const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return s?.isFile() === true ? factsOf(s) : undefined;
}

export function readUserFile(path: string, maxBytes: number): Promise<UserFile> {
  return inTurn(path, async () => {
    const entry = pathEntry(path);
    if (entry === undefined) return { problem: "missing" };
    if (entry.kind !== "file") return { problem: "not_a_file" };
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = fstatSync(file.fd, { bigint: true });
      if (!opened.isFile()) return { problem: "not_a_file" };
      if (realPath(path) !== path || pathEntry(path)?.ino !== Number(opened.ino)) return { problem: "moved" };
      const facts = factsOf(opened);
      if (facts.size > maxBytes) return { problem: "too_large" };
      const bytes = new Uint8Array(facts.size);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await file.read(bytes, length, bytes.length - length, null);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      return { bytes: bytes.subarray(0, length), ...facts };
    } finally {
      await file.close();
    }
  });
}

export interface ReplaceOptions {
  mode: number | undefined;
  seen: string | undefined;
  signal?: AbortSignal;
  stillAllowed?: () => boolean;
}

export function replaceUserFile(path: string, text: string, { mode, seen, signal, stillAllowed = () => true }: ReplaceOptions): Promise<boolean> {
  return inTurn(path, async () => {
    const stopped = (): boolean => signal?.aborted === true;
    if (stopped()) return false;
    const folder = dirname(path);
    let standing = folder;
    while (pathEntry(standing) === undefined && dirname(standing) !== standing) standing = dirname(standing);
    if (realPath(standing) !== standing) return false;
    await mkdir(folder, { recursive: true });
    const temp = join(folder, `.${basename(path).slice(0, 60)}.${crypto.randomUUID()}.tmp`);
    const file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode ?? 0o666);
    let placed = false;
    try {
      const bytes = new TextEncoder().encode(text);
      for (let at = 0; at < bytes.length; ) at += (await file.write(bytes, at)).bytesWritten;
      if (mode !== undefined) await file.chmod(mode);
      await file.sync();
      const asSeen = seen === undefined ? pathEntry(path) === undefined : userFileFacts(path)?.stamp === seen;
      if (!stopped() && stillAllowed() && asSeen && realPath(folder) === folder && pathEntry(temp)?.ino === fstatSync(file.fd).ino) {
        renameSync(temp, path);
        placed = true;
      }
      return placed;
    } finally {
      if (!placed) rmSync(temp, { force: true });
      background(file.close(), "files");
    }
  });
}

export function deleteUserFile(path: string, seen: string): boolean {
  if (realPath(path) !== path || userFileFacts(path)?.stamp !== seen) return false;
  unlinkSync(path);
  return true;
}

export interface FolderEntry {
  name: string;
  kind: PathEntry["kind"];
  bytes: number;
}

const entriesOf = (path: string, names: string[]): FolderEntry[] =>
  names.sort().flatMap((name) => {
    try {
      const s = lstatSync(join(path, name));
      const kind = s.isFile() ? "file" : s.isDirectory() ? "folder" : s.isSymbolicLink() ? "link" : "other";
      return [{ name, kind, bytes: s.size } as const];
    } catch {
      return [];
    }
  });

export function listFolder(path: string): FolderEntry[] {
  return entriesOf(path, readdirSync(path));
}

export function listUserFolder(path: string): Promise<FolderEntry[]> {
  return inTurn(path, async () => entriesOf(path, await readdir(path)));
}
