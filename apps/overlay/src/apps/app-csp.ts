/**
 * MCP App document builder (Phase 3a spec D4). Pure, DOM-free.
 *
 * The app's HTML is UNTRUSTED (it comes from an MCP server). It is rendered in an
 * `<iframe sandbox="allow-scripts">` (opaque origin) with `srcdoc` = a CSP `<meta>` + the HTML.
 * The CSP is built only from https origins that pass a strict re-validation; anything else is
 * dropped, so a hostile "origin" can never inject a directive or break out of the attribute.
 */

/** Same shape the wire schema enforces (packages/protocol tools.ts HttpsOrigin), re-checked here. */
const HTTPS_ORIGIN = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?$/;

export interface AppCspDomains {
  connect_domains: readonly string[];
  resource_domains: readonly string[];
}

/** Keep only well-formed https origins (deduplicated, order kept). */
export function sanitizeOrigins(origins: readonly string[]): string[] {
  const out: string[] = [];
  for (const o of origins) {
    if (typeof o === "string" && HTTPS_ORIGIN.test(o) && !out.includes(o)) out.push(o);
  }
  return out;
}

/**
 * The spec D4 policy:
 *   default-src 'none'; script-src 'unsafe-inline' <resource>; style-src 'unsafe-inline' <resource>;
 *   img-src data: blob: <resource>; font-src data: <resource>; connect-src <connect>
 * plus `base-uri 'none'; form-action 'none'` (stricter: default-src does not cover them).
 * An empty connect list becomes `connect-src 'none'`.
 */
export function buildAppCsp(domains: AppCspDomains): string {
  const res = sanitizeOrigins(domains.resource_domains);
  const con = sanitizeOrigins(domains.connect_domains);
  const join = (...parts: string[]) => parts.filter((p) => p.length > 0).join(" ");
  const r = res.join(" ");
  return [
    "default-src 'none'",
    join("script-src 'unsafe-inline'", r),
    join("style-src 'unsafe-inline'", r),
    join("img-src data: blob:", r),
    join("font-src data:", r),
    con.length > 0 ? `connect-src ${con.join(" ")}` : "connect-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/** Escape a string for a double-quoted HTML attribute value. */
function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const LEADING_DOCTYPE = /^﻿?\s*<!doctype[^>]*>/i;

/**
 * Prepend the CSP `<meta>` to the app HTML.
 *
 * The meta goes FIRST in the document (after a leading `<!doctype>` only), not after the first
 * literal "<head>": the HTML parser then opens an implicit <head> for it, so the policy is in
 * force before ANY of the app's markup is parsed. Searching for "<head>" would be bypassable
 * (a "<head>" inside an early comment or script, or a script placed before <head>). The app's own
 * later <html>/<head> tags are merged/ignored by the parser, which is standard and harmless.
 */
export function buildAppSrcdoc(html: string, csp: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(csp)}">`;
  const m = LEADING_DOCTYPE.exec(html);
  if (m !== null) {
    const doctype = m[0];
    return `${doctype}${meta}${html.slice(doctype.length)}`;
  }
  return `${meta}${html}`;
}
