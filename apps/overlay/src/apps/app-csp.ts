import { HTTPS_ORIGIN_RE } from "@agentic/protocol";

export interface AppCspDomains {
  connect_domains: readonly string[];
  resource_domains: readonly string[];
}

export function sanitizeOrigins(origins: readonly string[]): string[] {
  const out: string[] = [];
  for (const o of origins) {
    if (typeof o === "string" && HTTPS_ORIGIN_RE.test(o) && !out.includes(o)) out.push(o);
  }
  return out;
}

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

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const LEADING_DOCTYPE = /^﻿?\s*<!doctype[^>]*>/i;

export function buildAppSrcdoc(html: string, csp: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(csp)}">`;
  const m = LEADING_DOCTYPE.exec(html);
  if (m !== null) {
    const doctype = m[0];
    return `${doctype}${meta}${html.slice(doctype.length)}`;
  }
  return `${meta}${html}`;
}
