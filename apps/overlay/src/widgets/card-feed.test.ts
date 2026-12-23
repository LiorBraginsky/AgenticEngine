import { expect, test } from "bun:test";
import { createCardFeed } from "./card-feed.js";
import { fakeConversation, history } from "../conversation/fake-daemon.test-util.js";

const texts = (t: readonly { text: string }[] | undefined): string[] | undefined => t?.map((x) => x.text);

test("the prompt and answer show at once; the daemon's earlier turns join them, the turn once", async () => {
  const conv = fakeConversation(history(4));
  const card = createCardFeed(conv.loadPage);
  card.requestSent("plan my day");
  expect(texts(card.textShown("Here is a plan."))).toEqual(["plan my day", "Here is a plan."]);
  const at = Date.now();
  conv.all.push({ id: "u", role: "user", content: "plan my day", created_at: at }, { id: "a", role: "assistant", content: "Here is a plan.", created_at: at });
  const after = await card.refresh();
  expect(texts(after)).toEqual(["message 0", "message 1", "message 2", "message 3", "plan my day", "Here is a plan."]);
  expect(after?.map((t) => t.role)).toEqual(["user", "engine", "user", "engine", "user", "engine"]);
  expect(await card.refresh()).toBeUndefined();
});

test("a closed card (reset) still shows the earlier turns next time; a non-string prompt is ignored", async () => {
  const conv = fakeConversation(history(2));
  const card = createCardFeed(conv.loadPage);
  card.requestSent("first");
  card.textShown("one");
  card.reset();
  card.requestSent({ evil: true });
  expect(texts(card.textShown("two"))).toEqual(["two"]);
  expect(texts(await card.refresh())).toEqual(["message 0", "message 1", "two"]);
});

test("a forgotten message is left out of the card", async () => {
  const msgs = history(3);
  msgs[1] = { ...msgs[1]!, content: "[forgotten]" };
  const card = createCardFeed(fakeConversation(msgs).loadPage);
  card.textShown("now");
  expect(texts(await card.refresh())).toEqual(["message 0", "message 2", "now"]);
});

test("a prompt whose turn never answered does not leak into the next turn's card", async () => {
  const conv = fakeConversation([]);
  const card = createCardFeed(conv.loadPage);
  card.requestSent("lost");
  card.requestSent("kept");
  expect(texts(card.textShown("ok"))).toEqual(["kept", "ok"]);
  card.requestSent("waiting");
  card.reset();
  expect(texts(card.textShown("alone"))).toEqual(["alone"]);
});

test("a turn the daemon's page brought before its answer was shown is in the card once", async () => {
  const conv = fakeConversation(history(2));
  const card = createCardFeed(conv.loadPage);
  card.requestSent("first");
  card.textShown("one");
  conv.hold();
  const slow = card.refresh();
  card.requestSent("second");
  conv.all.push(
    { id: "u1", role: "user", content: "first", created_at: Date.now() }, { id: "a1", role: "assistant", content: "one", created_at: Date.now() },
    { id: "u2", role: "user", content: "second", created_at: Date.now() }, { id: "a2", role: "assistant", content: "two", created_at: Date.now() },
  );
  conv.release();
  await slow;
  const once = ["message 0", "message 1", "first", "one", "second", "two"];
  expect(texts(card.textShown("two"))).toEqual(once);
  await card.refresh();
  card.requestSent("second");
  expect(texts(card.textShown("two"))).toEqual([...once, "second", "two"]);
});
