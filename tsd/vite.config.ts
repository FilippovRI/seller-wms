import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const base = (((process.env.BASE_PATH ?? "").trim() || "/").replace(/^\/?/, "/").replace(/\/?$/, "/"));
const root = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root,
  base: base + "tsd/",
  plugins: [react()],
  cacheDir: resolve(root, "../node_modules/.vite-tsd"),
  server: { host: "127.0.0.1", port: 5174, proxy: { [base + "api"]: "http://127.0.0.1:3000" } },
  build: { outDir: resolve(root, "../dist/tsd"), emptyOutDir: true },
});
