import { defineConfig, type Plugin } from "vite";
import { basename, resolve } from "node:path";
import { pageCsp } from "./src/csp";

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

export default defineConfig({
  plugins: [contentSecurityPolicy()],
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    // https://vite.dev/config/build-options.html#build-target
    target: ["es2022", "safari15"],
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        widget: resolve(__dirname, "widget.html"),
        orb: resolve(__dirname, "orb.html"),
        tasks: resolve(__dirname, "tasks.html"),
        task: resolve(__dirname, "task.html"),
        memory: resolve(__dirname, "memory.html"),
        settings: resolve(__dirname, "settings.html"),
      },
    },
  },
});
