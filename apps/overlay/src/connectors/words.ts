import type { ConnectorToolView } from "@agentic/contracts";
import { DESKTOP_APP, isFromDesktop, type ConnectorView, type TransportView } from "./connectors-api.js";

const PLAIN_SIGN_IN = "sign-in required";

export const ERROR_HINTS: Readonly<Record<string, string>> = {
  not_installed: "The program could not be started. Install it (for npx: Node.js, for uvx: uv) and check again.",
  missing_secret: "A key for this connector is missing. Remove it and add it again with the key.",
  auth: "Sign in to connect your account.",
  key_rejected: "The server refused the key. Remove this connector and add it again with a new one.",
  timeout: "The server did not answer in time. Check again. If it keeps happening, the server may be down.",
  network: "The server could not be reached. Check your internet connection and the server address.",
  closed: "The server stopped after connecting. Check again to restart it.",
  server: "The server reported an error. Check again, or remove it and add it again.",
};

export function hintFor({ error_kind, status }: ConnectorView): string {
  const kind = error_kind ?? (status === "needs_auth" ? "auth" : "server");
  return (Object.hasOwn(ERROR_HINTS, kind) ? ERROR_HINTS[kind] : ERROR_HINTS["server"]) ?? "";
}

export const reasonFor = ({ error = "", status }: ConnectorView): string => (status === "needs_auth" && error === PLAIN_SIGN_IN ? "" : error);

export function checkedText({ checked_at, status }: ConnectorView, now: number): string {
  if (checked_at === undefined) return "";
  const verb = status === "ready" ? "Last answered" : "Last checked";
  const seconds = Math.max(0, Math.round((now - checked_at) / 1000));
  const minutes = Math.round(seconds / 60);
  const hours = Math.round(minutes / 60);
  const ago = (count: number, unit: string): string => `${verb} ${count} ${unit}${count === 1 ? "" : "s"} ago`;
  if (seconds < 60) return `${verb} just now`;
  if (minutes < 60) return ago(minutes, "minute");
  return hours < 48 ? ago(hours, "hour") : ago(Math.round(hours / 24), "day");
}

export const addressText = (t: TransportView): string => (t.type === "http" ? t.url : [t.command, ...t.args].join(" "));

export function toolText({ title, name }: Pick<ConnectorToolView, "title" | "name">): string {
  if (title !== undefined && title.trim() !== "") return title;
  const words = name.replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2").replace(/[_\-.\s]+/g, " ").trim();
  return words === "" ? name : `${words.slice(0, 1).toUpperCase()}${words.slice(1).toLowerCase()}`;
}

export function mayText(tools: readonly Pick<ConnectorToolView, "policy" | "read_only">[]): string {
  if (tools.length === 0) return "Connected";
  const usable = tools.filter((t) => t.policy !== "off");
  const changes = usable.filter((t) => !t.read_only);
  const alone = changes.filter((t) => t.policy === "auto");
  if (usable.length === 0) return "May do nothing";
  if (changes.length === 0) return "Only reads";
  if (alone.length === 0) return "Asks before changes";
  return alone.length === changes.length ? "Changes without asking" : "Some changes without asking";
}

export function stateText(c: ConnectorView): string {
  switch (c.status) {
    case "disabled": return "Turned off";
    case "needs_auth": return "Needs your sign-in";
    case "error": return "Not working";
    case "ready": return mayText(c.tools);
    default: return "Connecting…";
  }
}

export const aboutText = ({ origin, source, transport }: ConnectorView): string =>
  origin?.description ?? (isFromDesktop(source) ? `Copied from ${DESKTOP_APP}.` : transport.type === "http" ? "A server you added yourself." : "A program you added yourself.");

export const parseArgLines = (text: string): string[] => text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
