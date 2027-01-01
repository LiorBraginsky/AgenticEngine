import { AppBridge, PostMessageTransport, type McpUiHostContext, type McpUiStyles } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { AppPayload } from "@agentic/protocol";
import { buildAppCsp, buildAppSrcdoc } from "./app-csp.js";
import {
  parseCallToolResult, refuseAppRequest, routeAppToolCall, routeOpenLink,
  type AppRouterApi, type AppCallToolResult,
} from "./bridge-routing.js";
import { clampAppFrameHeight } from "../lifecycle/measure-height.js";
import { closeButton } from "../widgets/card-chrome.js";

export const APP_SANDBOX = "allow-scripts";
export const APP_FRAME_INITIAL_HEIGHT = 160;
export const FIRST_PARTY_CONNECTOR_ID = "engine";
const HOST_SHELL_PX = 24;
const APP_FRAME_WIDTH = 304;

export interface AppHostDeps {
  api: AppRouterApi;
  onDismiss: () => void;
  onAnswered?: (tool: string) => void;
  onLayoutChange: () => void;
  screenHeight: () => number;
  prefersDark: () => boolean;
  cardColors?: () => Record<string, string>;
  hostVersion?: string;
}

export interface MountedApp {
  setText(content: string): void;
  refreshLook(): void;
  destroy(): void;
}

const themeNow = (deps: AppHostDeps): "light" | "dark" => (deps.prefersDark() ? "dark" : "light");

function hostContext(deps: AppHostDeps, firstParty: boolean): McpUiHostContext {
  const maxHeight = clampAppFrameHeight(Number.MAX_SAFE_INTEGER, deps.screenHeight(), 0);
  return {
    theme: themeNow(deps),
    displayMode: "inline",
    availableDisplayModes: ["inline"],
    platform: "desktop",
    containerDimensions: { width: APP_FRAME_WIDTH, maxHeight },
    ...(firstParty ? { styles: { variables: (deps.cardColors?.() ?? {}) as McpUiStyles } } : {}),
  };
}

export function mountApp(host: HTMLElement, app: AppPayload, deps: AppHostDeps): MountedApp {
  host.replaceChildren();

  const firstParty = app.connector_id === FIRST_PARTY_CONNECTOR_ID;

  const card = document.createElement("div");
  card.className = "color-picker-widget app-card";
  card.classList.toggle("app-card-first-party", firstParty);

  card.appendChild(closeButton(() => deps.onDismiss()));

  const header = document.createElement("div");
  header.className = "app-header";
  const title = document.createElement("div");
  title.className = "app-title";
  title.textContent = app.title.length > 0 ? app.title : app.tool_name;
  header.appendChild(title);
  if (!firstParty) {
    const source = document.createElement("span");
    source.className = "app-source";
    source.textContent = `via ${app.connector_id}`;
    source.title = `Shown by the "${app.connector_id}" connector`;
    header.appendChild(source);
  }
  card.appendChild(header);

  const textEl = document.createElement("div");
  textEl.className = "app-text";
  textEl.hidden = true;
  textEl.dir = "auto";
  card.appendChild(textEl);

  const iframe = document.createElement("iframe");
  iframe.className = "app-frame";
  iframe.setAttribute("sandbox", APP_SANDBOX);
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.title = title.textContent;
  iframe.style.height = `${APP_FRAME_INITIAL_HEIGHT}px`;
  iframe.style.colorScheme = firstParty ? themeNow(deps) : "light";
  card.appendChild(iframe);

  host.appendChild(card);

  let destroyed = false;
  let bridge: AppBridge | undefined;

  const showFailure = (message: string) => {
    if (destroyed) return;
    const err = document.createElement("div");
    err.className = "app-error";
    err.textContent = message;
    iframe.replaceWith(err);
    deps.onLayoutChange();
  };

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    const b = bridge;
    bridge = undefined;
    if (b !== undefined) void b.close().catch(() => {});
    iframe.remove();
  };

  const win = iframe.contentWindow;
  if (win === null) {
    showFailure("This app could not be shown.");
    return { setText: (c) => setText(c), refreshLook: () => {}, destroy };
  }

  const b = new AppBridge(
    null,
    { name: "Engine", version: deps.hostVersion ?? "0.1.0" },
    { openLinks: {}, serverTools: {} },
    { hostContext: hostContext(deps, firstParty) },
  );
  bridge = b;

  const routerDeps = { connectorId: app.connector_id, api: deps.api, ...(firstParty && deps.onAnswered ? { onDone: deps.onAnswered } : {}) };
  b.oncalltool = (params) => routeAppToolCall(routerDeps, params);
  b.onopenlink = (params) => routeOpenLink(routerDeps, params);
  b.onmessage = async () => refuseAppRequest("ui/message");
  b.onupdatemodelcontext = async () => refuseAppRequest("ui/update-model-context");
  b.onrequestteardown = () => deps.onDismiss();
  b.onsizechange = ({ height }) => {
    if (destroyed || typeof height !== "number") return;
    const reserved = HOST_SHELL_PX + Math.max(card.offsetHeight - iframe.offsetHeight, 0);
    iframe.style.height = `${clampAppFrameHeight(height, deps.screenHeight(), reserved)}px`;
    deps.onLayoutChange();
  };
  b.oninitialized = () => {
    if (destroyed) return;
    const result: AppCallToolResult = parseCallToolResult(app.tool_result)
      ?? { content: [{ type: "text", text: "The tool result could not be read." }], isError: true };
    void b.sendToolInput({ arguments: app.tool_input })
      .then(() => (destroyed ? undefined : b.sendToolResult(result)))
      .catch(() => {});
  };

  const transport = new PostMessageTransport(win, win);
  b.connect(transport)
    .then(() => {
      if (destroyed) return;
      iframe.srcdoc = buildAppSrcdoc(app.html, buildAppCsp(app.csp));
    })
    .catch(() => showFailure("This app could not be started."));

  function setText(content: string): void {
    if (destroyed) return;
    textEl.textContent = content;
    textEl.hidden = content.length === 0;
    deps.onLayoutChange();
  }

  function refreshLook(): void {
    if (destroyed || !firstParty || !iframe.isConnected) return;
    iframe.style.colorScheme = themeNow(deps);
    b.setHostContext(hostContext(deps, firstParty));
  }

  return { setText, refreshLook, destroy };
}
