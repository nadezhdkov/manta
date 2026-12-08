import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

/** `make web-dev` proxies the Core API to a running mantad (the token is sent by the app, as in production). */
const daemon = process.env.MANTA_URL ?? "http://127.0.0.1:7777";

export default defineConfig({
  plugins: [vue()],
  server: { host: "127.0.0.1", proxy: { "/api": { target: daemon } } },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
});
