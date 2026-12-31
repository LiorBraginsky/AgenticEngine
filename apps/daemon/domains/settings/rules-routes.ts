import { RuleAnswerRequest, RuleEditRequest } from "@agentic/contracts";
import type { HttpSurfaceBinding } from "@agentic/kernel";
import type { SettingChanges } from "./changes.js";
import type { RuleBook, RuleEdit } from "./rules.js";

const EDIT_MAX_BYTES = 1024 * 1024;

type ReadJson = (req: Request, maxBytes?: number) => Promise<{ ok: true; body: unknown } | { ok: false; res: Response }>;
type RuleRoutes = Pick<HttpSurfaceBinding<"settings">["routes"], "settings.rules" | "settings.rules-answer" | "settings.rules-edit">;

export function rulesRoutes(deps: { rules?: RuleBook; changes?: SettingChanges; readJson: ReadJson }): RuleRoutes {
  const { rules, changes, readJson } = deps;
  if (rules === undefined) {
    const missing = (): Response => Response.json({ error: "not_found" }, { status: 404 });
    return { "settings.rules": missing, "settings.rules-answer": missing, "settings.rules-edit": missing };
  }
  const view = (): Response => {
    try {
      const { notices, ...book } = rules.view();
      return Response.json({ ...book, notices: [...notices, ...(changes?.waiting() ?? [])] }, { headers: { "cache-control": "no-store" } });
    } catch (err) {
      console.error("[rules] could not read the rules file:", err instanceof Error ? err.name : "non-Error thrown");
      return Response.json({ error: "failed" }, { status: 500 });
    }
  };
  const after = (r: RuleEdit): Response => (r.ok ? view() : Response.json({ error: r.reason }, { status: 409 }));
  return {
    "settings.rules": view,
    "settings.rules-answer": async (req) => {
      const read = await readJson(req);
      if (!read.ok) return read.res;
      const asked = RuleAnswerRequest.safeParse(read.body);
      if (!asked.success) return badRequest();
      const { id, answer } = asked.data;
      return after(changes?.answer(id, answer) ?? rules.answer(id, answer));
    },
    "settings.rules-edit": async (req) => {
      const read = await readJson(req, EDIT_MAX_BYTES);
      if (!read.ok) return read.res;
      const asked = RuleEditRequest.safeParse(read.body);
      return asked.success ? after(rules.edit(asked.data.before, asked.data.text)) : badRequest();
    },
  };
}

const badRequest = (): Response => Response.json({ error: "bad_request" }, { status: 400 });
