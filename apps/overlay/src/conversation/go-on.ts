import { DENY_TOOL, STOP_WORK_TOOL } from "@agentic/contracts";
import { callAppTool, type ConnectorsApiDeps } from "../connectors/connectors-api.js";
import { FIRST_PARTY_CONNECTOR_ID } from "../apps/app-host.js";
import { button, el } from "../ui/ds.js";

const FREE_WAIT_MS = 35_000;
const LOOK_AGAIN_MS = 100;

export async function untilFree(busy: () => boolean, waitMs = FREE_WAIT_MS): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  while (busy() && Date.now() < deadline) await new Promise((r) => setTimeout(r, LOOK_AGAIN_MS));
  return !busy();
}

export const allowsMore = (tool: string): boolean => tool !== DENY_TOOL;

export async function stopWork(deps: ConnectorsApiDeps): Promise<void> {
  await callAppTool(deps, { connector_id: FIRST_PARTY_CONNECTOR_ID, tool_name: STOP_WORK_TOOL, arguments: {} });
}

export function stopRow(stop: () => void): HTMLElement {
  const stopButton = button("Stop", { onClick: () => {
    stopButton.disabled = true;
    stop();
  } });
  return el("div", "color-picker-widget work-stop", [el("span", undefined, ["Engine goes on with your request"]), stopButton]);
}
