import { describe, expect, test } from "bun:test";
import type { ServerMessage } from "@agentic/voice-wire";
import { FRAME_MS, knowsMe, ME, RATE, room, RoomWorker, takesTime, TV, useRooms, type Room } from "./room.test-util.js";
import { VOICE_WAIT_MS } from "./whose-turn.js";

useRooms();

const types = (t: Room, ...wanted: ServerMessage["type"][]) => t.out.filter((m) => wanted.includes(m.type)).map((m) => (m.type === "duck" ? `duck ${m.on ? "on" : "off"}` : m.type));
const FRAME_S = FRAME_MS / 1_000;

async function untilSays(t: Room, who: number, type: ServerMessage["type"], limit = 3): Promise<number> {
  const before = t.out.filter((m) => m.type === type).length;
  let said = 0;
  while (t.out.filter((m) => m.type === type).length === before && said < limit) {
    await t.mic(who, FRAME_S);
    said += FRAME_S;
  }
  return said;
}

async function speaks(t: Room, seconds = 30): Promise<string> {
  await t.says(ME);
  const id = t.turns().at(-1)!.turn_id;
  t.send({ type: "speak", turn_id: id, text: "Fine." });
  await t.flush();
  t.worker.speaks(seconds);
  await t.wait(3_000);
  t.out.length = 0;
  return id;
}

async function thinks(t: Room, silence = 3_000): Promise<string> {
  await t.says(ME);
  await t.wait(silence);
  const id = t.turns().at(-1)!.turn_id;
  t.out.length = 0;
  return id;
}

describe("while Engine speaks", () => {
  test("another voice lowers its volume for about half a second and does not interrupt it", async () => {
    const t = await knowsMe(await room());
    await speaks(t);
    expect(await untilSays(t, TV, "duck")).toBeCloseTo(0.45, 1);
    expect(await untilSays(t, TV, "duck")).toBeCloseTo(0.55, 1);
    await t.says(TV, 6);
    expect(types(t, "duck", "barge_in")).toEqual(["duck on", "duck off"]);
    expect(t.session.turnTaker!.state).toBe("speaking");
    expect(t.skipped()).toHaveLength(1);
  });

  test("the user interrupts it, about a second in; the volume comes back after the cut", async () => {
    const t = await knowsMe(await room());
    await speaks(t);
    expect(await untilSays(t, ME, "barge_in")).toBeCloseTo(1, 1);
    expect(types(t, "duck", "barge_in")).toEqual(["duck on", "barge_in", "duck off"]);
    await t.says(ME, 0.5);
    expect(t.texts()).toEqual(["me"]);
  });

  test("a stop of half a second interrupts it, as before", async () => {
    const t = await knowsMe(await room());
    await speaks(t);
    await t.says(ME, 0.5);
    expect(types(t, "duck", "barge_in", "user_turn")).toEqual(["duck on", "barge_in", "duck off", "user_turn"]);
  });

  for (const turnDone of [0, 0.7, 0.95]) {
    test(`a stop of half a second interrupts 0.2 s after its last sound, when the end of the phrase is ${turnDone} sure`, async () => {
      const t = await knowsMe(await room());
      await speaks(t);
      takesTime(t, { words: 300, print: 21 });
      t.worker.turn = () => Promise.resolve(turnDone);
      await t.mic(ME, 0.5);
      expect(types(t, "barge_in")).toEqual([]);
      await t.mic(0, 0.2 + FRAME_S);
      expect(types(t, "barge_in")).toEqual(["barge_in"]);
      await t.mic(0, 2);
      expect(types(t, "barge_in", "user_turn")).toEqual(["barge_in", "user_turn"]);
    });
  }

  for (const [what, end] of [
    ["late", () => new Promise<Float32Array[]>(() => undefined)],
    ["failed", () => Promise.reject(new Error("the voice model failed"))],
  ] as const) {
    test(`a voice told to be another while it spoke stays another when its last print is ${what}`, async () => {
      const t = await knowsMe(await room());
      await speaks(t);
      await t.mic(TV, 1.9);
      t.worker.prints = end;
      await t.mic(0, 0.4);
      await t.wait(VOICE_WAIT_MS);
      expect(types(t, "duck", "barge_in", "user_turn", "turn_skipped")).toEqual(["duck on", "duck off", "turn_skipped"]);
      expect(t.session.turnTaker!.state).toBe("speaking");
    });
  }

  test("the user speaks up while the television goes on: Engine is interrupted", async () => {
    const t = await knowsMe(await room());
    await speaks(t);
    await t.mic(TV, 4);
    expect(types(t, "barge_in")).toEqual([]);
    expect(await untilSays(t, ME, "barge_in")).toBeLessThan(2);
    expect(types(t, "duck")).toEqual(["duck on", "duck off"]);
  });

  test("the user speaks up at the very end of a television phrase and only its last second tells it: Engine is interrupted before the new turn", async () => {
    const t = await knowsMe(await room());
    await speaks(t);
    await t.mic(TV, 3);
    t.worker.prints = () => Promise.resolve([new Float32Array([1, 0])]);
    await t.mic(0, 0.4);
    expect(types(t, "duck", "barge_in", "user_turn")).toEqual(["duck on", "duck off", "barge_in", "user_turn"]);
  });

  test("Engine begins to speak when the television has long been talking: it is not interrupted", async () => {
    const t = await knowsMe(await room());
    await t.mic(TV, 3);
    t.session.announce("The build is done.");
    await t.flush();
    t.worker.speaks(20);
    await t.mic(TV, 3);
    expect(types(t, "duck", "barge_in")).toEqual(["duck on", "duck off"]);
    expect(t.session.turnTaker!.state).toBe("speaking");
  });

  test("a voice that cannot be told until the phrase ends interrupts, as before", async () => {
    const t = await knowsMe(await room());
    await speaks(t);
    let asked = 0;
    t.worker.prints = () => (asked++, Promise.reject(new Error("the voice model failed")));
    await t.mic(TV, 2.2);
    expect(types(t, "barge_in")).toEqual([]);
    expect(asked).toBe(4);
    await t.mic(0, 0.4);
    expect(types(t, "duck", "barge_in", "user_turn")).toEqual(["duck on", "barge_in", "duck off", "user_turn"]);
  });

  for (const [who, print, after] of [["the user", [1, 0], ["duck on", "barge_in", "duck off"]], ["another voice", [0, 1], ["duck on", "duck off"]]] as const) {
    test(`a phrase of ${who} ends before its voice is told: the volume stays low until then, also when a knock is heard meanwhile`, async () => {
      const t = await knowsMe(await room());
      await speaks(t);
      const came = Promise.withResolvers<Float32Array[]>();
      const words = Promise.withResolvers<{ text: string; lang: string }>();
      t.worker.prints = () => came.promise;
      t.worker.sendsAudioAway = true;
      t.worker.hear = () => words.promise;
      t.session.turnTaker!.settled = () => t.session.turnTaker!.vadSettled();
      await t.mic(ME, 1.5);
      await t.mic(0, 1);
      expect(t.session.turnTaker!.state).toBe("speaking");
      expect(types(t, "duck", "barge_in")).toEqual(["duck on"]);
      await t.mic(ME, 0.1);
      await t.mic(0, 0.5);
      expect(types(t, "duck", "barge_in")).toEqual(["duck on"]);
      came.resolve([new Float32Array(print)]);
      await t.flush();
      expect(types(t, "duck", "barge_in")).toEqual([...after]);
    });
  }

  test("the voice of a phrase that is already over does not count for the next one", async () => {
    const t = await knowsMe(await room());
    await speaks(t);
    const came = Promise.withResolvers<Float32Array[]>();
    t.worker.prints = () => came.promise;
    await t.mic(TV, 1.1);
    await t.mic(0, 0.25);
    t.worker.prints = (pcm) => Promise.resolve(RoomWorker.printsOf(pcm));
    came.resolve([new Float32Array([0, 1])]);
    await t.flush();
    t.out.length = 0;
    await t.mic(TV, 1.3);
    expect(types(t, "duck", "barge_in")).toEqual(["duck on", "duck off"]);
    await t.mic(0, 0.4);
    await t.says(ME, 0.5);
    expect(types(t, "barge_in")).toEqual(["barge_in"]);
  });

  test("Engine has finished while the television talks on: the user's words after that interrupt nothing", async () => {
    const t = await knowsMe(await room());
    await speaks(t, 5);
    t.worker.finish();
    await t.mic(TV, 4);
    await t.says(ME, 2);
    expect(types(t, "barge_in")).toEqual([]);
    expect(t.texts()).toHaveLength(1);
  });

  test("the answer is over and the two seconds have passed while the television talks: the user's words then do not take that turn back", async () => {
    const t = await knowsMe(await room());
    await thinks(t, 500);
    t.session.turnTaker!.endReply(t.session.turnTaker!.window.unsettledTurn!);
    await t.mic(TV, 1.1);
    t.worker.prints = () => Promise.resolve([new Float32Array([1, 0])]);
    await t.mic(ME, 1);
    expect(types(t, "turn_retracted", "barge_in")).toEqual([]);
  });

  test("without a sample everyone interrupts at once and no volume is lowered, as before", async () => {
    const t = await room({}, true, (w) => (w.prints = () => Promise.resolve([])));
    await speaks(t);
    expect(await untilSays(t, TV, "barge_in")).toBeCloseTo(0.45, 1);
    await t.says(TV, 2);
    expect(types(t, "duck")).toEqual([]);
    expect(t.worker.asked.every((seconds) => seconds > 1.3)).toBe(true);
  });

  for (const [what, act] of [
    ["mute", (t: Room) => t.send({ type: "mute", muted: true })],
    ["the end of the voice conversation", (t: Room) => t.send({ type: "voice_stop" })],
  ] as const) {
    test(`${what} brings the volume back`, async () => {
      const t = await knowsMe(await room());
      await speaks(t);
      await t.mic(ME, 0.7);
      expect(types(t, "duck")).toEqual(["duck on"]);
      act(t);
      await t.flush();
      expect(types(t, "duck")).toEqual(["duck on", "duck off"]);
    });
  }
});

describe("while the user waits for an answer", () => {
  const replies = async (t: Room, id: string) => {
    t.send({ type: "speak", turn_id: id, text: "Fine." });
    await t.flush();
  };

  for (const [when, silence] of [["right after the user", 0], ["three seconds later", 3_000]] as const) {
    test(`another voice ${when} neither takes the user's turn back nor cuts it, and the answer is spoken over it`, async () => {
      const t = await knowsMe(await room());
      const id = await thinks(t, silence);
      await t.mic(TV, 4);
      await replies(t, id);
      expect(types(t, "speak_text")).toEqual(["speak_text"]);
      await t.says(TV, 2);
      expect(types(t, "duck", "barge_in", "turn_retracted", "user_turn")).toEqual([]);
      t.worker.finish();
      await t.flush();
      expect(t.skipped()).toHaveLength(1);
      expect(t.state()).toBe("listening");
    });

    test(`an answer that comes while a voice ${when} is not told yet waits for that alone`, async () => {
      const t = await knowsMe(await room());
      const id = await thinks(t, silence);
      await t.mic(TV, 0.4);
      await replies(t, id);
      expect(types(t, "speak_started", "speak_text")).toEqual([]);
      expect(await untilSays(t, TV, "speak_text")).toBeLessThan(0.65);
    });
  }

  test("a phrase of another voice that ends as it is being told: the answer waits for its voice and is spoken", async () => {
    const t = await knowsMe(await room());
    const id = await thinks(t, 0);
    const came = Promise.withResolvers<Float32Array[]>();
    t.worker.prints = () => came.promise;
    await t.mic(TV, 1.1);
    while (t.state() === "hearing") await t.mic(0, FRAME_S);
    await replies(t, id);
    expect(types(t, "speak_text")).toEqual([]);
    came.resolve([new Float32Array([0, 1])]);
    await t.flush();
    expect(types(t, "speak_text", "barge_in", "turn_retracted", "user_turn")).toEqual(["speak_text"]);
    expect(t.skipped().map((m) => m.text)).toEqual(["tv"]);
  });

  test("the answer waits for the voice alone, not for the words of the other phrase", async () => {
    const t = await knowsMe(await room());
    const id = await thinks(t);
    const tvIsHeard = t.slowly("tv");
    const came = Promise.withResolvers<Float32Array[]>();
    t.worker.prints = () => came.promise;
    await t.mic(TV, 1.1);
    while (t.session.turnTaker!.state === "hearing") await t.mic(0, FRAME_S);
    await replies(t, id);
    expect(types(t, "speak_text")).toEqual([]);
    came.resolve([new Float32Array([0, 1])]);
    await t.wait(1);
    expect(types(t, "speak_text")).toEqual(["speak_text"]);
    tvIsHeard();
    await t.wait(1);
  });

  test("voice is stopped while an answer waits for the voice to be told: the answer ends too", async () => {
    const t = await knowsMe(await room());
    const id = await thinks(t);
    await t.mic(TV, 0.4);
    await replies(t, id);
    t.send({ type: "voice_stop" });
    await t.wait(1);
    expect(types(t, "speak_done", "speak_text")).toEqual(["speak_done"]);
  });

  test("the voice becomes known in the pause after the words: the phrase is recognized without the user's words before it", async () => {
    const t = await knowsMe(await room());
    await thinks(t, 0);
    t.worker.turn = () => Promise.resolve(0);
    const came = Promise.withResolvers<Float32Array[]>();
    t.worker.prints = () => came.promise;
    await t.mic(TV, 1.1);
    await t.mic(0, 0.4);
    came.resolve([new Float32Array([0, 1])]);
    await t.flush();
    t.worker.prints = (pcm) => Promise.resolve(RoomWorker.printsOf(pcm));
    await t.mic(0, 1);
    expect(t.skipped().map((m) => m.text)).toEqual(["tv"]);
    expect(types(t, "turn_retracted", "user_turn")).toEqual([]);
  });

  test("the user asks anew after three seconds: the first turn gives way, as before", async () => {
    const t = await knowsMe(await room());
    const id = await thinks(t);
    await t.says(ME, 1.5);
    expect(types(t, "barge_in", "user_turn")).toEqual(["barge_in", "user_turn"]);
    await replies(t, id);
    expect(types(t, "speak_text")).toEqual([]);
  });

  test("only the last second of a phrase, right after the user's words, tells their voice: it is a new turn, the words before it are not taken back unheard", async () => {
    const t = await knowsMe(await room());
    await thinks(t, 0);
    t.worker.prints = () => Promise.resolve([new Float32Array([0, 1])]);
    await t.mic(ME, 1.7);
    t.worker.prints = () => Promise.resolve([new Float32Array([1, 0])]);
    await t.mic(0, 0.4);
    expect(types(t, "turn_retracted", "barge_in", "user_turn")).toEqual(["barge_in", "user_turn"]);
  });

  test("an answer that waited for the user's own voice is not spoken: the user went on", async () => {
    const t = await knowsMe(await room());
    const id = await thinks(t, 0);
    await t.mic(ME, 0.4);
    await replies(t, id);
    await t.says(ME, 1);
    expect(types(t, "speak_started", "speak_text")).toEqual([]);
    expect(types(t, "turn_retracted", "user_turn")).toEqual(["turn_retracted", "user_turn"]);
  });

  test("another voice does not hold back what Engine may do once the user's two seconds are over", async () => {
    const t = await knowsMe(await room());
    const id = await thinks(t, 0);
    await t.mic(TV, 1.8);
    expect(t.session.turnTaker!.window.fate(id)).toBe("open");
    await t.mic(TV, 0.5);
    expect(t.session.turnTaker!.window.fate(id)).toBe("kept");
  });

  test("the user goes on and the two seconds run out before the voice is told: the first half counts as taken back", async () => {
    const t = await knowsMe(await room());
    const id = await thinks(t, 900);
    const came = Promise.withResolvers<Float32Array[]>();
    t.worker.prints = () => came.promise;
    await t.mic(ME, 1.1);
    while (t.state() === "hearing") await t.mic(0, FRAME_S);
    await t.wait(50);
    t.session.turnTaker!.tick();
    came.resolve([new Float32Array([1, 0])]);
    await t.flush();
    expect(t.session.turnTaker!.window.fate(id)).toBe("retracted");
  });

  test("the user's voice is told in the pause after the words: their first words are shown once", async () => {
    const t = await knowsMe(await room());
    await thinks(t, 0);
    const came = Promise.withResolvers<Float32Array[]>();
    const words = Promise.withResolvers<{ text: string; lang: string }>();
    t.worker.turn = () => Promise.resolve(0);
    t.worker.prints = () => came.promise;
    t.worker.hear = () => words.promise;
    t.session.turnTaker!.settled = () => t.session.turnTaker!.vadSettled();
    await t.mic(ME, 1.1);
    await t.mic(0, 0.3);
    came.resolve([new Float32Array([1, 0])]);
    await t.flush();
    words.resolve({ text: "me and more", lang: "en" });
    await t.flush();
    expect(t.out.findLast((m) => m.type === "user_partial")?.text).toBe("me and more");
  });

  test("a voice first taken for the user's and then told to be another gives the user's turn back", async () => {
    const t = await knowsMe(await room());
    await thinks(t, 0);
    t.worker.prints = (pcm) => Promise.resolve([new Float32Array(pcm.length > 1.2 * RATE ? [0, 1] : [1, 0])]);
    await t.says(TV, 2.5);
    expect(types(t, "turn_retracted", "user_turn")).toEqual(["turn_retracted", "user_turn"]);
    expect(t.texts()).toEqual(["me"]);
    expect(t.skipped().map((m) => m.text)).toEqual(["tv"]);
    await t.reply();
    expect(types(t, "speak_text")).toEqual(["speak_text"]);
  });
});

describe("Answer pressed while the television talks", () => {
  const presses = async (t: Room) => {
    t.send({ type: "answer_skipped", turn_id: t.skipped().at(-1)!.turn_id });
    await t.flush();
  };

  test("the user waits for an answer of their own: it is spoken, and the pressed phrase is next", async () => {
    const t = await knowsMe(await room());
    await t.says(TV);
    const pressed = t.skipped()[0]!.turn_id;
    await t.says(ME);
    const mine = t.turns()[0]!.turn_id;
    await presses(t);
    await t.wait(2_000);
    await t.mic(TV, 3);
    t.send({ type: "speak", turn_id: mine, text: "Fine." });
    await t.flush();
    expect(types(t, "speak_text", "barge_in", "turn_retracted")).toEqual(["speak_text"]);
    await t.mic(0, 0.4);
    t.worker.finish();
    await t.flush();
    expect(t.turns().map((m) => m.turn_id)).toEqual([mine, pressed]);
  });

  for (const already of [0, 0.6]) {
    test(`the reply to the pressed phrase is spoken to its end, when the television had ${already === 0 ? "paused" : "just begun a phrase"} at the press`, async () => {
      const t = await knowsMe(await room());
      await speaks(t, 8);
      await t.says(TV);
      const pressed = t.skipped()[0]!.turn_id;
      if (already > 0) await t.mic(TV, already);
      await presses(t);
      t.worker.finish();
      await t.flush();
      await t.says(TV, 4);
      expect(t.turns().map((m) => m.turn_id)).toEqual([pressed]);
      t.out.length = 0;
      t.send({ type: "speak", turn_id: pressed, text: "Fine." });
      await t.flush();
      t.worker.speaks(30);
      await t.says(TV, 3);
      expect(types(t, "speak_text", "barge_in", "user_turn")).toEqual(["speak_text"]);
      expect(t.session.turnTaker!.state).toBe("speaking");
    });
  }
});

test("voice stops while the voice of a phrase is being told, and starts again: nothing of the old talk comes into the new one", async () => {
  const t = await knowsMe(await room());
  await thinks(t, 0);
  const came = Promise.withResolvers<Float32Array[]>();
  t.worker.prints = () => came.promise;
  await t.mic(ME, 1.1);
  while (t.state() === "hearing") await t.mic(0, FRAME_S);
  t.send({ type: "voice_stop" });
  t.send({ type: "voice_start", reply_lang: "en" });
  await t.flush();
  t.out.length = 0;
  came.resolve([new Float32Array([1, 0])]);
  await t.wait(200);
  expect(types(t, "turn_retracted", "barge_in", "user_turn")).toEqual([]);
});

describe("the user goes on after a pause", () => {
  const goesOn = async (t: Room, seconds: number, first = 1.5) => {
    t.worker.hear = (pcm) => Promise.resolve({ text: `${pcm.length}`, lang: "en" });
    await t.mic(0, 0.5);
    await t.says(ME, first);
    const before = t.turns().length;
    await t.mic(ME, seconds);
    let frames = 0;
    for (; t.turns().length === before && frames < 60; frames++) await t.mic(0, FRAME_S);
    return { frames, text: t.texts().at(-1), shown: t.out.findLast((m) => m.type === "user_partial")?.text, retracted: t.out.filter((m) => m.type === "turn_retracted").length };
  };

  for (const seconds of [0.6, 1.2, 2.5]) {
    test(`by ${seconds} s: both halves are recognized as one phrase, as soon as without a sample`, async () => {
      const plain = await goesOn(await room({}, false, (w) => (w.prints = () => Promise.resolve([]))), seconds);
      const known = await goesOn(await knowsMe(await room()), seconds);
      expect(known).toEqual(plain);
      expect(known.retracted).toBe(1);
    });
  }

  test("after half a minute, or for half a minute with a voice model that fails: every word is kept", async () => {
    const plain = () => room({}, false, (w) => (w.prints = () => Promise.resolve([])));
    expect(await goesOn(await knowsMe(await room()), 0.6, 31)).toEqual(await goesOn(await plain(), 0.6, 31));
    const failing = await knowsMe(await room());
    failing.worker.prints = () => Promise.resolve([]);
    const samples = (words: string | undefined) => words!.split(" ").reduce((sum, n) => sum + Number(n), 0);
    const joinedWithGap = await goesOn(await plain(), 31);
    expect(samples((await goesOn(failing, 31)).text)).toBe(samples(joinedWithGap.text) - 0.2 * RATE);
  });

  test("after a short word that is still being recognized for a card: that word is not joined, as without a sample", async () => {
    const after = async (t: Room) => {
      const [first, second] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
      const waits = [first, second];
      t.worker.sendsAudioAway = true;
      t.worker.hear = async (pcm) => (await waits.shift()?.promise, { text: `${pcm.length}`, lang: "en" });
      t.session.turnTaker!.settled = () => t.session.turnTaker!.vadSettled();
      await t.mic(0, 0.5);
      await t.mic(9_700, 0.2);
      await t.mic(0, 0.5);
      await t.says(ME, 0.6);
      second.resolve(undefined);
      await t.wait(VOICE_WAIT_MS + 1);
      first.resolve(undefined);
      await t.wait(1);
      return t.texts();
    };
    const card = { waiting: () => true, isAnswer: () => true };
    const plain = await after(await room({ card }, false, (w) => (w.prints = () => Promise.resolve([]))));
    expect(await after(await knowsMe(await room({ card })))).toEqual(plain);
  });
});

describe("the first half of an answer", () => {
  const targets = ["engine", "question", "card", "claude_code"] as const;
  type Case = { target: (typeof targets)[number]; away: boolean; words: number; first: number; pause: number; second: number };
  const cases: Case[] = targets.flatMap((target) => [false, true].flatMap((away) => [30, 100, 400, 700].flatMap((words) =>
    (target === "card" ? [0.2, 0.6] : [0.6]).flatMap((first) => [0.4, 0.7, 1].flatMap((pause) => [0.2, 0.6, 1.2, 2.5].map((second) => ({ target, away, words, first, pause, second })))))));

  const effects = async (withSample: boolean, c: Case) => {
    let waiting = false;
    const did: string[] = [];
    const t = await room({
      ...(c.target === "card" ? { card: { waiting: () => true, isAnswer: () => true } } : {}),
      bridge: {
        connected: true,
        questionWaiting: () => waiting,
        consumeAnswer: (text) => (waiting && did.push(`approved ${text}`), waiting),
        forward: (text) => (did.push(`sent ${text}`), true),
      },
    }, withSample, (w) => withSample || (w.prints = () => Promise.resolve([])));
    if (withSample) await knowsMe(t);
    t.worker.hear = (pcm) => Promise.resolve({ text: `${pcm.length}`, lang: "en" });
    takesTime(t, { words: c.words, print: 21 });
    t.worker.sendsAudioAway = c.away;
    if (c.target === "claude_code") t.send({ type: "voice_target", target: "claude_code" });
    waiting = c.target === "question";
    await t.mic(0, 0.5);
    await t.mic(9_700, c.first);
    await t.mic(0, c.pause);
    await t.mic(9_700, c.second);
    await t.mic(0, 3);
    const back = new Set(t.out.filter((m) => m.type === "turn_retracted").map((m) => m.turn_id));
    return [...did, ...t.turns().filter((m) => !back.has(m.turn_id)).map((m) => `answered ${m.text}`)];
  };

  test(`goes where it goes without a sample, in each of ${cases.length} cases of a pause and slow words`, async () => {
    const different: string[] = [];
    for (const c of cases) {
      const [plain, known] = [await effects(false, c), await effects(true, c)];
      if (JSON.stringify(plain) !== JSON.stringify(known)) different.push(`${JSON.stringify(c)}: ${JSON.stringify(plain)} ${JSON.stringify(known)}`);
    }
    expect(different).toEqual([]);
  }, 60_000);
});

test("without a sample the last words are not shown once more right before the turn that carries them", async () => {
  const t = await room({}, false, (w) => (w.prints = () => Promise.resolve([])));
  takesTime(t, { words: 100, print: 0 });
  await t.says(ME);
  expect(types(t, "user_partial", "user_turn")).toEqual(["user_turn"]);
});
