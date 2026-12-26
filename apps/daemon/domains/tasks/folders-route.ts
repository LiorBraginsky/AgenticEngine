import { FolderRemoveRequest, type AllowedFoldersReply, type TaskRefusal } from "@agentic/contracts";
import { readJsonBody, type Database, type Handler } from "@agentic/kernel";
import { allowedFolders, removeGrant } from "./grants.js";

const MAX_BODY_BYTES = 1024;

const refuse = (error: TaskRefusal["error"], status: number): Response => Response.json({ error } satisfies TaskRefusal, { status });
const listed = (db: Database): Response => Response.json({ folders: allowedFolders(db) } satisfies AllowedFoldersReply);

export const foldersRoute =
  (db: Database): Handler =>
  () =>
    listed(db);

export const folderRemoveRoute =
  (db: Database): Handler =>
  async (req) => {
    const read = await readJsonBody(req, { maxBytes: MAX_BODY_BYTES });
    if (!read.ok) return read.error === "too_large" ? refuse("too_large", 413) : refuse("bad_body", 400);
    const body = FolderRemoveRequest.safeParse(read.body);
    if (!body.success) return refuse("bad_body", 400);
    removeGrant(db, body.data.id);
    return listed(db);
  };
