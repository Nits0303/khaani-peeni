import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import autoprefixer from "autoprefixer";
import tailwindcss from "tailwindcss";
import { waitForEmbeddedApiPlugin } from "./vite-plugin-wait-embedded-api";

export default defineConfig({
  root: path.resolve(__dirname, "renderer"),
  server: {
    proxy: {
      // Long bcrypt + SQLite work must not hit the default proxy timeout (often ~60s → 408).
      "/api": {
        target: "http://127.0.0.1:3000",
        changeOrigin: true,
        timeout: 180_000,
        proxyTimeout: 180_000,
      },
    },
  },
  plugins: [waitForEmbeddedApiPlugin(), react()],
  resolve: {
    alias: {
      "@renderer": path.resolve(__dirname, "renderer/src"),
      "@server": path.resolve(__dirname, "server/src"),
      "@shared": path.resolve(__dirname, "shared/src"),
    },
  },
  build: {
    outDir: path.resolve(__dirname, "dist"),
    emptyOutDir: true,
  },
  css: {
    postcss: {
      plugins: [tailwindcss({ config: "./tailwind.config.cts" }), autoprefixer()],
    },
  },
});
