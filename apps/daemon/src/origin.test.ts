import { afterEach, test, expect } from "bun:test";
import { isOriginAllowed } from "./origin.js";

test("ALLOW: Tauri prod origin (macOS/Linux)", () => {
  expect(isOriginAllowed("tauri://localhost")).toBe(true);
});
test("ALLOW: Tauri prod origin (Windows/Android)", () => {
  expect(isOriginAllowed("http://tauri.localhost")).toBe(true);
});
const envBefore = process.env.AGENTIC_ENV;
afterEach(() => {
  if (envBefore === undefined) delete process.env.AGENTIC_ENV;
  else process.env.AGENTIC_ENV = envBefore;
});

test("REJECT: the tauri dev origin outside a dev daemon (the packaged app)", () => {
  delete process.env.AGENTIC_ENV;
  expect(isOriginAllowed("http://localhost:1420")).toBe(false);
  process.env.AGENTIC_ENV = "production";
  expect(isOriginAllowed("http://localhost:1420")).toBe(false);
});
test("ALLOW: the tauri dev origin in a dev daemon (AGENTIC_ENV=dev), read on every check", () => {
  process.env.AGENTIC_ENV = "dev";
  expect(isOriginAllowed("http://localhost:1420")).toBe(true);
  expect(isOriginAllowed("http://localhost:14200")).toBe(false);
  delete process.env.AGENTIC_ENV;
  expect(isOriginAllowed("http://localhost:1420")).toBe(false);
});
test("REJECT: arbitrary cross-site origin", () => {
  expect(isOriginAllowed("https://evil.example.com")).toBe(false);
});
test("REJECT: wrong localhost port", () => {
  expect(isOriginAllowed("http://localhost:3000")).toBe(false);
});
test("REJECT: missing origin", () => {
  expect(isOriginAllowed(null)).toBe(false);
});
