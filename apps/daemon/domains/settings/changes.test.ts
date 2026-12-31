import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RulesReply } from "@agentic/contracts";
import type { HttpBinding } from "@agentic/kernel";
import { RuleBook } from "./rules.js";
import { rulesRoutes } from "./rules-routes.js";
import { SettingChanges, type ProposedChange } from "./changes.js";

function change(key: string, apply: () => boolean = () => true): ProposedChange {
  return { key, text: `Add ${key}`, accept: "Add", refuse: "Don't add", done: `${key} added`, apply };
}

test("nothing is applied until its button is pressed, and then only once", () => {
  const changes = new SettingChanges();
  let applied = 0;
  changes.propose(change("Polish", () => (applied++, true)));
  const [card] = changes.waiting();
  expect(card).toMatchObject({ kind: "change", text: "Add Polish", accept: "Add", refuse: "Don't add", done: "Polish added" });
  expect(applied).toBe(0);
  expect(changes.answer(card!.id, "save")).toEqual({ ok: true });
  expect(changes.answer(card!.id, "save")).toBeUndefined();
  expect(applied).toBe(1);
});

test("a refused change is never applied; one that could not be saved waits for another try", () => {
  const changes = new SettingChanges();
  const tries = [false, true];
  changes.propose(change("Polish", () => { throw new Error("must not run"); }));
  expect(changes.answer(changes.waiting()[0]!.id, "remove")).toEqual({ ok: true });
  expect(changes.waiting()).toEqual([]);
  changes.propose(change("Czech", () => tries.shift()!));
  const { id } = changes.waiting()[0]!;
  expect(changes.answer(id, "save")).toEqual({ ok: false, reason: "failed" });
  expect(changes.answer(id, "save")).toEqual({ ok: true });
});

test("the same change asked twice stays one card; a withdrawn one is gone", () => {
  const changes = new SettingChanges();
  changes.propose(change("Polish"));
  const before = changes.waiting();
  changes.propose(change("Polish"));
  changes.propose(change("Czech"));
  expect(changes.waiting()[0]).toEqual(before[0]!);
  changes.withdraw("Polish");
  expect(changes.waiting().map((c) => c.text)).toEqual(["Add Czech"]);
});

test("a change asked again is applied as it was asked last, and only the newest four wait", () => {
  const changes = new SettingChanges();
  const applied: string[] = [];
  changes.propose(change("Polish", () => (applied.push("first"), true)));
  changes.propose(change("Polish", () => (applied.push("last"), true)));
  changes.answer(changes.waiting()[0]!.id, "save");
  expect(applied).toEqual(["last"]);
  for (const key of ["a", "b", "c", "d", "e"]) changes.propose(change(key));
  expect(changes.waiting().map((c) => c.text)).toEqual(["Add b", "Add c", "Add d", "Add e"]);
});

async function notices(route: HttpBinding): Promise<RulesReply["notices"]> {
  const handle = typeof route === "function" ? route : route.handle;
  const res = await handle(new Request("http://127.0.0.1/settings/rules"), { params: {} } as never);
  return RulesReply.parse(await res.json()).notices;
}

test("the window gets changes beside the rules, and its answer reaches the change", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "changes-"));
  try {
    const changes = new SettingChanges();
    let applied = false;
    changes.propose(change("Polish", () => (applied = true)));
    const rules = new RuleBook({ dataDir });
    rules.ask("Always include prices.");
    const sent: unknown[] = [];
    const routes = rulesRoutes({ rules, changes, readJson: () => Promise.resolve({ ok: true, body: sent[0] }) });
    const [ask, card] = await notices(routes["settings.rules"]);
    expect([ask!.kind, card!.kind]).toEqual(["ask", "change"]);
    sent.push({ id: card!.id, answer: "save" });
    const left = await notices(routes["settings.rules-answer"]);
    expect(applied).toBe(true);
    expect(left).toEqual([ask!]);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
