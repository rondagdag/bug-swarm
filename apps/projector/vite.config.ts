import { defineConfig } from "vite";
// Served by the game server at /screen/ in production; Vite dev server on :5173 in development.
export default defineConfig(({ command }) => ({
  base: command === "build" ? "/screen/" : "/",
  server: { port: 5173 },
  build: { target: "es2022", chunkSizeWarningLimit: 3000 },
}));
