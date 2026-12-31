import { describe, expect, test } from "bun:test";
import { pageCsp } from "./csp.js";

const directives = (csp: string): Record<string, string[]> =>
  Object.fromEntries(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name!, values]));

describe("each overlay page's Content-Security-Policy", () => {
  for (const page of ["index.html", "settings.html", "memory.html"]) {
    test(`${page}: only its own scripts, only the daemon and the shell to talk to, no frames`, () => {
      const d = directives(pageCsp(page, false));
      expect(d["default-src"]).toEqual(["'self'"]);
      expect(d["script-src"]).toEqual(["'self'", "blob:"]);
      expect(d["connect-src"]).toEqual(["'self'", "ipc:", "http://ipc.localhost", "http://127.0.0.1:*", "ws://127.0.0.1:*"]);
      expect(d["frame-src"]).toEqual(["'none'"]);
      expect(d["object-src"]).toEqual(["'none'"]);
      expect(d["form-action"]).toEqual(["'none'"]);
    });
  }

  test("the widget page hosts MCP Apps: inline and https scripts (its apps inherit this), still no plugins or forms", () => {
    const d = directives(pageCsp("widget.html", false));
    expect(d["script-src"]).toEqual(["'self'", "'unsafe-inline'", "blob:", "https:"]);
    expect(d["connect-src"]).toEqual(["'self'", "ipc:", "http://ipc.localhost", "http://127.0.0.1:*", "ws://127.0.0.1:*", "https:"]);
    expect(d["default-src"]).toBeUndefined();
    expect(d["frame-src"]).toEqual(["'none'"]);
    expect(d["object-src"]).toEqual(["'none'"]);
    expect(d["form-action"]).toEqual(["'none'"]);
  });

  test("strict pages load styles, images, fonts and media only from themselves or inline data", () => {
    for (const page of ["index.html", "settings.html", "memory.html"]) {
      const d = directives(pageCsp(page, false));
      expect(d["style-src"]).toEqual(["'self'", "'unsafe-inline'"]);
      expect(d["img-src"]).toEqual(["'self'", "data:", "blob:"]);
      expect(d["font-src"]).toEqual(["'self'", "data:"]);
      expect(d["media-src"]).toEqual(["'self'", "data:", "blob:"]);
    }
  });

  test("no page lets a <base> point its links elsewhere", () => {
    for (const page of ["index.html", "settings.html", "memory.html", "widget.html", "ui-gallery.html"]) {
      expect(directives(pageCsp(page, false))["base-uri"]).toEqual(["'self'"]);
    }
  });

  test("the dev server's hot reload socket is allowed in dev only", () => {
    for (const page of ["index.html", "widget.html"]) {
      expect(pageCsp(page, true)).toContain("ws://localhost:1420");
      expect(pageCsp(page, false)).not.toContain("localhost:1420");
    }
  });

  test("an unknown page gets the strict policy", () => {
    expect(pageCsp("new-page.html", false)).toBe(pageCsp("index.html", false));
  });
});
