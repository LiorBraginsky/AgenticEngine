/**
 * The route table against the access matrix: the matrix rows were read from the code before the
 * table existed, so a route in one and not the other is a route the table lost or invented. The
 * matrix's row list is not exported; its snapshot's row names are compared instead.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HTTP_ROUTES } from "@agentic/contracts";
import { VOICE_WS_PATH } from "@agentic/voice-wire";

const SNAPSHOT = join(import.meta.dir, "../safety-net/snapshots-temp/access-matrix-full.json");

interface Row {
  row: string;
  kind: string;
}
const matrix = JSON.parse(readFileSync(SNAPSHOT, "utf8")) as { everythingOn: { http: Row[]; ws: Row[] } };

const sockets = HTTP_ROUTES.filter((r) => r.auth === "socket" || r.auth === "socket-local");
const httpRoutes = HTTP_ROUTES.filter((r) => !sockets.some((s) => s.id === r.id));

test("every HTTP route of the table is a route row of the access matrix, and the other way round", () => {
  const table = httpRoutes.map((r) => `${r.method} ${r.path}`).sort();
  const rows = matrix.everythingOn.http.filter((r) => r.kind === "route").map((r) => r.row).sort();
  expect(table).toEqual(rows);
});

test("every socket path of the table is a WebSocket row of the access matrix", () => {
  const rows = new Set(matrix.everythingOn.ws.map((r) => r.row));
  expect(sockets.map((r) => `WS ${r.path}`).filter((name) => !rows.has(name))).toEqual([]);
});

test("route ids are unique, and the voice socket path is the voice wire's", () => {
  const ids = HTTP_ROUTES.map((r) => r.id);
  expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  expect(HTTP_ROUTES.find((r) => r.id === "socket.voice")?.path).toBe(VOICE_WS_PATH);
});

test("auth levels are pinned: one tokenless route, the bridge alone without an Origin, two Origin-checked sockets, the rest token", () => {
  const withAuth = (auth: string): string[] => HTTP_ROUTES.filter((r) => r.auth === auth).map((r) => r.id).sort();
  expect(withAuth("oauth-state")).toEqual(["connectors.oauth-callback"]);
  expect(withAuth("socket-local")).toEqual(["socket.bridge"]);
  expect(withAuth("socket")).toEqual(["socket.main", "socket.voice"]);
  const pinned = ["connectors.oauth-callback", "socket.bridge", "socket.main", "socket.voice"];
  expect(HTTP_ROUTES.filter((r) => !pinned.includes(r.id) && r.auth !== "token").map((r) => r.id)).toEqual([]);
  expect(HTTP_ROUTES.filter((r) => !pinned.includes(r.id))).toHaveLength(37);
});
