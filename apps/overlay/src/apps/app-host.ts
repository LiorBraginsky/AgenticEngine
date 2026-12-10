/**
 * MCP App host for the widget window (Phase 3a spec D4).
 *
 * Renders one app card: a × Close control, the app title, an optional text reply slot (the turn's
 * show_text, which follows show_app), and the app itself in
 *   <iframe sandbox="allow-scripts" srcdoc="<CSP meta> + app html">
 * NEVER allow-same-origin / allow-top-navigation / allow-popups / allow-forms: the app runs in an
 * opaque origin and cannot read the overlay, its token or storage.
 *
 * The host ↔ app channel is AppBridge (ext-apps) over a PostMessageTransport whose target AND
 * accepted source are this iframe's contentWindow, so messages from any other window are dropped.
 * The bridge is created with a null MCP client: every request the app can make is handled here
 * (bridge-routing.ts) and goes through the daemon's token-gated routes.
 *
 * DOM via createElement/textContent only; the app HTML only ever reaches the iframe's srcdoc.
 */
import { AppBridge, PostMessageTransport, type McpUiHostContext } from "@modelcontextprotocol/ext-apps/app-bridge";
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
/**
 * The Engine's own first-party cards (the approval card, ADR-0022 §5). The id is reserved in the
 * daemon (packages/daemon/src/connectors/naming.ts), so no connector can claim it. Its constant
 * HTML paints its own colours for both themes, so it sits on the card's glass with no white frame.
 * Third-party apps keep the opaque white frame: they are styled for their own theme, and an
 * unstyled document on a transparent frame would draw black text on dark glass.
 */
export const FIRST_PARTY_CONNECTOR_ID = "engine";
/** Widget host shell padding (12px × 2), must match widget.css #widget-host. */
const HOST_SHELL_PX = 24;
/** Inner width available to the app: widget width 360 − host padding 24 − card padding 32. */
const APP_FRAME_WIDTH = 304;

export interface AppHostDeps {
  api: AppRouterApi;
  /** × / Escape / the app's own request-teardown. */
  onDismiss: () => void;
  /** Called after the card's height changed (size-changed, text added) so the window can resize. */
  onLayoutChange: () => void;
  screenHeight: () => number;
  /** The widget's effective theme: a pinned <html data-theme>, else macOS appearance. */
  prefersDark: () => boolean;
  hostVersion?: string;
}

export interface MountedApp {
  /** Show the turn's text reply inside the app card (show_text arriving after show_app). */
  setText(content: string): void;
  /** Close the bridge and remove the iframe. Idempotent. */
  destroy(): void;
}

function hostContext(deps: AppHostDeps, theme: "light" | "dark"): McpUiHostContext {
  const maxHeight = clampAppFrameHeight(Number.MAX_SAFE_INTEGER, deps.screenHeight(), 0);
  return {
    theme,
    displayMode: "inline",
    availableDisplayModes: ["inline"],
    platform: "desktop",
    containerDimensions: { width: APP_FRAME_WIDTH, maxHeight },
  };
}

export function mountApp(host: HTMLElement, app: AppPayload, deps: AppHostDeps): MountedApp {
  host.replaceChildren();

  const firstParty = app.connector_id === FIRST_PARTY_CONNECTOR_ID;
  const theme = deps.prefersDark() ? "dark" : "light";

  const card = document.createElement("div");
  card.className = "color-picker-widget app-card";
  card.classList.toggle("app-card-first-party", firstParty);

  card.appendChild(closeButton(() => deps.onDismiss()));

  // Header: what it is + which connector it comes from (third-party content, ADR-0021).
  const header = document.createElement("div");
  header.className = "app-header";
  const title = document.createElement("div");
  title.className = "app-title";
  title.textContent = app.title.length > 0 ? app.title : app.tool_name;
  header.appendChild(title);
  // The Engine's own card needs no "via" badge; every third-party card keeps it.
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
  card.appendChild(textEl);

  const iframe = document.createElement("iframe");
  iframe.className = "app-frame";
  iframe.setAttribute("sandbox", APP_SANDBOX);
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.title = title.textContent;
  iframe.style.height = `${APP_FRAME_INITIAL_HEIGHT}px`;
  // The frame's colour scheme matches what is behind the document. First-party: the widget theme,
  // the same theme the card paints in. Third-party: "light", like its white frame, so a document
  // that follows a dark OS scheme gets its own opaque dark canvas instead of light text on white.
  iframe.style.colorScheme = firstParty ? theme : "light";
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
    if (b !== undefined) void b.close().catch(() => {/* already closed */});
    iframe.remove();
  };

  // contentWindow exists once the iframe is attached. Bind the transport to it BEFORE the app
  // document loads (srcdoc is set after connect), so the app's ui/initialize is never missed.
  const win = iframe.contentWindow;
  if (win === null) {
    showFailure("This app could not be shown.");
    return { setText: (c) => setText(c), destroy };
  }

  const b = new AppBridge(
    null,
    { name: "AgenticEngine", version: deps.hostVersion ?? "0.1.0" },
    { openLinks: {}, serverTools: {} }, // no `message` / `updateModelContext`: refused in 3a
    { hostContext: hostContext(deps, theme) },
  );
  bridge = b;

  const routerDeps = { connectorId: app.connector_id, api: deps.api };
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
      .catch(() => {/* bridge closed mid-send */});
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

  return { setText, destroy };
}
