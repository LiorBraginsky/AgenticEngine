/**
 * The card's action button (rituals thread owns the body of this file: spec
 * proactivity-speak-first D1, "action is passed through to the card").
 *
 * start_ritual: POST /rituals/runs/<id>/start (token as Bearer), then submit the returned opening
 * as the first user turn. open_commitments: open the palette on the commitments list. Until the
 * rituals daemon routes exist, a failed call returns false and the card says so.
 */
import type { ProactiveAction, ProactiveApiDeps } from "./api.js";

export interface ActionHost {
  /** Open the palette and send `text` as the user's first turn. */
  submitText(text: string): void;
  /** Open the palette on the commitments list. */
  openCommitments(): void;
}

export async function startProactiveAction(action: ProactiveAction, api: ProactiveApiDeps, host: ActionHost): Promise<boolean> {
  if (action.kind === "open_commitments") {
    host.openCommitments();
    return true;
  }
  try {
    const res = await api.fetchFn(`${api.baseUrl}/rituals/runs/${encodeURIComponent(action.runId)}/start`, {
      method: "POST",
      headers: { Authorization: `Bearer ${api.token}`, "content-type": "application/json" },
      body: "{}",
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { opening?: unknown };
    if (typeof body.opening !== "string" || body.opening.length === 0 || body.opening.length > 4000) return false;
    host.submitText(body.opening);
    return true;
  } catch {
    return false;
  }
}
