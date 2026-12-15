import { describe, expect, test } from "bun:test";
import { normalisedNames, parseJunit } from "./test-names.js";

const BEFORE = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3">
  <testsuite name="packages/daemon/src/voice/hub.test.ts" file="packages/daemon/src/voice/hub.test.ts">
    <testsuite name="hub" file="packages/daemon/src/voice/hub.test.ts" line="3">
      <testcase name="a -&gt; b &amp; &quot;c&quot;" classname="hub" file="packages/daemon/src/voice/hub.test.ts" line="4" />
      <testcase name="same" classname="hub" file="packages/daemon/src/voice/hub.test.ts" line="5">
        <failure type="Error" message="x">x</failure>
      </testcase>
      <testcase name="same" classname="hub" file="packages/daemon/src/voice/hub.test.ts" line="6" />
    </testsuite>
  </testsuite>
  <testsuite name="smoke.test.ts" file="smoke.test.ts">
    <testcase name="wired" classname="" file="smoke.test.ts" line="3" />
  </testsuite>
</testsuites>`;

describe("test-names", () => {
  test("parses every testcase with its entities decoded", () => {
    expect(parseJunit(BEFORE)).toEqual([
      { file: "packages/daemon/src/voice/hub.test.ts", classname: "hub", name: 'a -> b & "c"' },
      { file: "packages/daemon/src/voice/hub.test.ts", classname: "hub", name: "same" },
      { file: "packages/daemon/src/voice/hub.test.ts", classname: "hub", name: "same" },
      { file: "smoke.test.ts", classname: "", name: "wired" },
    ]);
  });

  test("old and new paths normalise to the same list; repeats are counted", () => {
    const after = BEFORE.replaceAll("packages/daemon/src/voice/", "apps/daemon/domains/voice/");
    const expected = ['apps/daemon/domains/voice/hub.test.ts :: hub > a -> b & "c"', "apps/daemon/domains/voice/hub.test.ts :: hub > same (x2)", "smoke.test.ts :: wired"];
    expect(normalisedNames(parseJunit(BEFORE))).toEqual(expected);
    expect(normalisedNames(parseJunit(after))).toEqual(expected);
  });
});
