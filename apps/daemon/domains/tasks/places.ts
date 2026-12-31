import { pathEntry, realPath } from "@agentic/kernel";
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from "node:path";

export interface Folder {
  path: string;
  ino: number;
}

export interface Place {
  path: string;
  exists: boolean;
  isFolder: boolean;
  folders: readonly Folder[];
}

export interface Surroundings {
  home: string;
  dataDir: Place;
}

const SYSTEM_FOLDERS = [
  "/applications",
  "/bin",
  "/boot",
  "/cores",
  "/dev",
  "/etc",
  "/lib",
  "/lib64",
  "/library",
  "/opt",
  "/private/etc",
  "/private/var",
  "/proc",
  "/run",
  "/sbin",
  "/sys",
  "/system",
  "/usr",
  "/var",
];
const CONTAINERS = ["/", "/private", "/users", "/home", "/volumes"];
const CLOUD_FOLDERS = ["Library/CloudStorage/", "Library/Mobile Documents/com~apple~CloudDocs/"];

export const isUnder = (path: string, folder: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

export function placeOf(raw: string, home: string): Place | undefined {
  const expanded = raw === "~" ? home : raw.startsWith("~/") ? join(home, raw.slice(2)) : raw;
  if (!isAbsolute(expanded) || expanded.includes("\0")) return undefined;
  const asked = normalize(expanded).replace(/(.)\/+$/, "$1");
  let base = asked;
  while (pathEntry(base) === undefined && dirname(base) !== base) base = dirname(base);
  const real = realPath(base);
  const entry = real === undefined ? undefined : pathEntry(real);
  if (real === undefined || entry === undefined) return undefined;
  const exists = base === asked;
  if (!exists && entry.kind !== "folder") return undefined;
  const path = exists ? real : join(real, relative(base, asked));
  if (path.startsWith("/.")) return undefined;
  const folders: Folder[] = [];
  for (let at = entry.kind === "folder" ? real : dirname(real); ; at = dirname(at)) {
    const folder = pathEntry(at);
    if (folder?.kind !== "folder") return undefined;
    folders.push({ path: at, ino: folder.ino });
    if (dirname(at) === at) break;
  }
  return { path, exists, isFolder: exists && entry.kind === "folder", folders };
}

export function folderShown(raw: string, home: string): string | undefined {
  const path = normalize(raw === "~" || raw.startsWith("~/") ? join(home, raw.slice(1)) : raw);
  const inside = path.startsWith("/Volumes/") ? path.slice("/Volumes/".length) : isUnder(path, home) ? relative(home, path) : basename(dirname(path));
  return inside.split(sep)[0] || undefined;
}

const ASKED_ABOUT = ["Desktop", "Documents", "Downloads", "Library", "Movies", "Music", "Pictures"];

const isUnderAnyCase = (path: string, folder: string): boolean => isUnder(path.toLowerCase(), folder.toLowerCase());

export function systemAsksAbout(path: string, home: string): boolean {
  const real = realPath(home) ?? home;
  return isUnderAnyCase(path, "/Volumes") || ASKED_ABOUT.some((name) => isUnderAnyCase(path, join(real, name)));
}

export const foldersStand = (place: Place): boolean => place.folders.every(({ path, ino }) => pathEntry(path)?.ino === ino);

export function inCloudFolder(path: string, home: string): boolean {
  return CLOUD_FOLDERS.some((c) => `${path}/`.startsWith(join(home, c)) && `${path}/` !== join(home, "Library/CloudStorage/"));
}

export function isClosedFolder(path: string, home: string): boolean {
  if (isUnderAnyCase(home, path)) return true;
  if (isUnderAnyCase(path, home)) {
    const first = path.slice(home.length).replace(/^\//, "").split(sep)[0] ?? "";
    return first.startsWith(".") || (first.toLowerCase() === "library" && !inCloudFolder(path, home));
  }
  const lower = path.toLowerCase();
  return CONTAINERS.includes(lower) || SYSTEM_FOLDERS.some((s) => isUnder(lower, s));
}

export function isClosedFile(path: string, home: string): boolean {
  const folder = dirname(path);
  if (folder === home) return isClosedFolder(path, home);
  return isClosedFolder(folder, home);
}

export function inDataDir(place: Place, dataDir: Place): boolean {
  const ino = dataDir.isFolder ? dataDir.folders[0]?.ino : undefined;
  return isUnder(place.path, dataDir.path) || (ino !== undefined && place.folders.some((f) => f.ino === ino));
}
