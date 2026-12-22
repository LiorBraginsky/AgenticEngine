import { expect, test } from "bun:test";
import { SIGNAL_IDS } from "./policy.js";
import { IOREG_ARGV, MacSignalSource, parseIoregLock } from "./signals.js";

const UNLOCKED = `<?xml version="1.0"?><plist><dict><key>IOConsoleUsers</key><array><dict>
<key>kCGSSessionOnConsoleKey</key><true/><key>kCGSSessionUserNameKey</key><string>someone</string></dict></array></dict></plist>`;
const LOCKED = UNLOCKED.replace("<key>kCGSSessionOnConsoleKey</key>", "<key>CGSSessionScreenIsLocked</key>\n<true/><key>kCGSSessionOnConsoleKey</key>");

test("ioreg: lock key true → blocked; session list without it → clear; anything else → unknown", () => {
  expect(parseIoregLock(LOCKED)).toBe("blocked");
  expect(parseIoregLock(UNLOCKED)).toBe("clear");
  expect(parseIoregLock(UNLOCKED.replace("<key>kCGSSessionOnConsoleKey</key>", "<key>CGSSessionScreenIsLocked</key><false/>"))).toBe("clear");
  expect(parseIoregLock("")).toBe("unknown");
  expect(parseIoregLock("garbage")).toBe("unknown");
});

test("MacSignalSource runs ioreg as an argument array; a failed run is unknown; other signals stay unknown", async () => {
  const calls: (readonly string[])[] = [];
  const ok = new MacSignalSource(async (argv) => {
    calls.push(argv);
    return LOCKED;
  });
  const s = await ok.read();
  expect(calls).toEqual([IOREG_ARGV]);
  expect(s.locked).toBe("blocked");
  expect(s.focus).toBe("unknown");
  expect(s.mic_in_use).toBe("unknown");
  const undetected = SIGNAL_IDS.filter((id) => id !== "locked");
  expect(undetected).toEqual(expect.arrayContaining(["camera_in_use", "screen_shared", "meeting"]));
  expect(undetected.map((id) => [id, s[id]])).toEqual(undetected.map((id) => [id, "unknown"]));
  const failed = await new MacSignalSource(async () => undefined).read();
  expect(failed.locked).toBe("unknown");
});

test("ioreg: a console list with no session on the console is unknown (fail closed)", () => {
  expect(parseIoregLock("<plist><dict><key>IOConsoleUsers</key><array><dict><key>kCGSSessionUserNameKey</key><string>x</string></dict></array></dict></plist>")).toBe("unknown");
});
