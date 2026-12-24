import { RuleAnswerRequest, RuleEditRequest } from "@agentic/contracts";
import type { HttpSurfaceBinding } from "@agentic/kernel";
import type { RuleBook, RuleResult } from "./rules.js";

type ReadJson = (req: Request) => Promise<{ ok: true; body: unknown } | { ok: false; res: Response }>;
type RuleRoutes = Pick<HttpSurfaceBinding<"settings">["routes"], "settings.rules" | "settings.rules-answer" | "settings.rules-edit">;

export function rulesRoutes(deps: { rules?: RuleBook; readJson: ReadJson }): RuleRoutes {
  const { rules, readJson } = deps;
  if (rules === undefined) {
    const missing = (): Response => Response.json({ error: "not_found" }, { status: 404 });
    return { "settings.rules": missing, "settings.rules-answer": missing, "settings.rules-edit": missing };
  }
  const view = (): Response => {
    try {
      return Response.json(rules.view(), { headers: { "cache-control": "no-store" } });
    } catch (err) {
      console.error("[rules] could not read the rules file:", err instanceof Error ? err.name : "non-Error thrown");
      return Response.json({ error: "failed" }, { status: 500 });
    }
  };
  const after = (r: RuleResult): Response => (r.ok ? view() : Response.json({ error: r.reason }, { status: 409 }));
  return {
    "settings.rules": view,
    "settings.rules-answer": async (req) => {
      const read = await readJson(req);
      if (!read.ok) return read.res;
      const asked = RuleAnswerRequest.safeParse(read.body);
      return asked.success ? after(rules.answer(asked.data.id, asked.data.answer)) : badRequest();
    },
    "settings.rules-edit": async (req) => {
      const read = await readJson(req);
      if (!read.ok) return read.res;
      const asked = RuleEditRequest.safeParse(read.body);
      return asked.success ? after(rules.edit(asked.data.rule, asked.data.text)) : badRequest();
    },
  };
}

const badRequest = (): Response => Response.json({ error: "bad_request" }, { status: 400 });
