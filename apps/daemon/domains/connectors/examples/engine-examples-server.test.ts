/**
 * Engine examples server, tool level (no child process, no network): the notes tools against a
 * NotesStore on a temp dir (CRUD, persistence across instances, corrupt file, limits, file
 * modes), and the weather tool against an injected fake fetch (success, not found, upstream
 * error, malformed JSON, timeout).
 */
import { afterEach, expect, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXAMPLE_TOOLS, ExampleState } from "./engine-examples-server.js";
import { MAX_NOTES, NotesStore, defaultNotesPath } from "./notes-store.js";
import { FORECAST_URL, GEOCODING_URL, type FetchLike } from "./weather.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempNotesPath(): string {
  const d = mkdtempSync(join(tmpdir(), "engine-examples-notes-"));
  dirs.push(d);
  return join(d, "data", "examples", "notes.json");
}

type Result = { content: Array<{ type: "text"; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };
async function call(state: ExampleState, name: string, args: unknown): Promise<Result> {
  const r = await state.callTool(name, args);
  if (!r) throw new Error(`no tool ${name}`);
  return r;
}
type NoteView = { id: string; title?: string; text: string; created_at: string };
const notesOf = (r: Result) => (r.structuredContent as { notes: NoteView[] }).notes;

// ── tool definitions ──────────────────────────────────────────────────────

test("tool definitions: read-only hints, app-only delete, and the app URIs", () => {
  const byName = new Map(EXAMPLE_TOOLS.map((t) => [t.name, t] as const));
  expect(byName.get("notes")!.annotations).toEqual({ readOnlyHint: true });
  expect(byName.get("weather")!.annotations.readOnlyHint).toBe(true);
  expect(byName.get("add_note")!.annotations.readOnlyHint).toBe(false);
  expect(byName.get("add_note")!._meta.ui).toEqual({ resourceUri: "ui://engine-examples/notes" });
  expect(byName.get("delete_note")!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  expect(byName.get("delete_note")!._meta.ui).toEqual({ resourceUri: "ui://engine-examples/notes", visibility: ["app"] });
  expect(byName.get("weather")!._meta.ui).toEqual({ resourceUri: "ui://engine-examples/weather" });
});

test("defaultNotesPath: AGENTIC_DATA_DIR when set, else ~/.agentic-engine", () => {
  expect(defaultNotesPath({ AGENTIC_DATA_DIR: "/d", HOME: "/h" })).toBe("/d/examples/notes.json");
  expect(defaultNotesPath({ HOME: "/h" })).toBe("/h/.agentic-engine/examples/notes.json");
});

// ── notes ─────────────────────────────────────────────────────────────────

test("notes: add, list (newest first), filter, delete; nothing is written until the first add", async () => {
  const path = tempNotesPath();
  const state = new ExampleState({ notesPath: path });
  expect(notesOf(await call(state, "notes", {}))).toEqual([]);
  expect(existsSync(path)).toBe(false);

  const a = await call(state, "add_note", { text: "Buy milk", title: "Shopping" });
  expect(a.isError).toBeUndefined();
  const added = notesOf(a)[0]!;
  expect(added).toMatchObject({ title: "Shopping", text: "Buy milk" });
  expect(added.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(a.structuredContent!["added_id"]).toBe(added.id);
  await call(state, "add_note", { text: "Call the dentist" });

  const all = await call(state, "notes", {});
  expect(notesOf(all).map((n) => n.text)).toEqual(["Call the dentist", "Buy milk"]);
  expect(all.content[0]!.text).toContain("2 of 2 notes");
  expect(all.content[0]!.text).toContain(`[${added.id}] Shopping: Buy milk`);

  const filtered = await call(state, "notes", { query: "SHOP" });
  expect(notesOf(filtered).map((n) => n.text)).toEqual(["Buy milk"]);
  expect(filtered.structuredContent).toMatchObject({ total: 2, query: "SHOP" });

  const del = await call(state, "delete_note", { id: added.id });
  expect(del.isError).toBeUndefined();
  expect(notesOf(del).map((n) => n.text)).toEqual(["Call the dentist"]);
  const again = await call(state, "delete_note", { id: added.id });
  expect(again.isError).toBe(true);
  expect(again.content[0]!.text).toContain("no longer exists");
});

test("notes: persist across instances, in a 0600 file inside a 0700 directory", async () => {
  const path = tempNotesPath();
  await call(new ExampleState({ notesPath: path }), "add_note", { text: "Remember me" });
  const later = new ExampleState({ notesPath: path });
  expect(notesOf(await call(later, "notes", {})).map((n) => n.text)).toEqual(["Remember me"]);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(statSync(join(path, "..")).mode & 0o777).toBe(0o700);
  // Atomic write: no temp file is left behind.
  expect(readdirSync(join(path, "..")).sort()).toEqual(["notes.json"]);
});

test("notes: saving replaces the file whole, the old copy is never written over", () => {
  const path = tempNotesPath();
  const store = new NotesStore(path);
  store.add({ text: "first" });
  const before = readFileSync(path, "utf8");
  const old = openSync(path, "r");
  try {
    store.add({ text: "second" });
    expect(readFileSync(old, "utf8")).toBe(before);
    expect(store.list().map((n) => n.text)).toEqual(["first", "second"]);
  } finally {
    closeSync(old);
  }
});

test("notes: a corrupt file is moved aside and the store starts empty", async () => {
  for (const bad of ["{not json", JSON.stringify({ version: 1, notes: [{ id: "nope", text: "x", created_at: "now" }] })]) {
    const path = tempNotesPath();
    const state = new ExampleState({ notesPath: path });
    await call(state, "add_note", { text: "first" });
    writeFileSync(path, bad);
    expect(notesOf(await call(state, "notes", {}))).toEqual([]);
    const files = readdirSync(join(path, ".."));
    expect(files.some((f) => f.startsWith("notes.json.bad-"))).toBe(true);
    expect(files).not.toContain("notes.json");
    // and it keeps working afterwards
    expect(notesOf(await call(state, "add_note", { text: "fresh" })).map((n) => n.text)).toEqual(["fresh"]);
  }
});

test("notes: an I/O error while reading throws and leaves the file where it is (only unparsable content is moved aside)", () => {
  const path = tempNotesPath();
  mkdirSync(path, { recursive: true }); // notes.json is a directory: readFileSync fails with EISDIR
  const store = new NotesStore(path);
  expect(() => store.list()).toThrow();
  expect(statSync(path).isDirectory()).toBe(true);
  expect(readdirSync(join(path, "..")).filter((f) => f.includes(".bad-"))).toEqual([]);
});

test("notes: a removed notes file reads as an empty store, not an error", () => {
  const path = tempNotesPath();
  const store = new NotesStore(path);
  store.add({ text: "x" });
  rmSync(path);
  expect(store.list()).toEqual([]);
});

test("notes: argument limits and the note cap are clear error results", async () => {
  const path = tempNotesPath();
  const state = new ExampleState({ notesPath: path });
  const long = await call(state, "add_note", { text: "x".repeat(2001) });
  expect(long.isError).toBe(true);
  expect(long.content[0]!.text).toContain("at most 2000 characters");
  expect((await call(state, "add_note", { text: "ok", title: "t".repeat(121) })).isError).toBe(true);
  expect((await call(state, "add_note", { text: "   " })).isError).toBe(true);
  expect((await call(state, "add_note", {})).isError).toBe(true);
  expect((await call(state, "delete_note", { id: "../etc" })).isError).toBe(true);
  expect(await call(state, "add_note", { text: "x".repeat(2000) })).not.toHaveProperty("isError");

  // Fill to the cap directly (fast), then the tool refuses one more.
  const store = new NotesStore(path);
  while (store.list().length < MAX_NOTES) store.add({ text: "filler" });
  const full = await call(state, "add_note", { text: "one too many" });
  expect(full.isError).toBe(true);
  expect(full.content[0]!.text).toContain(`${MAX_NOTES} notes`);
  expect(store.list()).toHaveLength(MAX_NOTES);
  const listed = await call(state, "notes", {});
  expect(notesOf(listed)).toHaveLength(MAX_NOTES);
  expect(listed.content[0]!.text).toContain("older notes not listed");
  expect(JSON.parse(readFileSync(path, "utf8")).notes).toHaveLength(MAX_NOTES);
});

// ── weather ───────────────────────────────────────────────────────────────

const GEO_OK = { results: [{ name: "Paris", latitude: 48.85, longitude: 2.35, country: "France", admin1: "Île-de-France" }] };
const FORECAST_OK = {
  timezone: "Europe/Paris",
  current_units: { temperature_2m: "°C", wind_speed_10m: "km/h" },
  current: { time: "2026-12-10T10:00", temperature_2m: 6.2, apparent_temperature: 3.1, weather_code: 3, wind_speed_10m: 14.5, relative_humidity_2m: 81 },
  daily: {
    time: ["2026-12-10", "2026-12-11"],
    weather_code: [3, 61],
    temperature_2m_max: [8.1, 9],
    temperature_2m_min: [2.4, null],
    precipitation_probability_max: [10, 80],
  },
};

/** A fake fetch that answers by URL prefix and records every URL it was asked for. */
function fakeFetch(answer: (url: URL) => Response | Promise<Response>) {
  const urls: URL[] = [];
  const fn: FetchLike = async (input) => {
    const url = new URL(input);
    urls.push(url);
    return answer(url);
  };
  return { fn, urls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const isGeo = (u: URL) => u.toString().startsWith(GEOCODING_URL);
const isForecast = (u: URL) => u.toString().startsWith(FORECAST_URL);

test("weather: geocodes the place, fetches the forecast, returns the card data", async () => {
  const f = fakeFetch((u) => (isGeo(u) ? json(GEO_OK) : json(FORECAST_OK)));
  const r = await call(new ExampleState({ fetch: f.fn, notesPath: tempNotesPath() }), "weather", { place: "Paris & co", days: 2 });
  expect(r.isError).toBeUndefined();
  expect(f.urls).toHaveLength(2);
  expect(isGeo(f.urls[0]!)).toBe(true);
  expect(Object.fromEntries(f.urls[0]!.searchParams)).toEqual({ name: "Paris & co", count: "1", language: "en", format: "json" });
  expect(isForecast(f.urls[1]!)).toBe(true);
  expect(Object.fromEntries(f.urls[1]!.searchParams)).toEqual({
    latitude: "48.85",
    longitude: "2.35",
    current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    timezone: "auto",
    forecast_days: "2",
  });
  expect(r.structuredContent).toEqual({
    place: "Paris, Île-de-France, France",
    latitude: 48.85,
    longitude: 2.35,
    timezone: "Europe/Paris",
    units: { temperature: "°C", wind: "km/h" },
    current: { time: "2026-12-10T10:00", temperature: 6.2, apparent_temperature: 3.1, weather_code: 3, wind_speed: 14.5, humidity: 81 },
    daily: [
      { date: "2026-12-10", weather_code: 3, max: 8.1, min: 2.4, precipitation_probability: 10 },
      { date: "2026-12-11", weather_code: 61, max: 9, min: null, precipitation_probability: 80 },
    ],
  });
  expect(r.content[0]!.text).toContain("Overcast, 6.2°C");
  expect(r.content[0]!.text).toContain("Open-Meteo");
});

test("weather: coordinates skip geocoding; days defaults to 3", async () => {
  const f = fakeFetch(() => json(FORECAST_OK));
  const r = await call(new ExampleState({ fetch: f.fn, notesPath: tempNotesPath() }), "weather", { latitude: 1.5, longitude: -2.25 });
  expect(r.isError).toBeUndefined();
  expect(f.urls).toHaveLength(1);
  expect(f.urls[0]!.searchParams.get("forecast_days")).toBe("3");
  expect(r.structuredContent!["place"]).toBe("1.50, -2.25");
});

test("weather: bad arguments never reach the network", async () => {
  const f = fakeFetch(() => json(FORECAST_OK));
  const state = new ExampleState({ fetch: f.fn, notesPath: tempNotesPath() });
  for (const args of [{}, { latitude: 1 }, { place: "x".repeat(101) }, { place: "Paris", days: 8 }, { latitude: 91, longitude: 0 }]) {
    expect((await call(state, "weather", args)).isError).toBe(true);
  }
  expect(f.urls).toHaveLength(0);
});

test("weather: place not found, upstream 500, malformed JSON, unexpected shape, network error", async () => {
  const cases: Array<[string, (u: URL) => Response | Promise<Response>, string]> = [
    ["not found", () => json({ generationtime_ms: 0.1 }), 'No place called "Atlantis"'],
    ["500", () => new Response("oops", { status: 500 }), "HTTP 500"],
    ["malformed", (u) => (isGeo(u) ? json(GEO_OK) : new Response("{nope", { status: 200 })), "unreadable reply"],
    ["shape", (u) => (isGeo(u) ? json(GEO_OK) : json({ current: { temperature_2m: "hot" } })), "unexpected reply"],
    ["network", () => Promise.reject(new TypeError("fetch failed")), "Could not reach the weather service"],
  ];
  for (const [label, answer, message] of cases) {
    const r = await call(new ExampleState({ fetch: fakeFetch(answer).fn, notesPath: tempNotesPath() }), "weather", { place: "Atlantis" });
    expect([label, r.isError]).toEqual([label, true]);
    expect([label, r.content[0]!.text]).toEqual([label, expect.stringContaining(message)]);
  }
});

test("weather: a reply over the size cap is refused even when it is valid", async () => {
  const padded = JSON.stringify(FORECAST_OK) + " ".repeat(512 * 1024);
  const f = fakeFetch(() => new Response(padded));
  const r = await call(new ExampleState({ fetch: f.fn, notesPath: tempNotesPath() }), "weather", { latitude: 1, longitude: 2 });
  expect(r.isError).toBe(true);
  expect(r.content[0]!.text).toContain("unexpected reply");
});

test("weather: a request that hangs is aborted by the timeout", async () => {
  let aborted = false;
  const hang: FetchLike = (_input, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        aborted = true;
        reject(init.signal.reason as Error);
      });
    });
  const r = await call(new ExampleState({ fetch: hang, weatherTimeoutMs: 20, notesPath: tempNotesPath() }), "weather", { place: "Paris" });
  expect(aborted).toBe(true);
  expect(r.isError).toBe(true);
  expect(r.content[0]!.text).toContain("did not answer in time");
});
