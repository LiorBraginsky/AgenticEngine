import { describe, expect, test } from "bun:test";
import { presenceFor } from "./presence.js";

describe("voice → presence events", () => {
  test("starting and stopping a session", () => {
    expect(presenceFor("idle", "loading")).toEqual([]);
    expect(presenceFor("loading", "listening")).toEqual(["listen-start"]);
    expect(presenceFor("hearing", "idle")).toEqual(["listen-stop"]);
  });

  test("speaking start and end inside a session", () => {
    expect(presenceFor("thinking", "speaking")).toEqual(["speak-start"]);
    // After the reply the mic is open again: the orb must show listening, not rest.
    expect(presenceFor("speaking", "listening")).toEqual(["speak-end", "listen-start"]);
    expect(presenceFor("speaking", "hearing")).toEqual(["speak-end", "listen-start"]);
    expect(presenceFor("speaking", "thinking")).toEqual(["speak-end", "listen-start"]);
  });

  test("mute or error while speaking ends speech before the session look", () => {
    expect(presenceFor("speaking", "muted")).toEqual(["speak-end", "listen-stop"]);
    expect(presenceFor("speaking", "error")).toEqual(["speak-end", "listen-stop"]);
  });

  test("no repeats for the same state", () => {
    expect(presenceFor("listening", "listening")).toEqual([]);
    expect(presenceFor("listening", "hearing")).toEqual([]);
  });
});
