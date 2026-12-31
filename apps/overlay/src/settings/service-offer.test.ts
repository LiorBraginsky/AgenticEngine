import { expect, test } from "bun:test";
import { A, DEFAULT, routerView } from "./my-models.test-util.js";
import { keyToFix } from "./service-offer.js";
import type { KeyState, SettingsView } from "./types.js";

const ACCOUNT = { company: "Claude", place: "Console", keysAt: "https://console.example/keys" };

function answering(brain: string | null, state: KeyState, more: { isUnread?: boolean; agent?: SettingsView["settings"]["agent"] } = {}): SettingsView {
  const view = routerView({ agent: more.agent ?? "llm", models: { brain, fast: null, memory: null } }, state);
  view.status.keys = view.status.keys.map((k) => ({ ...k, state }));
  view.catalog.providers = view.catalog.providers.map((p) => (p.keyProvider === "anthropic" ? { ...p, account: ACCOUNT } : p));
  if (more.isUnread === true) view.status.running.brain = { ref: null, error: "no key" };
  return view;
}

test.each([
  ["a missing key", answering(DEFAULT, "missing"), undefined, "anthropic"],
  ["a denied key", answering(DEFAULT, "denied"), undefined, "anthropic"],
  ["a denied key of the usual model", answering(null, "denied", { isUnread: true }), undefined, "anthropic"],
  ["a refused key", answering(DEFAULT, "present"), "key_refused", "anthropic"],
  ["a key nobody here can check", answering(A, "present"), undefined, "compat:router"],
  ["a key that works", answering(DEFAULT, "present"), undefined, undefined],
  ["a key without credit", answering(DEFAULT, "present"), "no_credit", undefined],
  ["no model chosen yet", answering(null, "missing", { isUnread: true }), undefined, undefined],
  ["the test agent", answering(DEFAULT, "denied", { agent: "mock" }), undefined, undefined],
] as const)("the service whose key needs a person, with %s", (_name, view, trouble, page) => {
  expect(keyToFix(view, () => trouble)).toBe(page);
});
