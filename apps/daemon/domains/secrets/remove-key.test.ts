import { afterEach, expect, spyOn, test } from "bun:test";
import { forgetResolved, KEYCHAIN_SERVICE, removeKey, resolveSecret, testKeychain, type ApiKeyName } from "./index.js";

const fake = testKeychain()!;
const ACCOUNTS = [
  "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GOOGLE_API_KEY", "MODEL_XAI_API_KEY", "COMPAT_LAB_API_KEY", "COMPAT_LAB_5F0542715B22F699_API_KEY",
  "SPEECH_CUSTOM_API_KEY", "CHATGPT_OAUTH", "CHATGPT_OAUTH_a0", "CHATGPT_HOST_ID", "connector.notes.oauth", "connector.notes.env.OPENAI_API_KEY",
];
const DELETABLE = ACCOUNTS.slice(0, 6) as ApiKeyName[];
const NAME = "OPENAI_API_KEY";
const VALUE = ["test", "remove", "not-a-real-key"].join("-");

const kept = (): string[] => ACCOUNTS.filter((a) => fake.get(KEYCHAIN_SERVICE, a).ok);
const fill = async (): Promise<void> => {
  for (const a of ACCOUNTS) await fake.set(KEYCHAIN_SERVICE, a, VALUE);
};
const spies: { mockRestore(): void }[] = [];
afterEach(async () => {
  for (const s of spies.splice(0)) s.mockRestore();
  for (const a of ACCOUNTS) await fake.delete(KEYCHAIN_SERVICE, a);
  for (const a of DELETABLE) forgetResolved(a);
});

test("each model service key is deleted alone, and a second time is harmless", async () => {
  for (const name of DELETABLE) {
    await fill();
    expect(await removeKey(name)).toBe("gone");
    expect(kept()).toEqual(ACCOUNTS.filter((a) => a !== name));
    expect(await removeKey(name)).toBe("gone");
  }
});

test("an item that is not the key of a model service is refused before the Keychain is reached", async () => {
  await fill();
  const reached = [spyOn(fake, "delete"), spyOn(fake, "get")];
  spies.push(...reached);
  for (const name of [...ACCOUNTS.slice(6), "", "OPENAI_API_KEY\n", "openai_api_key", "MODEL_API_KEY", "XANTHROPIC_API_KEY"]) await expect(removeKey(name as ApiKeyName)).rejects.toThrow("not the key of a model service");
  for (const spy of reached) expect(spy).not.toHaveBeenCalled();
});

test("copies in other keychains are deleted too, and the key is not remembered", async () => {
  await fill();
  expect(resolveSecret(NAME).ok).toBe(true);
  const real = fake.delete.bind(fake);
  let copies = 3;
  spies.push(spyOn(fake, "delete").mockImplementation(async (s, a) => { if (--copies === 0) await real(s, a); }));
  expect(await removeKey(NAME)).toBe("gone");
  expect([copies, resolveSecret(NAME).ok]).toEqual([0, false]);
});

test("a delete that does nothing or fails is told as still there; a denied check is told as not checked", async () => {
  await fill();
  const del = spyOn(fake, "delete").mockResolvedValue(undefined);
  spies.push(del);
  expect(await removeKey(NAME)).toBe("still_there");
  expect(del.mock.calls.length).toBe(5);
  del.mockRejectedValue(new Error("no tool"));
  expect(await removeKey(NAME)).toBe("still_there");
  spies.push(spyOn(fake, "get").mockReturnValue({ ok: false, reason: "acl_denied" }));
  expect(await removeKey(NAME)).toBe("not_checked");
});
