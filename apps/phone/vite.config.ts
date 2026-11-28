import { defineConfig } from "vite";
// Served by the game server at / in production; Vite dev server on :5174 in development.
export default defineConfig({ server: { port: 5174 }, build: { target: "es2020" } });
