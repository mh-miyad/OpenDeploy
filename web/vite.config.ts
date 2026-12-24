import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: "/v2/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    outDir: "dist",
    assetsDir: "assets",
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:3000",
      "/ws": { target: "http://127.0.0.1:3000", ws: true },
      "/servers": { target: "http://127.0.0.1:3000", ws: true },
      "/login": "http://127.0.0.1:3000",
      "/logout": "http://127.0.0.1:3000",
      "/organizations/switch": "http://127.0.0.1:3000",
    },
  },
});
