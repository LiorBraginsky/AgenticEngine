import { dlopen } from "bun:ffi";
import { hostPlatform } from "./host.js";

const PATH_BYTES = 4097;
const libc = dlopen(hostPlatform() === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", { realpath: { args: ["ptr", "ptr"], returns: "ptr" } });

export function realPath(path: string): string | undefined {
  if (path === "" || path.includes("\0")) return undefined;
  const found = Buffer.alloc(PATH_BYTES);
  if (libc.symbols.realpath(Buffer.from(`${path}\0`), found) === null) return undefined;
  return found.toString("utf8", 0, found.indexOf(0));
}
