const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa"];

const PRIVATE_V4: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
];

const isV4 = (host: string): boolean => /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
const v4Number = (ip: string): number => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);

function v6Groups(ip: string): number[] | undefined {
  let href: string;
  try {
    href = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  } catch {
    return undefined;
  }
  const [head = "", tail] = href.split("::");
  const groups = (s: string): number[] => (s === "" ? [] : s.split(":").map((g) => Number.parseInt(g, 16)));
  const left = groups(head);
  if (tail === undefined) return left;
  const right = groups(tail);
  return [...left, ...Array.from({ length: 8 - left.length - right.length }, () => 0), ...right];
}

export function isPublicIp(ip: string): boolean {
  if (isV4(ip)) {
    const n = v4Number(ip);
    return !PRIVATE_V4.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(v4Number(base) / 2 ** (32 - bits)));
  }
  const g = v6Groups(ip);
  if (g === undefined) return false;
  const [a = 0, b = 0] = g;
  if (a < 0x2000 || a > 0x3fff) return false;
  return !(a === 0x2001 && (b < 0x200 || b === 0xdb8)) && a !== 0x2002 && a !== 0x3fff;
}

export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  if (host.startsWith("[")) return !isPublicIp(host.slice(1, -1));
  if (isV4(host)) return !isPublicIp(host);
  return !host.includes(".") || LOCAL_SUFFIXES.some((s) => host.endsWith(s));
}

export function pageAddress(raw: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(raw.trim().replace(/^http:/i, "https:"));
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return undefined;
  url.hash = "";
  return url;
}

const ADDRESSES_MAX = 50;
const ADDRESS_IN_WORDS = /(?<![\p{L}\p{N}@._-])(?:https?:\/\/)?(?:[\p{L}\p{N}-]+\.)+\p{L}[\p{L}\p{N}-]+(?::\d+)?(?![\p{L}\p{N}@-])(?:[/?#][^\s<>"]*)?/giu;
const TEXT_BEFORE = /^(?:(?!\p{Script=Latin})[^\x21-\x7E])+-?(?=[a-z])/iu;
const TEXT_AFTER = /-?[^\x21-\x7E].*$/u;

function withoutEndMarks(address: string): string {
  let end = address.length;
  let unopened = address.split(")").length - address.split("(").length;
  while (end > 0) {
    const last = address[end - 1]!;
    if (last === ")" && unopened <= 0) break;
    if (!/[^\p{L}\p{N}/=&#_~%+$-]/u.test(last)) break;
    if (last === ")") unopened--;
    if (last === "(") unopened++;
    end--;
  }
  return address.slice(0, end);
}

export function addressesIn(words: string): string[] {
  const found = new Set<string>();
  for (const [match] of words.matchAll(ADDRESS_IN_WORDS)) {
    for (const part of [match, match.replace(TEXT_BEFORE, "").replace(TEXT_AFTER, "")]) {
      const url = pageAddress(/^https?:/i.test(part) ? withoutEndMarks(part) : `https://${withoutEndMarks(part)}`);
      if (url !== undefined && url.hostname.includes(".")) found.add(url.href);
      if (found.size === ADDRESSES_MAX) return [...found];
    }
  }
  return [...found];
}

function leadsTo(asked: URL, known: URL): boolean {
  if (asked.href === known.href) return true;
  if (asked.origin !== known.origin || asked.href.includes("?")) return false;
  const parent = asked.pathname.endsWith("/") ? asked.pathname : `${asked.pathname}/`;
  return known.pathname.startsWith(parent) || known.pathname === asked.pathname;
}

export function isKnownAddress(asked: URL, known: readonly string[]): boolean {
  return known.some((raw) => {
    const url = pageAddress(raw);
    return url !== undefined && leadsTo(asked, url);
  });
}
