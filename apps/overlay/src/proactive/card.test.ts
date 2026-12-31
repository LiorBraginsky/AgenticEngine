import { expect, test } from "bun:test";
import type { CardEvent, OutboxItem } from "./api.js";
import { renderProactiveCard, type CardHandlers } from "./card.js";

const item = (over: Partial<OutboxItem> = {}): OutboxItem => ({
  id: "11111111-1111-4111-8111-111111111111",
  seq: 1,
  createdAt: "2026-12-10T12:00:00.000Z",
  text: "Your draft to Dana is ready.",
  trigger: { kind: "ritual", label: "Evening close" },
  state: "card",
  canSay: true,
  why: "Speak first is set to ask each time. Trigger: Evening close.",
  ...over,
});

function harness(reply: "ok" | "voice_off" | "say_off" | "failed" = "ok", actionOk = true) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const events: CardEvent[] = [];
  let closed = 0;
  const actions: unknown[] = [];
  const h: CardHandlers = {
    event: async (ev) => { events.push(ev); return reply; },
    action: async (a) => { actions.push(a); return actionOk; },
    close: () => { closed++; },
  };
  return { host, events, actions, h, closed: () => closed };
}
async function until(cond: () => boolean, what: string, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise<void>((r) => setTimeout(r, 1));
  }
}
const btn = (host: HTMLElement, key: string) => host.querySelector<HTMLButtonElement>(`[data-proactive="${key}"]`);

test("shows the trigger and the text as plain text, never markup", () => {
  const t = harness();
  renderProactiveCard(t.host, item({ text: "<img src=x onerror=alert(1)>" }), t.h);
  expect(t.host.querySelector(".proactive-text")?.textContent).toBe("<img src=x onerror=alert(1)>");
  expect(t.host.querySelector("img")).toBeNull();
  expect(t.host.querySelector(".proactive-kind")?.textContent).toBe("Ritual · Evening close");
});

test("Why? reveals the reason and tells the daemon; × dismisses and closes", async () => {
  const t = harness();
  renderProactiveCard(t.host, item(), t.h);
  const why = t.host.querySelector<HTMLElement>(".proactive-why");
  expect(why?.hidden).toBe(true);
  btn(t.host, "why")?.click();
  expect(why?.hidden).toBe(false);
  t.host.querySelector<HTMLButtonElement>(".card-close")?.click();
  await until(() => t.events.length === 2, "dismissed");
  expect(t.events).toEqual(["why", "dismissed"]);
  expect(t.closed()).toBe(1);
});

test("Don't speak today and Never speak for this close the card once the daemon saved them", async () => {
  for (const key of ["mute_today", "never"] as const) {
    const t = harness();
    renderProactiveCard(t.host, item(), t.h);
    btn(t.host, key)?.click();
    await until(() => t.closed() === 1, `${key} closes`);
    expect(t.events).toEqual([key]);
    expect(t.closed()).toBe(1);
  }
  const failed = harness("failed");
  renderProactiveCard(failed.host, item(), failed.h);
  btn(failed.host, "never")?.click();
  await until(() => failed.host.querySelector<HTMLElement>(".proactive-note")?.hidden === false, "the failure note");
  expect(failed.closed()).toBe(0);
  expect(failed.host.querySelector<HTMLElement>(".proactive-note")?.hidden).toBe(false);
});

test("Say it: shown only when allowed and not yet spoken; voice off says how to hear it", async () => {
  const off = harness();
  renderProactiveCard(off.host, item({ canSay: false }), off.h);
  expect(btn(off.host, "say")).toBeNull();
  const spoken = harness();
  renderProactiveCard(spoken.host, item({ state: "spoken" }), spoken.h);
  expect(btn(spoken.host, "say")).toBeNull();
  const t = harness("voice_off");
  renderProactiveCard(t.host, item(), t.h);
  btn(t.host, "say")?.click();
  await until(() => t.host.querySelector<HTMLElement>(".proactive-note")?.hidden === false, "the voice note");
  expect(t.events).toEqual(["say"]);
  expect(t.host.querySelector(".proactive-note")?.textContent).toBe("Turn voice on to hear it.");
});

test("Say it after speak first was set to Never: says so (not 'turn voice on')", async () => {
  const t = harness("say_off");
  renderProactiveCard(t.host, item(), t.h);
  btn(t.host, "say")?.click();
  await until(() => t.host.querySelector<HTMLElement>(".proactive-note")?.hidden === false, "the note");
  expect(t.host.querySelector(".proactive-note")?.textContent).toBe("Speak first is off in Settings → Voice and language.");
});

test("the trigger's action: Start runs it and closes; a failure keeps the card", async () => {
  const t = harness();
  renderProactiveCard(t.host, item({ action: { kind: "start_ritual", runId: "run-1" } }), t.h);
  expect(btn(t.host, "action")?.textContent).toContain("Start");
  btn(t.host, "action")?.click();
  await until(() => t.closed() === 1, "the action to close the card");
  expect(t.actions).toEqual([{ kind: "start_ritual", runId: "run-1" }]);
  expect(t.events).toEqual(["opened"]);
  expect(t.closed()).toBe(1);
  const bad = harness("ok", false);
  renderProactiveCard(bad.host, item({ action: { kind: "open_commitments" } }), bad.h);
  btn(bad.host, "action")?.click();
  await until(() => bad.host.querySelector<HTMLElement>(".proactive-note")?.hidden === false, "the action failure note");
  expect(bad.closed()).toBe(0);
  expect(btn(bad.host, "action")?.disabled).toBe(false);
});

test("a card about a task opens that task", async () => {
  const t = harness();
  const action = { kind: "open_task" as const, taskId: "11111111-1111-4111-8111-000000000001" };
  renderProactiveCard(t.host, item({ trigger: { kind: "task", label: "Background tasks" }, action }), t.h);
  expect(btn(t.host, "action")?.textContent).toBe("Open task");
  btn(t.host, "action")?.click();
  await until(() => t.closed() === 1, "closed");
  expect([t.actions, t.events]).toEqual([[action], ["opened"]]);
});

test("the news about a reached limit leads to the Limits page", async () => {
  const t = harness();
  renderProactiveCard(t.host, item({ text: "You reached your $10 limit for tasks this month.", trigger: { kind: "limit", label: "Tasks this month" }, action: { kind: "open_limits" } }), t.h);
  expect([t.host.querySelector(".proactive-kind")?.textContent, btn(t.host, "action")?.textContent]).toStrictEqual(["Limit · Tasks this month", "Open Limits"]);
  btn(t.host, "action")?.click();
  await until(() => t.closed() === 1, "the card to close");
  expect(t.actions).toStrictEqual([{ kind: "open_limits" }]);
});

test("a limit that holds work asks: go on this month, or open Limits", async () => {
  const ask = { month: "2026-12", usd: { total: 20, task: 10 } };
  const news = item({ trigger: { kind: "limit", label: "Tasks this month" }, action: { kind: "open_limits", ask } });
  const yes = harness();
  renderProactiveCard(yes.host, news, yes.h);
  expect([...yes.host.querySelectorAll(".proactive-actions button")].map((b) => b.textContent)).toStrictEqual(["Say it", "Open Limits", "Go on this month"]);
  btn(yes.host, "action")?.click();
  await until(() => yes.closed() === 1, "the card to close");
  expect(yes.actions).toStrictEqual([{ kind: "go_on_this_month", ...ask }]);

  const failed = harness("ok", false);
  renderProactiveCard(failed.host, news, failed.h);
  btn(failed.host, "action")?.click();
  await until(() => failed.host.querySelector<HTMLElement>(".proactive-note")?.hidden === false, "the note");
  expect([failed.closed(), failed.host.querySelector(".proactive-note")?.textContent]).toStrictEqual([0, "Couldn't save that. Try Settings → Spending → Limits."]);
});

test("the speech buttons say they only stop speaking, and are there only where they change something", () => {
  const links = (over: Partial<OutboxItem>): (string | null)[] => {
    const t = harness();
    renderProactiveCard(t.host, item(over), t.h);
    return [...t.host.querySelectorAll(".proactive-link")].map((b) => b.textContent);
  };
  expect(links({})).toEqual(["Why?", "Don't speak today", "Never speak for this"]);
  expect(links({ trigger: { kind: "reminder", label: "Call the bank" } })).toEqual(["Why?", "Don't speak today"]);
  expect(links({ canSay: false })).toEqual(["Why?"]);
});
