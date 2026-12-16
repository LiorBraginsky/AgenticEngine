/**
 * The example apps' inline scripts against a fake MCP Apps host (happy-dom with script
 * evaluation, the app in a real srcdoc iframe). Checks the hand-written app side of the
 * protocol: ui/initialize → ui/notifications/initialized, tool-input / tool-result rendering,
 * ui/notifications/size-changed, the checklist's tools/call save round trip, the notes card's
 * delete round trip, and the weather card's rendering.
 * Real WKWebView sandbox/CSP enforcement still needs a live demo.
 */
import { afterEach, expect, test } from "bun:test";
import { Window, type Document, type HTMLButtonElement, type HTMLInputElement } from "happy-dom";
import { CHECKLIST_URI, ENGINE_EXAMPLES_FLAG, FOCUS_TIMER_URI, NOTES_URI, WEATHER_URI, engineExamplesArgs, exampleAppHtml } from "./engine-examples-server.js";

type Rpc = { jsonrpc: "2.0"; id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };

const windows: Window[] = [];
afterEach(async () => {
  for (const w of windows.splice(0)) await w.happyDOM.close();
});

async function waitFor(cond: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("waitFor: condition not met before deadline");
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Mounts the app HTML in a srcdoc iframe; returns what it posted and a way to answer it. */
async function mountApp(uri: string) {
  const html = exampleAppHtml(uri);
  if (html === undefined) throw new Error(`no app ${uri}`);
  // Script evaluation is what this test is about: the app's own inline script must run.
  const win = new Window({ settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true } as never });
  windows.push(win);
  const posted: Rpc[] = [];
  win.addEventListener("message", (e) => posted.push((e as unknown as { data: Rpc }).data));
  const iframe = win.document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("srcdoc", html);
  win.document.body.appendChild(iframe);
  await waitFor(() => posted.some((m) => m.method === "ui/initialize"));
  const frame = iframe.contentWindow as unknown as {
    postMessage(msg: unknown, origin: string): void;
    document: Document;
  };
  // happy-dom does no layout: give the document a size so the app has something to report.
  const root = frame.document.documentElement as unknown as { getBoundingClientRect: () => { width: number; height: number } };
  root.getBoundingClientRect = () => ({ width: 304, height: 236 });
  const send = (msg: unknown) => frame.postMessage(msg, "*");
  const doc = frame.document;
  return { posted, send, doc };
}

function initializeReply(id: number) {
  return {
    jsonrpc: "2.0",
    id,
    result: {
      protocolVersion: "2026-01-26",
      hostInfo: { name: "AgenticEngine", version: "0.1.0" },
      hostCapabilities: { openLinks: {}, serverTools: {} },
      hostContext: { theme: "dark", displayMode: "inline" },
    },
  };
}

async function handshake(app: Awaited<ReturnType<typeof mountApp>>, name: string) {
  const init = app.posted.find((m) => m.method === "ui/initialize")!;
  expect(init.id).toBeNumber();
  expect(init.params).toEqual({ appInfo: { name, version: "1.0.0" }, appCapabilities: {}, protocolVersion: "2026-01-26" });
  app.send(initializeReply(init.id!));
  await waitFor(() => app.posted.some((m) => m.method === "ui/notifications/initialized"));
  await waitFor(() => app.posted.some((m) => m.method === "ui/notifications/size-changed"));
  expect(app.posted.find((m) => m.method === "ui/notifications/size-changed")!.params).toEqual({ width: 304, height: 236 });
  expect(app.doc.documentElement.getAttribute("data-theme")).toBe("dark");
}

test("checklist: handshake, renders tool input then the tool result, ticks, and saves via tools/call", async () => {
  const app = await mountApp(CHECKLIST_URI);
  await handshake(app, "engine-examples-checklist");

  app.send({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { title: "Trip", items: ["Passport", "Charger"] } } });
  await waitFor(() => app.doc.querySelectorAll("#items input[type=checkbox]").length === 2);
  const save = (app.doc.querySelector("#save") as unknown as HTMLButtonElement);
  expect(save.disabled).toBe(true); // no list id until the tool result arrives

  app.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { content: [{ type: "text", text: "ok" }], structuredContent: { list_id: "abc-123", title: "Trip <b>", items: [{ text: "Passport", done: false }, { text: "<img src=x>", done: false }] } },
  });
  await waitFor(() => app.doc.querySelector("#title")!.textContent === "Trip <b>");
  expect(app.doc.querySelector("#title b")).toBeNull();
  expect(app.doc.querySelector("#items img")).toBeNull();
  expect(app.doc.querySelector("#count")!.textContent).toBe("0 of 2 done");

  const box = (app.doc.querySelector('#items input[data-index="0"]') as unknown as HTMLInputElement);
  box.checked = true;
  box.dispatchEvent(new app.doc.defaultView!.Event("change"));
  expect(app.doc.querySelector("#count")!.textContent).toBe("1 of 2 done");
  expect(save.disabled).toBe(false);

  save.click();
  await waitFor(() => app.posted.some((m) => m.method === "tools/call"));
  const call = app.posted.find((m) => m.method === "tools/call")!;
  expect(call.params).toEqual({ name: "save_checklist", arguments: { list_id: "abc-123", title: "Trip <b>", items: [{ text: "Passport", done: true }, { text: "<img src=x>", done: false }] } });

  // A refusal (policy "ask") is shown, and Save stays available.
  app.send({ jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: "the user has not allowed save_checklist yet" }], isError: true } });
  await waitFor(() => app.doc.querySelector("#msg")!.getAttribute("data-kind") === "error");
  expect(app.doc.querySelector("#msg")!.textContent).toContain("has not allowed");
  expect(save.disabled).toBe(false);

  save.click();
  await waitFor(() => app.posted.filter((m) => m.method === "tools/call").length === 2);
  const again = app.posted.filter((m) => m.method === "tools/call")[1]!;
  app.send({ jsonrpc: "2.0", id: again.id, result: { content: [{ type: "text", text: "Saved: 1 of 2 done." }] } });
  await waitFor(() => app.doc.querySelector("#msg")!.getAttribute("data-kind") === "ok");
  expect(app.doc.querySelector("#msg")!.textContent).toBe("Saved: 1 of 2 done.");
  expect(save.disabled).toBe(true);
});

test("checklist: answers host ping, ignores messages that are not JSON-RPC", async () => {
  const app = await mountApp(CHECKLIST_URI);
  await handshake(app, "engine-examples-checklist");
  app.send("not an object");
  app.send({ jsonrpc: "1.0", method: "ui/notifications/tool-result", params: { structuredContent: { list_id: "x", items: ["a"] } } });
  app.send({ jsonrpc: "2.0", id: 99, method: "ping" });
  await waitFor(() => app.posted.some((m) => (m as { id?: number; result?: unknown }).id === 99));
  expect(app.posted.find((m) => (m as { id?: number }).id === 99)).toEqual({ jsonrpc: "2.0", id: 99, result: {} });
  expect(app.doc.querySelector("#items")!.textContent).toContain("Waiting for items");
});

test("focus timer: handshake, minutes and label from the tool input, start / pause / reset", async () => {
  const app = await mountApp(FOCUS_TIMER_URI);
  expect(app.doc.querySelector("#clock")!.textContent).toBe("25:00");
  await handshake(app, "engine-examples-focus-timer");

  app.send({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { minutes: 15, label: "Write the spec" } } });
  await waitFor(() => app.doc.querySelector("#clock")!.textContent === "15:00");
  expect(app.doc.querySelector("#label")!.textContent).toBe("Write the spec");

  const toggle = (app.doc.querySelector("#toggle") as unknown as HTMLButtonElement);
  toggle.click();
  expect(toggle.textContent).toBe("Pause");
  expect(app.doc.querySelector("#state")!.textContent).toBe("Focusing");
  toggle.click();
  expect(toggle.textContent).toBe("Resume");
  expect(app.doc.querySelector("#state")!.textContent).toBe("Paused");
  (app.doc.querySelector("#reset") as unknown as HTMLButtonElement).click();
  expect(app.doc.querySelector("#clock")!.textContent).toBe("15:00");
  expect(toggle.textContent).toBe("Start");

  // Out-of-range input is ignored, not trusted.
  app.send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [], structuredContent: { minutes: 100000 } } });
  app.send({ jsonrpc: "2.0", id: 7, method: "ping" });
  await waitFor(() => app.posted.some((m) => (m as { id?: number }).id === 7));
  expect(app.doc.querySelector("#clock")!.textContent).toBe("15:00");
});

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

test("notes: handshake, renders the tool result as text only, deletes via tools/call delete_note", async () => {
  const app = await mountApp(NOTES_URI);
  await handshake(app, "engine-examples-notes");
  expect(app.doc.querySelector("#notes")!.textContent).toContain("Loading notes");

  app.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      content: [{ type: "text", text: "ok" }],
      structuredContent: {
        notes: [
          { id: ID_B, text: "<img src=x onerror=alert(1)>", created_at: "2026-12-10T09:30:00.000Z" },
          { id: ID_A, title: "Shopping <b>", text: "Buy milk", created_at: "2026-12-09T08:00:00.000Z" },
          { id: "not-a-uuid", text: "dropped", created_at: "2026-12-09T08:00:00.000Z" },
        ],
        total: 2,
        added_id: ID_B,
      },
    },
  });
  await waitFor(() => app.doc.querySelectorAll("#notes button.delete").length === 2);
  expect(app.doc.querySelector("#count")!.textContent).toBe("2 notes");
  expect(app.doc.querySelector("#notes img")).toBeNull();
  expect(app.doc.querySelector("#notes b")).toBeNull();
  expect(app.doc.querySelector("#notes")!.textContent).toContain("<img src=x onerror=alert(1)>");
  expect(app.doc.querySelector("#notes .ntitle")!.textContent).toBe("Shopping <b>");
  expect(app.doc.querySelector("#notes")!.textContent).not.toContain("dropped");
  expect(app.doc.querySelector("#notes li.added button")!.getAttribute("data-id")).toBe(ID_B);

  const del = app.doc.querySelector(`#notes button[data-id="${ID_A}"]`) as unknown as HTMLButtonElement;
  del.click();
  expect(del.disabled).toBe(true);
  await waitFor(() => app.posted.some((m) => m.method === "tools/call"));
  const call = app.posted.find((m) => m.method === "tools/call")!;
  expect(call.params).toEqual({ name: "delete_note", arguments: { id: ID_A } });

  // A refusal (policy "ask") is shown, and the note stays deletable.
  app.send({ jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: "the user has not allowed delete_note yet" }], isError: true } });
  await waitFor(() => app.doc.querySelector("#msg")!.getAttribute("data-kind") === "error");
  expect(app.doc.querySelector("#msg")!.textContent).toContain("has not allowed");
  expect(del.disabled).toBe(false);
  expect(app.doc.querySelectorAll("#notes button.delete").length).toBe(2);

  del.click();
  await waitFor(() => app.posted.filter((m) => m.method === "tools/call").length === 2);
  const again = app.posted.filter((m) => m.method === "tools/call")[1]!;
  app.send({
    jsonrpc: "2.0",
    id: again.id,
    result: { content: [{ type: "text", text: "Deleted the note." }], structuredContent: { notes: [{ id: ID_B, text: "left", created_at: "2026-12-10T09:30:00.000Z" }], total: 1 } },
  });
  await waitFor(() => app.doc.querySelector("#msg")!.getAttribute("data-kind") === "ok");
  expect(app.doc.querySelectorAll("#notes button.delete").length).toBe(1);
  expect(app.doc.querySelector("#count")!.textContent).toBe("1 note");
  expect(app.doc.querySelector("#notes .ntext")!.textContent).toBe("left");
});

test("notes: an error tool result is shown; an empty list says so", async () => {
  const app = await mountApp(NOTES_URI);
  await handshake(app, "engine-examples-notes");
  app.send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [{ type: "text", text: "There are already 500 notes" }], isError: true } });
  await waitFor(() => app.doc.querySelector("#msg")!.getAttribute("data-kind") === "error");
  expect(app.doc.querySelector("#msg")!.textContent).toContain("500 notes");
  app.send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [], structuredContent: { notes: [], total: 0, query: "milk" } } });
  await waitFor(() => app.doc.querySelector("#notes")!.textContent === "No notes match.");
  expect(app.doc.querySelector("#title")!.textContent).toBe("Notes: \u201cmilk\u201d");
});

test("weather: handshake, place from the tool input, then the tool result: now, one row per day, attribution", async () => {
  const app = await mountApp(WEATHER_URI);
  await handshake(app, "engine-examples-weather");
  expect(app.doc.querySelector("#now")!.hasAttribute("hidden")).toBe(true);
  expect(app.doc.body.textContent).toContain("Data: Open-Meteo");

  app.send({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { place: "Paris" } } });
  await waitFor(() => app.doc.querySelector("#place")!.textContent === "Paris");

  app.send({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      content: [{ type: "text", text: "ok" }],
      structuredContent: {
        place: "Paris, <b>France</b>",
        latitude: 48.85,
        longitude: 2.35,
        timezone: "Europe/Paris",
        units: { temperature: "°C", wind: "km/h" },
        current: { time: "2026-12-10T10:00", temperature: 6.2, apparent_temperature: 3.1, weather_code: 3, wind_speed: 14.5, humidity: 81 },
        daily: [
          { date: "2026-12-10", weather_code: 3, max: 8.1, min: 2.4, precipitation_probability: 10 },
          { date: "2026-12-11", weather_code: 61, max: 9, min: null, precipitation_probability: 80 },
          { date: "2026-12-12", weather_code: 0, max: 7, min: 1, precipitation_probability: null },
        ],
      },
    },
  });
  await waitFor(() => !app.doc.querySelector("#now")!.hasAttribute("hidden"));
  expect(app.doc.querySelector("#place")!.textContent).toBe("Paris, <b>France</b>");
  expect(app.doc.querySelector("#place b")).toBeNull();
  expect(app.doc.querySelector("#temp")!.textContent).toBe("6°C");
  expect(app.doc.querySelector("#cond")!.textContent).toBe("Overcast");
  expect(app.doc.querySelector("#feels")!.textContent).toBe("Feels like 3°C");
  expect(app.doc.querySelector("#wind")!.textContent).toBe("Wind 15 km/h · Humidity 81%");
  const rows = Array.from(app.doc.querySelectorAll("#days li"));
  expect(rows).toHaveLength(3);
  expect(rows.map((r) => r.querySelector(".dname")!.textContent)).toEqual(["Today", "Fri 11", "Sat 12"]);
  expect(rows[1]!.querySelector(".dicon")!.getAttribute("title")).toBe("Rain");
  expect(rows[1]!.querySelector(".drain")!.textContent).toBe("80%");
  expect(rows[1]!.querySelector(".drange")!.textContent).toBe("9° / –");
  expect(rows[2]!.querySelector(".drain")!.textContent).toBe("");
  expect(app.doc.querySelector("#msg")!.textContent).toBe("");
});

test("weather: an error tool result is shown", async () => {
  const app = await mountApp(WEATHER_URI);
  await handshake(app, "engine-examples-weather");
  app.send({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { content: [{ type: "text", text: 'No place called "Atlantis" was found.' }], isError: true } });
  await waitFor(() => app.doc.querySelector("#msg")!.getAttribute("data-kind") === "error");
  expect(app.doc.querySelector("#msg")!.textContent).toBe('No place called "Atlantis" was found.');
  expect(app.doc.querySelector("#now")!.hasAttribute("hidden")).toBe(true);
});

// Packaged app: the daemon is a `bun build --compile` binary with no source tree, so the
// catalog must start this server through the binary itself, not a .ts path.
test("engineExamplesArgs runs the file from source and the flag inside a compiled binary", () => {
  expect(engineExamplesArgs("/repo/packages/daemon/src/connectors/examples/engine-examples-server.ts")).toEqual([
    "/repo/packages/daemon/src/connectors/examples/engine-examples-server.ts",
  ]);
  expect(engineExamplesArgs("/$bunfs/root/agentic-daemon")).toEqual([ENGINE_EXAMPLES_FLAG]);
  expect(engineExamplesArgs("B:/~BUN/root/agentic-daemon.exe")).toEqual([ENGINE_EXAMPLES_FLAG]);
});
