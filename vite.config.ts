import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";

// Builds the dashboard SPA. The Fastify server serves ../dist/dashboard statically.
export default defineConfig({
  root: path.resolve(__dirname, "dashboard"),
  plugins: [react()],
  build: {
    outDir: path.resolve(__dirname, "dist/dashboard"),
    emptyOutDir: true,
    sourcemap: false
  },
  server: {
    port: 5173,
    proxy: {
      "/v1": "http://localhost:8080",
      "/admin": "http://localhost:8080"
    }
  }
});
