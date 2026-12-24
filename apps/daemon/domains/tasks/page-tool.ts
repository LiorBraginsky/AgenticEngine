import { hostAddresses, pinnedGet, type HostAddress, type PinnedReply } from "@agentic/kernel";
import { z } from "zod";
import { isPrivateHost, isPublicIp, pageAddress } from "./addresses.js";
import { REFUSALS } from "./decide.js";
import { decodePage, htmlText, linkTo, type PageText } from "./page-text.js";
import type { StepText } from "./texts.js";
import { BAD_CALL, part, readCall, type TaskTool } from "./tool.js";

export const PAGE_BYTES_MAX = 2 * 1024 * 1024;
const REDIRECTS_MAX = 5;
const PAGE_TIMEOUT_MS = 20_000;
const HEADERS = { accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.1", "accept-encoding": "identity", "user-agent": "Mozilla/5.0 (compatible; Engine)" };

const PageCall = z.strictObject({ url: z.string(), offset: z.number().int().nonnegative().optional() });

export interface PageNet {
  resolve: (hostname: string) => Promise<HostAddress[]>;
  get: (url: URL, addresses: readonly HostAddress[], signal: AbortSignal) => Promise<PinnedReply>;
}

const NET: PageNet = {
  resolve: hostAddresses,
  get: (url, addresses, signal) => pinnedGet(url, { addresses, signal, headers: HEADERS, maxBytes: PAGE_BYTES_MAX }),
};

type Fetched = { reply: PinnedReply; at: URL } | { problem: string };

function unlessStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(new Error("stopped"));
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

async function publicAddresses(url: URL, net: PageNet, signal: AbortSignal): Promise<HostAddress[] | undefined> {
  if (isPrivateHost(url.hostname)) return undefined;
  const literal = url.hostname.replace(/^\[|\]$/g, "");
  const found = isPublicIp(literal) ? [{ address: literal, family: literal.includes(":") ? 6 : 4 }] : await unlessStopped(net.resolve(url.hostname), signal);
  return found.length > 0 && found.every((a) => isPublicIp(a.address)) ? found : undefined;
}

async function follow(start: URL, net: PageNet, signal: AbortSignal): Promise<Fetched> {
  let at = start;
  for (let hop = 0; hop <= REDIRECTS_MAX; hop++) {
    const addresses = await publicAddresses(at, net, signal);
    if (addresses === undefined) return { problem: REFUSALS.private };
    const reply = await net.get(at, addresses, signal);
    const location = reply.status >= 300 && reply.status < 400 ? reply.header("location") : undefined;
    if (location === undefined) return { reply, at };
    const next = linkTo(location, at);
    if (next === undefined) return { problem: "The page sends to an address that cannot be opened." };
    at = next;
  }
  return { problem: "The page sends from one address to another too many times." };
}

const isText = (type: string): boolean => type === "" || /^(text\/|application\/(?:[\w.-]+\+)?(?:json|xml)\b|application\/xhtml)/.test(type);

function textOf(reply: PinnedReply, at: URL): PageText | string {
  if (reply.status < 200 || reply.status >= 300) return `The server answered with ${reply.status}, there is no page to read.`;
  if ((reply.header("content-encoding") ?? "identity") !== "identity") return "The server sent the page packed, it cannot be read.";
  const type = (reply.header("content-type") ?? "").toLowerCase();
  if (!isText(type)) return "This address holds something other than text.";
  const body = decodePage(reply.body, type);
  const isHtml = type.includes("html") || (type === "" && /^\s*</.test(body));
  return isHtml ? htmlText(body, at) : { text: body, urls: [] };
}

async function readPage(raw: string, offset: number, maxChars: number, net: PageNet, signal: AbortSignal, timeoutMs: number): Promise<StepText> {
  const url = pageAddress(raw);
  if (url === undefined) return { text: REFUSALS.address };
  const limited = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  let fetched: Fetched;
  try {
    fetched = await follow(url, net, limited);
  } catch {
    signal.throwIfAborted();
    return { text: limited.aborted ? "The page did not answer in time." : "The page could not be opened." };
  }
  if ("problem" in fetched) return { text: fetched.problem };
  const { reply, at } = fetched;
  const page = textOf(reply, at);
  if (typeof page === "string") return { text: page };
  const cut = reply.cut ? "\n[the page is over 2 MB, only its beginning was read]" : "";
  return { text: `${at.href}\n\n${part(page.text + cut, offset, maxChars - at.href.length)}`, urls: [...new Set([at.href, ...page.urls])] };
}

export function pageTool(net: PageNet = NET, timeoutMs = PAGE_TIMEOUT_MS): TaskTool {
  return {
    def: {
      name: "read_page",
      description: "Open a web page and read its text. Use addresses the person gave, search results, or links from pages you have read; other addresses are refused.",
      inputSchema: {
        type: "object",
        properties: { url: { type: "string" }, offset: { type: "integer", description: "Where to go on, when an earlier result was cut." } },
        required: ["url"],
      },
    },
    afterCrash: "repeat",
    prepare: (step) => {
      const call = readCall(PageCall, step);
      return call === undefined ? BAD_CALL : { action: { kind: "open", url: call.url }, target: "" };
    },
    run: async (step, { action, maxChars, signal }) => {
      const call = readCall(PageCall, step);
      if (call === undefined || action.kind !== "open") return { text: BAD_CALL.refused };
      return readPage(action.url, call.offset ?? 0, maxChars, net, signal, timeoutMs);
    },
  };
}
