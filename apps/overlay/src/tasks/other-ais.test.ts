import { expect, test } from "bun:test";
import type { SettingsView } from "@agentic/contracts";
import { otherAis } from "./other-ais.js";

type Provider = SettingsView["catalog"]["providers"][number];
const provider = (vendor: string, over: Partial<Provider> = {}): Provider => ({ vendor, label: vendor.toUpperCase(), connection: "api-key", suggestedModels: [`${vendor}-1`], ...over }) as Provider;

function choices(providers: Provider[], present: string[], brain: string | null = null) {
  const view = { settings: { endpoints: {}, models: { brain } }, status: { keys: present.map((p) => ({ provider: p, state: "present" })) }, catalog: { providers } };
  return otherAis(view as unknown as SettingsView).map((c) => c.label);
}

test("only connections that are ready are offered, under the names of the catalogue", () => {
  expect(choices([provider("aa"), provider("bb"), provider("cc", { comingSoon: true })], ["aa", "cc"])).toEqual(["aa-1 · AA"]);
});

test("the AI chosen in Settings comes first, also a local one, and is not offered twice", () => {
  expect(choices([provider("aa"), provider("lo", { connection: "local" })], ["aa"], "lo:small")).toEqual(["small · LO", "aa-1 · AA"]);
  expect(choices([provider("aa")], ["aa"], "aa:aa-1")).toEqual(["aa-1 · AA"]);
});

test("the AI chosen in Settings is not offered while its key is missing", () => {
  const view = { settings: { endpoints: {}, models: { brain: "aa:aa-1" } }, status: { keys: [{ provider: "aa", state: "missing" }] }, catalog: { providers: [provider("aa")] } };
  expect(otherAis(view as unknown as SettingsView)).toStrictEqual([]);
});

test("an AI that is paused or off for tasks is not offered for a new task", () => {
  const view = { settings: { endpoints: {}, models: { brain: "aa:aa-1" }, myModels: [{ ref: "aa:aa-1", name: "One", tasks: false }, { ref: "bb:bb-1", name: "Two", paused: true }] }, status: { keys: ["aa", "bb", "cc"].map((p) => ({ provider: p, state: "present" })) }, catalog: { providers: [provider("aa"), provider("bb"), provider("cc")] } };
  expect(otherAis(view as unknown as SettingsView).map((c) => c.ref)).toEqual(["cc:cc-1"]);
});
