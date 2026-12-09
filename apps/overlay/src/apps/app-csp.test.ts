/**
 * app-csp — the CSP builder and srcdoc assembly (spec D4).
 */
import { test, expect } from "bun:test";
import { buildAppCsp, buildAppSrcdoc, sanitizeOrigins } from "./app-csp.js";

test("buildAppCsp: empty domains -> locked-down policy with connect-src 'none'", () => {
  expect(buildAppCsp({ connect_domains: [], resource_domains: [] })).toBe(
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; " +
    "font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'",
  );
});

test("buildAppCsp: resource and connect origins land in their directives", () => {
  const csp = buildAppCsp({ connect_domains: ["https://api.example.com"], resource_domains: ["https://cdn.example.com:8443"] });
  expect(csp).toContain("script-src 'unsafe-inline' https://cdn.example.com:8443;");
  expect(csp).toContain("style-src 'unsafe-inline' https://cdn.example.com:8443;");
  expect(csp).toContain("img-src data: blob: https://cdn.example.com:8443;");
  expect(csp).toContain("font-src data: https://cdn.example.com:8443;");
  expect(csp).toContain("connect-src https://api.example.com;");
  expect(csp.startsWith("default-src 'none';")).toBe(true);
});

test("sanitizeOrigins: drops non-https, wildcards, paths, injected directives and quotes", () => {
  expect(sanitizeOrigins([
    "https://ok.example.com",
    "http://plain.example.com",
    "https://*.example.com",
    "https://x.com/path",
    "https://x.com; script-src *",
    "https://x.com\" onload=\"alert(1)",
    "'unsafe-eval'",
    "*",
    "data:",
    "https://ok.example.com",
  ])).toEqual(["https://ok.example.com"]);
});

test("buildAppCsp: a malicious origin cannot add a directive", () => {
  const csp = buildAppCsp({ connect_domains: ["https://a.com; script-src * 'unsafe-eval'"], resource_domains: ["*"] });
  expect(csp).not.toContain("unsafe-eval");
  expect(csp).not.toContain("*");
  expect(csp).toContain("connect-src 'none'");
});

test("buildAppSrcdoc: meta is placed after a leading doctype and before everything else", () => {
  const out = buildAppSrcdoc("<!DOCTYPE html><html><head><title>t</title></head><body>x</body></html>", "default-src 'none'");
  expect(out.startsWith("<!DOCTYPE html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src &#39;none&#39;\">")).toBe(true);
  expect(out.endsWith("<html><head><title>t</title></head><body>x</body></html>")).toBe(true);
});

test("buildAppSrcdoc: no doctype -> meta is prepended", () => {
  expect(buildAppSrcdoc("<p>hi</p>", "a")).toBe('<meta http-equiv="Content-Security-Policy" content="a"><p>hi</p>');
});

test("buildAppSrcdoc: a csp string with quotes/brackets cannot break out of the content attribute", () => {
  const out = buildAppSrcdoc("<p>x</p>", `x"><script>alert(1)</script><meta x="`);
  expect(out).toBe('<meta http-equiv="Content-Security-Policy" content="x&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;meta x=&quot;"><p>x</p>');
  const doc = new window.DOMParser().parseFromString(out, "text/html");
  expect(doc.querySelectorAll("script")).toHaveLength(0);
  const metas = doc.querySelectorAll("meta");
  expect(metas).toHaveLength(1);
  expect(metas[0]!.getAttribute("content")).toBe(`x"><script>alert(1)</script><meta x="`);
});

// happy-dom's parser is not spec-compliant about implicit <head> creation, so placement is
// asserted on the string: per the HTML parsing algorithm a leading <meta> opens the implicit
// <head> and lands as its first child, ahead of anything the app's markup contains.
test("buildAppSrcdoc: the CSP meta precedes the app's first script even when a fake <head> hides in a comment", () => {
  const html = "<!-- <head> --><script>window.early = 1</script><html><head><script>1</script></head><body></body></html>";
  const out = buildAppSrcdoc(html, buildAppCsp({ connect_domains: [], resource_domains: [] }));
  expect(out.indexOf("<meta http-equiv=\"Content-Security-Policy\"")).toBe(0);
  expect(out.indexOf("<meta")).toBeLessThan(out.indexOf("<script"));
  expect(out.slice(out.indexOf(">") + 1)).toBe(html);
});

test("buildAppSrcdoc: leading BOM/whitespace before the doctype is kept ahead of the meta", () => {
  const out = buildAppSrcdoc("\n  <!doctype html><p>x</p>", "a");
  expect(out).toBe('\n  <!doctype html><meta http-equiv="Content-Security-Policy" content="a"><p>x</p>');
});
