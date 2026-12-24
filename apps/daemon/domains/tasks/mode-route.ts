import { TaskModeRequest, type TaskModeReply, type TaskRefusal } from "@agentic/contracts";
import { readJsonBody, type Handler } from "@agentic/kernel";

const MAX_BODY_BYTES = 1024;

export interface ModeRouteDeps {
  save: (mode: TaskModeRequest["mode"]) => boolean;
  allowedFolders: () => number;
}

const refuse = (error: TaskRefusal["error"], status: number): Response => Response.json({ error } satisfies TaskRefusal, { status });

export function modeRoute({ save, allowedFolders }: ModeRouteDeps): Handler {
  return async (req) => {
    const read = await readJsonBody(req, { maxBytes: MAX_BODY_BYTES });
    if (!read.ok) return read.error === "too_large" ? refuse("too_large", 413) : refuse("bad_body", 400);
    const body = TaskModeRequest.safeParse(read.body);
    if (!body.success) return refuse("bad_body", 400);
    if (!save(body.data.mode)) return refuse("not_saved", 500);
    return Response.json({ mode: body.data.mode, allowedFolders: allowedFolders() } satisfies TaskModeReply);
  };
}
