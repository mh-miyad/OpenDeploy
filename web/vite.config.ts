import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// These prefixes are both SPA page routes and legacy form endpoints. Only
// non-GET requests go to Axum; GETs keep loading the Vite SPA.
const formProxy = {
  target: "http://127.0.0.1:3000",
  bypass: (req: { method?: string }) => (req.method === "GET" ? "/index.html" : undefined),
};

export default defineConfig({
  base: "/",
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
      "/opendeploy.svg": "http://127.0.0.1:3000",
      "/login": "http://127.0.0.1:3000",
      "/logout": "http://127.0.0.1:3000",
      "/organizations/switch": "http://127.0.0.1:3000",
      "/projects": formProxy,
      "/templates": formProxy,
      "/jobs": formProxy,
      "/members": formProxy,
      "/account": formProxy,
      "/dns": formProxy,
      "/backups": formProxy,
      "/setup": formProxy,
      "/invitation": formProxy,
      "/services": formProxy,
    },
  },
});
