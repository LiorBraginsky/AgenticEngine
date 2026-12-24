import { expect, test } from "bun:test";
import { createTasksApi } from "./api.js";
import { asking, idOf, task } from "./fixtures.test-util.js";

function api(status: number, body: unknown) {
  const seen: { url: string; method: string | undefined; body: unknown }[] = [];
  const tasks = createTasksApi({
    baseUrl: "http://127.0.0.1:1",
    token: "test-token",
    fetchFn: async (url, init) => {
      seen.push({ url, method: init?.method, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      return Response.json(body, { status });
    },
  });
  return { tasks, seen };
}
const ANSWER = { n: 4, hash: "hash-a", answer: "once" } as const;

test("the list, a feature that is off, and a reply that does not fit the contract", async () => {
  const reply = { mode: "auto", tasks: [asking(1)] };
  expect(await api(200, reply).tasks.load()).toEqual({ kind: "ok", reply: reply as never });
  expect(await api(404, {}).tasks.load()).toEqual({ kind: "off" });
  expect(await api(500, {}).tasks.load()).toEqual({ kind: "unreachable" });
  expect(await api(200, { mode: "auto", tasks: [{ id: 1 }] }).tasks.load()).toEqual({ kind: "unreachable" });
});

test("an answer sends the hash the card showed", async () => {
  const { tasks, seen } = api(200, { task: task(1) });
  expect((await tasks.answer(idOf(1), ANSWER)).kind).toBe("ok");
  expect(seen).toEqual([{ url: `http://127.0.0.1:1/tasks/${idOf(1)}/answer`, method: "POST", body: ANSWER }]);
});

test("each refusal of an answer means what it says", async () => {
  const kind = async (status: number, error: string) => (await api(status, { error }).tasks.answer(idOf(1), ANSWER)).kind;
  expect(await kind(409, "changed")).toBe("changed");
  expect(await kind(409, "not_waiting")).toBe("gone");
  expect(await kind(404, "not_found")).toBe("gone");
  expect(await kind(400, "not_offered")).toBe("failed");
});

test("stopping says whether it worked", async () => {
  expect(await api(200, { task: task(1) }).tasks.stop(idOf(1))).toBe(true);
  expect(await api(409, { error: "wrong_status" }).tasks.stop(idOf(1))).toBe(false);
});
