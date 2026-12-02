import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

import { STATIC_HEADERS } from "./server/static-headers.ts";

const apiProxy = { "/api": { target: "http://127.0.0.1:4174", changeOrigin: false } };

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    proxy: apiProxy,
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
    headers: STATIC_HEADERS,
    proxy: apiProxy,
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    emptyOutDir: true,
    cssCodeSplit: true,
    reportCompressedSize: false,
  },
  test: {
    include: ["tests/**/*.{test,spec}.{ts,tsx}"],
    environment: "node",
    clearMocks: true,
    restoreMocks: true,
  },
});
