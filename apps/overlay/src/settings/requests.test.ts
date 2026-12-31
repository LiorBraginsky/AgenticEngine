import { expect, test } from "bun:test";
import { watchRequests } from "./requests.js";

const URL_OF_PAGE = "http://engine/page?x=1";

test("a page that keeps failing asks for one catch-up, and for another only after it worked", async () => {
  let status = 0;
  const w = watchRequests(() => (status === 0 ? Promise.reject(new Error("timed out")) : Promise.resolve(new Response("", { status }))));
  const read = async (): Promise<boolean> => {
    await w.fetchFn(URL_OF_PAGE).catch(() => undefined);
    return w.takeMissed();
  };
  expect([await read(), await read()]).toEqual([true, false]);
  status = 200;
  expect(await read()).toBe(false);
  status = 500;
  expect([await read(), await read()]).toEqual([true, false]);
});

test("a save is on its way until its answer, also a failed one", async () => {
  let fail = (): void => undefined;
  const w = watchRequests(() => new Promise((_, reject) => { fail = () => reject(new Error("away")); }));
  const save = w.fetchFn(URL_OF_PAGE, { method: "PUT" }).catch(() => undefined);
  expect(w.isSaving()).toBe(true);
  fail();
  await save;
  expect([w.isSaving(), w.takeMissed()]).toEqual([false, false]);
});
