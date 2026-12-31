import { dlopen } from "bun:ffi";
import { lstatSync } from "node:fs";
import { hostPlatform } from "./host.js";

const PATH_BYTES = 4097;
const DATA_VOLUME = "/System/Volumes/Data";
const libc = dlopen(hostPlatform() === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", { realpath: { args: ["ptr", "ptr"], returns: "ptr" } });

export function usualPath(path: string, volume = DATA_VOLUME): string {
  if (!path.toLowerCase().startsWith(`${volume.toLowerCase()}/`)) return path;
  const usual = path.slice(volume.length);
  const [here, there] = [path, usual].map((p) => lstatSync(p, { throwIfNoEntry: false }));
  return here !== undefined && here.ino === there?.ino && here.dev === there.dev ? usual : path;
}

export function realPath(path: string): string | undefined {
  if (path === "" || path.includes("\0")) return undefined;
  const found = Buffer.alloc(PATH_BYTES);
  if (libc.symbols.realpath(Buffer.from(`${path}\0`), found) === null) return undefined;
  return usualPath(found.toString("utf8", 0, found.indexOf(0)));
}
