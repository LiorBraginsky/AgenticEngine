import { defineConfig, type Plugin } from "vite";
import { basename, resolve } from "node:path";
import { pageCsp } from "./src/csp";

/** Puts each page's Content-Security-Policy first in its <head> (src/csp.ts). */
function contentSecurityPolicy(): Plugin {
  let dev = false;
  return {
    name: "engine-csp",
    configResolved(config) {
      dev = config.command === "serve";
    },
    transformIndexHtml(_html, ctx) {
      const content = pageCsp(basename(ctx.filename), dev);
      return [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content }, injectTo: "head-prepend" }];
    },
  };
}

// Port 1420 is LOAD-BEARING: a dev daemon (AGENTIC_ENV=dev) allows "http://localhost:1420"
// as the dev origin (ADR-0003 Amendment 2026-05-30). If this port drifts to the
// Vite default 5173, the WebSocket upgrade is rejected with 403.
export default defineConfig({
  plugins: [contentSecurityPolicy()],
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    // main.ts uses top-level await (read_auth_token). Vite 5's default target
    // (safari14) rejects it and `vite build` / `tauri build` fail. The overlay only
    // ever runs in macOS WKWebView (Tauri), which supports TLA from Safari 15.
    target: ["es2022", "safari15"],
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        widget: resolve(__dirname, "widget.html"),
        orb: resolve(__dirname, "orb.html"),
        memory: resolve(__dirname, "memory.html"),
        settings: resolve(__dirname, "settings.html"),
      },
    },
  },
});
