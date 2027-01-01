import { z } from "zod";
import { DENY_TOOL, STOP_WORK_TOOL, WORK_STATE_TOOL } from "@agentic/contracts";
import { callAppTool, type ConnectorsApiDeps } from "../connectors/connectors-api.js";
import { FIRST_PARTY_CONNECTOR_ID } from "../apps/app-host.js";
import { background } from "../lifecycle/background.js";
import { button, el } from "../ui/ds.js";

const FREE_WAIT_MS = 35_000;
const LOOK_AGAIN_MS = 100;

export async function untilFree(busy: () => boolean, waitMs = FREE_WAIT_MS): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  while (busy() && Date.now() < deadline) await new Promise((r) => setTimeout(r, LOOK_AGAIN_MS));
  return !busy();
}

export const allowsMore = (tool: string): boolean => tool !== DENY_TOOL;

const ask = (deps: ConnectorsApiDeps, tool_name: string) => callAppTool(deps, { connector_id: FIRST_PARTY_CONNECTOR_ID, tool_name, arguments: {} });

export async function stopWork(deps: ConnectorsApiDeps): Promise<boolean> {
  return (await ask(deps, STOP_WORK_TOOL)).kind === "ok";
}

const WorkState = z.object({ content: z.tuple([z.object({ text: z.enum(["on", "off"]) })]) });

export async function controlsNow(deps: ConnectorsApiDeps): Promise<boolean> {
  const state = await ask(deps, WORK_STATE_TOOL);
  return state.kind === "ok" && WorkState.safeParse(state.data).data?.content[0].text === "on";
}

export async function showStop(into: HTMLElement, sure: boolean, api: () => Promise<ConnectorsApiDeps>, onLayoutChange: () => void): Promise<void> {
  const row = stopRow(() => background(api().then(stopWork), "widget"));
  into.replaceChildren(...(sure ? [row] : []));
  if (sure || !(await controlsNow(await api())) || into.childElementCount > 0) return;
  into.replaceChildren(row);
  onLayoutChange();
}

export function stopRow(stop: () => void): HTMLElement {
  const stopButton = button("Stop", { onClick: () => {
    stopButton.disabled = true;
    stop();
  } });
  return el("div", "color-picker-widget work-stop", [el("span", undefined, ["Engine goes on with your request"]), stopButton]);
}
