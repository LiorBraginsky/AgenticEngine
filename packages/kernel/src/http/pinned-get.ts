import { lookup } from "node:dns/promises";
import { request } from "node:https";
import type { LookupAddress } from "node:dns";

export type HostAddress = LookupAddress;

export interface PinnedReply {
  status: number;
  header: (name: string) => string | undefined;
  body: Uint8Array;
  cut: boolean;
}

export interface PinnedGetOptions {
  addresses: readonly HostAddress[];
  headers: Readonly<Record<string, string>>;
  maxBytes: number;
  signal: AbortSignal;
  ca?: string;
}

export function hostAddresses(hostname: string): Promise<HostAddress[]> {
  return lookup(hostname, { all: true, verbatim: true });
}

export function pinnedGet(url: URL, { addresses, headers, maxBytes, signal, ca }: PinnedGetOptions): Promise<PinnedReply> {
  const [first] = addresses;
  if (first === undefined) return Promise.reject(new Error("no address to connect to"));
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "GET",
        agent: false,
        headers,
        signal,
        ...(ca === undefined ? {} : { ca }),
        lookup: (_host, options, done) => {
          if (options.all === true) done(null, [...addresses]);
          else done(null, first.address, first.family);
        },
      },
      (res) => {
        const chunks: Uint8Array[] = [];
        let total = 0;
        const finish = (cut: boolean): void => {
          const header = (name: string): string | undefined => {
            const value = res.headers[name];
            return Array.isArray(value) ? value[0] : value;
          };
          resolve({ status: res.statusCode ?? 0, header, body: Buffer.concat(chunks), cut });
        };
        res.on("data", (chunk: Buffer) => {
          const room = maxBytes - total;
          if (room <= 0) return;
          chunks.push(chunk.subarray(0, room));
          total += Math.min(chunk.length, room);
          if (chunk.length <= room) return;
          finish(true);
          req.destroy();
        });
        res.on("end", () => finish(false));
        res.on("error", reject);
        res.on("aborted", () => reject(new Error("the connection was cut")));
      },
    );
    req.on("error", reject);
    req.end();
  });
}
