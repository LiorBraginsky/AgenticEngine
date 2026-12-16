/**
 * Frames that crossed the wire in the test suite, against the shipped @agentic/protocol and
 * @agentic/voice-wire schemas. frames.json lists, per exported schema, the frames it must accept
 * and the ones it must refuse (an unknown type, a bad value, a missing field, junk). An accepted
 * frame parses to itself: no key is added, dropped or reordered.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as protocol from "@agentic/protocol";
import * as voiceWire from "@agentic/voice-wire";

interface AnySchema {
  safeParse(input: unknown): { success: boolean; data?: unknown };
}

const PACKAGES: Record<string, Record<string, unknown>> = { protocol, "voice-wire": voiceWire };

const isSchema = (v: unknown): v is AnySchema => v !== null && typeof v === "object" && typeof (v as { safeParse?: unknown }).safeParse === "function";

type Fixture = Record<string, { accepted: unknown[]; refused: unknown[] }>;
const frames = JSON.parse(readFileSync(join(import.meta.dir, "frames.json"), "utf8")) as Fixture;

function schemaOf(key: string): AnySchema {
  const dot = key.indexOf(".");
  const schema = PACKAGES[key.slice(0, dot)]?.[key.slice(dot + 1)];
  if (!isSchema(schema)) throw new Error(`frames.json names ${key}, which is no exported schema`);
  return schema;
}

test("frames.json holds accepted and refused frames, and only for exported schemas", () => {
  const keys = Object.keys(frames);
  expect(keys.length).toBeGreaterThan(0);
  for (const key of keys) {
    schemaOf(key);
    expect(frames[key]!.accepted.length + frames[key]!.refused.length).toBeGreaterThan(0);
  }
  expect(keys).toEqual(expect.arrayContaining(["protocol.Envelope", "voice-wire.ClientMessage", "voice-wire.ServerMessage"]));
});

for (const [key, { accepted, refused }] of Object.entries(frames)) {
  describe(key, () => {
    test(`accepts its ${accepted.length} frames, each parsed to itself`, () => {
      const schema = schemaOf(key);
      const wrong = accepted.filter((f) => {
        const r = schema.safeParse(f);
        return !r.success || JSON.stringify(r.data) !== JSON.stringify(f);
      });
      expect(wrong).toEqual([]);
    });

    test(`refuses its ${refused.length} frames without throwing`, () => {
      const schema = schemaOf(key);
      expect(refused.filter((f) => schema.safeParse(f).success)).toEqual([]);
    });
  });
}
