import { beforeEach, expect, test } from "bun:test";
import type { SeenPlace } from "@agentic/contracts";
import type { UserWords } from "./asked.js";
import type { ApprovedCall } from "./connector-plane.js";
import { SendCheck, type Questions } from "./send-check.js";
import { Work } from "./work.js";

const SAID: UserWords = { now: "write Ann that I come at 5", before: [], engine: "" };
const TYPED = { app: "Chats", name: "Message", element: "1-5", text: "I come at 5" };
const SEND = { app: "Chats", name: "Send", element: "1-4" };
const SEEN: SeenPlace = { look: { app: "Chats", window: "Chats", page: "", role: "AXButton", name: "Send", around: [] }, lines: [{ id: "00000000000000a1", text: "Ann" }], holds: TYPED.text };
const typing: ApprovedCall = { threadId: "t", connectorId: "mac", toolName: "type_text", arguments: TYPED, inPlan: true };
const sending: ApprovedCall = { ...typing, toolName: "press_final", arguments: SEND, inPlan: "last" };

let order: string[];
let now: SeenPlace;
let does: () => ReturnType<Questions["whatItDoes"]>;
let check: SendCheck;
let questions: Questions;

beforeEach(() => {
  [order, now] = [[], SEEN];
  does = async () => ({ does: "sends", line: "Ann" });
  const callChecked = async () => (order.push("look"), { ok: true as const, result: { content: [], isError: false, _meta: { engine: now } } });
  check = new SendCheck({ connectors: { callChecked }, work: new Work(Date.now), now: Date.now });
  questions = { said: SAID, whatItDoes: () => (order.push("what it does"), does()), askedFor: { work: async () => true, sending: async (_, { field_holds, to }) => (order.push(`asked: ${field_holds} to ${to}`), true) } };
});

const typed = (foreseen: SeenPlace = SEEN, from = "mac"): void => {
  check.expects(typing, { toolName: "press_final", arguments: SEND, said: SAID }, questions);
  check.foresaw(from, foreseen);
  check.expectsNothing();
  check.ran(typing, { ok: true, result: { content: [], isError: false } });
  order.push("typed");
};
const ASKED = ["asked: I come at 5 to Ann", "what it does"];

test("the questions are asked while the text is typed, and their answers count when the window is as foreseen", async () => {
  typed();
  expect(await check.judge(sending, 20_000, questions)).toMatchObject({ does: "sends", place: { line: "Ann" } });
  expect(order).toEqual([...ASKED, "typed", "look"]);
  await check.judge(sending, 20_000, questions);
  expect(order.slice(4)).toEqual(["look", ...ASKED]);
});

test("any difference from what was foreseen asks again about what is really there", async () => {
  for (const over of [{ holds: "I come at 6" }, { lines: [{ id: "00000000000000b2", text: "Ann" }] }, { look: { ...SEEN.look, around: ["Everyone will see this"] } }, { look: { ...SEEN.look, name: "Delete" } }]) {
    order = [];
    now = { ...SEEN, ...over };
    typed();
    await check.judge(sending, 20_000, questions);
    expect(order.slice(2)).toEqual(["typed", "look", `asked: ${now.holds} to Ann`, "what it does"]);
  }
});

test("other words of the user or another text written in between ask again", async () => {
  typed();
  await check.judge(sending, 20_000, { ...questions, said: { ...SAID } });
  expect(order.slice(4)).toEqual(ASKED);
  order = [];
  typed();
  check.ran({ ...typing, arguments: { ...TYPED, name: "Subject", text: "Late" } }, { ok: true, result: { content: [], isError: false } });
  await check.judge(sending, 20_000, questions);
  expect(order.slice(4)).toEqual(ASKED);
});

test("what nobody waits for, or another connector tells, asks nothing", () => {
  check.foresaw("mac", SEEN);
  typed(SEEN, "another");
  check.foresaw("mac", SEEN);
  expect(order).toEqual(["typed"]);
});

test("an early answer that something is final still takes the button", async () => {
  does = async () => ({ does: "final" });
  typed();
  expect(await check.judge(sending, 20_000, questions)).toEqual({ card: "final", looked: true });
});
