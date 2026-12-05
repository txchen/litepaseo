import { defineConfig } from "vite-plus";
import vue from "@vitejs/plugin-vue";
export default defineConfig({
  plugins: [vue()],
  server: {
    proxy: {
      "/api": { target: "http://127.0.0.1:8787", ws: true },
      "/__genui-sandbox": { target: "http://127.0.0.1:8787" },
    },
  },
  build: { outDir: "dist/web" },
  pack: {
    entry: ["src/server/cli.ts"],
    outDir: "dist/server",
    format: "esm",
    platform: "node",
    dts: false,
    // Reuse the entity table already in the lockfile; the CLI needs no additional runtime dependency.
    deps: { onlyBundle: ["entities"] },
    outExtensions: () => ({ js: ".mjs" }),
  },
});
