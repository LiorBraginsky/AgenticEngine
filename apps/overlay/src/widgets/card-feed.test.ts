/**
 * The answer card's turns come from the daemon's one conversation: earlier turns (also after a
 * restart or a closed card) join the live prompt and answer, and a finished turn shows once.
 */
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
  expect(await card.refresh()).toBeUndefined(); // nothing new: no redraw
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
  // Closing the card drops a prompt still waiting too.
  card.requestSent("waiting");
  card.reset();
  expect(texts(card.textShown("alone"))).toEqual(["alone"]);
});
