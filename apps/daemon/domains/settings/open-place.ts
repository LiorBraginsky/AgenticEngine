import { OpenPlaceRequest } from "@agentic/contracts";
import { ensureDir, hostPlatform, runProcess } from "@agentic/kernel";
import type { readJson } from "./http-routes.js";

const OPEN_TIMEOUT_MS = 4_000;

export type OpenFolder = (dir: string) => Promise<boolean>;

export const openFolderCommand = (dir: string): string[] => ["/usr/bin/open", "-a", "Finder", dir];

export const openFolderMacOS: OpenFolder = async (dir) => {
  if (hostPlatform() !== "darwin") return false;
  try {
    ensureDir(dir, { mode: 0o700 });
    const { code } = await runProcess(openFolderCommand(dir), { stdout: "ignore", timeoutMs: OPEN_TIMEOUT_MS });
    return code === 0;
  } catch {
    return false;
  }
};

export interface OpenPlaceDeps {
  logsDir: string | undefined;
  openFolder: OpenFolder | undefined;
  readJson: typeof readJson;
}

export function openPlaceRoute({ logsDir, openFolder, readJson: read }: OpenPlaceDeps): (req: Request) => Promise<Response> {
  return async (req) => {
    if (logsDir === undefined || openFolder === undefined) return Response.json({ error: "not_found" }, { status: 404 });
    const body = await read(req);
    if (!body.ok) return body.res;
    if (!OpenPlaceRequest.safeParse(body.body).success) return Response.json({ error: "bad_request" }, { status: 400 });
    return (await openFolder(logsDir)) ? new Response(null, { status: 204 }) : Response.json({ error: "not_opened" }, { status: 500 });
  };
}
