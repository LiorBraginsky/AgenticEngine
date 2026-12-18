import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import { HTTP_ROUTES } from "../http-routes.js";
import {
  AppCallReply,
  CatalogReply,
  ConnectorListReply,
  ConnectorReply,
  ImportPreviewReply,
  ImportReply,
  OAuthStartReply,
  Outbox,
  ProactiveStatus,
  RitualStartReply,
  RitualsViewSchema,
  checkReply,
  ROUTE_IO,
  replySchema,
  type HttpRouteId,
  type ReplyOf,
  type RouteTypes,
} from "./index.js";

// Compile-time: RouteTypes names every HTTP route id and nothing else.
type Missing = Exclude<HttpRouteId, keyof RouteTypes>;
type Extra = Exclude<keyof RouteTypes, HttpRouteId>;
const exhaustive: [Missing, Extra] extends [never, never] ? true : false = true;

// Compile-time: where a reply schema checks the whole body, its output is the declared reply type.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const sameShape: [
  Equal<ReplyOf<"connectors.list">, z.infer<typeof ConnectorListReply>>,
  Equal<ReplyOf<"connectors.add">, z.infer<typeof ConnectorReply>>,
  Equal<ReplyOf<"connectors.catalog">, z.infer<typeof CatalogReply>>,
  Equal<ReplyOf<"connectors.oauth-start">, z.infer<typeof OAuthStartReply>>,
  Equal<ReplyOf<"connectors.apps-call">, z.infer<typeof AppCallReply>>,
  Equal<ReplyOf<"connectors.import">, z.infer<typeof ImportPreviewReply> | z.infer<typeof ImportReply>>,
  Equal<ReplyOf<"rituals.view">, z.infer<typeof RitualsViewSchema>>,
  Equal<ReplyOf<"rituals.run-start">, z.infer<typeof RitualStartReply>>,
  Equal<ReplyOf<"proactive.list">, z.infer<typeof Outbox>>,
  Equal<ReplyOf<"proactive.status">, z.infer<typeof ProactiveStatus>>,
] = [true, true, true, true, true, true, true, true, true, true];

const httpIds = HTTP_ROUTES.filter((r) => r.surface !== "socket").map((r) => r.id);

describe("ROUTE_IO", () => {
  test("has one entry per HTTP route of the route table and none for the sockets", () => {
    expect(exhaustive).toBe(true);
    expect(sameShape.every(Boolean)).toBe(true);
    expect(Object.keys(ROUTE_IO).sort()).toEqual([...httpIds].sort());
  });

  test("is frozen", () => {
    expect(Object.isFrozen(ROUTE_IO)).toBe(true);
  });

  test("only the three routes no overlay code calls are marked so", () => {
    const notCalled = Object.entries(ROUTE_IO).filter(([, io]) => "client" in io && io.client === false).map(([id]) => id);
    expect(notCalled.sort()).toEqual(["connectors.oauth-callback", "proactive.offer", "rituals.create"]);
  });

  test("today's client timeouts per surface, with the slow connectors routes", () => {
    const timeouts = Object.fromEntries(Object.entries(ROUTE_IO).map(([id, io]) => [id, io.timeoutMs]));
    for (const id of httpIds) {
      if (ROUTE_IO[id].timeoutMs === null) continue;
      if (id.startsWith("settings.") || id.startsWith("proactive.")) expect(timeouts[id]).toBe(5000);
      if (id.startsWith("memory.")) expect(timeouts[id]).toBe(4000);
    }
    expect(timeouts["connectors.list"]).toBe(8000);
    expect(timeouts["connectors.apps-call"]).toBe(50_000);
    expect(timeouts["connectors.oauth-start"]).toBe(25_000);
    expect(timeouts["connectors.check"]).toBe(25_000);
    expect(timeouts["connectors.catalog-add"]).toBe(30_000);
    expect(httpIds.filter((id) => id.startsWith("rituals.") || id.startsWith("commitments.")).every((id) => timeouts[id] === null)).toBe(true);
  });

  test("only settings.save sends an extra header: if-match", () => {
    const withHeaders = Object.entries(ROUTE_IO).filter(([, io]) => "headers" in io).map(([id, io]) => [id, "headers" in io ? io.headers : []]);
    expect(withHeaders).toEqual([["settings.save", ["if-match"]]]);
  });

  test("a 204 reply has no body to check; every other success status has a schema", () => {
    for (const [id, io] of Object.entries(ROUTE_IO)) {
      for (const [status, schema] of Object.entries(io.reply)) {
        if (status === "204" || id === "connectors.oauth-callback") expect(schema).toBeNull();
        else expect(schema).not.toBeNull();
      }
    }
  });

  test("replySchema: the exact status, else any 2xx where the client accepts it, else not a success", () => {
    expect(replySchema(ROUTE_IO["connectors.add"], 201)).toBe(ROUTE_IO["connectors.add"].reply[201]);
    expect(replySchema(ROUTE_IO["connectors.add"], 200)).toBeUndefined();
    expect(replySchema(ROUTE_IO["connectors.remove"], 204)).toBeNull();
    expect(replySchema(ROUTE_IO["settings.voice-models-download"], 202)).toBe(ROUTE_IO["settings.voice-models-download"].reply["2xx"]);
    expect(replySchema(ROUTE_IO["settings.view"], 412)).toBeUndefined();
    expect(replySchema(ROUTE_IO["memory.edit"], 200)).toBeUndefined();
    // A message or day forget answers 200 with how many messages it erased; fact and thread 204.
    expect(replySchema(ROUTE_IO["memory.forget"], 200)).toBe(ROUTE_IO["memory.forget"].reply[200]);
    expect(replySchema(ROUTE_IO["memory.forget"], 204)).toBeNull();
  });

  test("checkReply: a success status, then the schema of its body", () => {
    expect(checkReply("connectors.oauth-start", 200, { authorization_url: "https://a.example" })).toEqual({ ok: true, data: { authorization_url: "https://a.example" } });
    expect(checkReply("connectors.remove", 204, undefined)).toEqual({ ok: true, data: undefined });
    expect(checkReply("connectors.remove", 200, {})).toEqual({ ok: false, error: "connectors.remove: status 200 is not a success" });
    expect(checkReply("connectors.oauth-start", 200, {})).toEqual({ ok: false, error: "connectors.oauth-start: authorization_url: Invalid input: expected string, received undefined" });
    expect(checkReply("settings.view", 200, [])).toMatchObject({ ok: false });
  });
});
