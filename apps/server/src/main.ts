/**
 * Game server entry point.
 * Dev: `npm run dev:server` (port 2567). The projector and phone run on Vite dev servers.
 * Prod: the same process also serves the built projector (/screen/) and phone (/) apps.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import express from "express";
import { defineServer, defineRoom } from "colyseus";
import { ArenaRoom, roomCodes } from "./rooms/ArenaRoom.ts";
import { config, checkConfig } from "./config.ts";
import { TUNING } from "@bugswarm/shared";
import { FailureLimiter, ipKey, safeEqual } from "./security.ts";
import { dailyBudget, decisionConfigured } from "./brains/decision/runtime.ts";

checkConfig();
Object.freeze(TUNING); // only the offline sweep may change balance knobs, never a running server
const here = dirname(fileURLToPath(import.meta.url));
const projectorDist = resolve(here, "../../projector/dist");
const phoneDist = resolve(here, "../../phone/dist");
// Failed code guesses per IP. Only failures count, so a venue sharing one NAT address isn't blocked by successful joins.
const codeGuesses = new FailureLimiter(20, 10 * 60_000);
// Backstop for attackers spread over many addresses: code join pauses for everyone (QR links still work).
const allGuesses = new FailureLimiter(500, 10 * 60_000);
// Failed /metrics keys per IP, so the endpoint isn't a fast presenter-key guessing oracle (NFR-2).
const metricsGuesses = new FailureLimiter(20, 10 * 60_000);

const server = defineServer({
  rooms: { arena: defineRoom(ArenaRoom) },
  express: (app) => {
    app.disable("x-powered-by");
    app.set("trust proxy", config.trustProxy);
    app.get("/health", (_req, res) => { res.json({ ok: true }); });

    // NFR-2: operator numbers, behind the presenter key (Authorization: Bearer <ADMIN_KEY>).
    app.get("/metrics", (req, res) => {
      const auth = String(req.headers.authorization ?? ""), ip = ipKey(req.ip ?? "?"), now = Date.now();
      if (metricsGuesses.blocked(ip, now)) { res.status(429).json({ error: "Too many tries. Wait a few minutes." }); return; }
      if (!config.presenterKey || !safeEqual(auth, `Bearer ${config.presenterKey}`)) { metricsGuesses.fail(ip, now); res.status(401).json({ error: "presenter key required" }); return; }
      dailyBudget.roll();
      const rooms = [...roomCodes.values()].map((e) => e.room.metrics());
      res.json({
        at: new Date().toISOString(), uptimeS: Math.round(process.uptime()),
        clients: rooms.reduce((a, r) => a + r.clients, 0),
        decision: { configured: decisionConfigured(), dailyUsed: dailyBudget.used, dailyCap: dailyBudget.cap },
        // Encode time and egress need instrumenting Colyseus' patch loop; measured in the Phase 5 load test.
        encodeMs: null, egressBytesPerS: null,
        rooms,
      });
    });

    // Open join by typed room code (NET-2): only works while the presenter allows it.
    app.get("/api/join", (req, res) => {
      const ip = ipKey(req.ip ?? "?"), now = Date.now();
      if (codeGuesses.blocked(ip, now) || allGuesses.blocked("*", now)) { res.status(429).json({ error: "Too many tries. Wait a few minutes." }); return; }
      const code = String(req.query.code ?? "").toUpperCase().slice(0, 4);
      const entry = roomCodes.get(code);
      const token = entry?.room.tokenForOpenJoin();
      if (!entry || !token) { codeGuesses.fail(ip, now); allGuesses.fail("*", now); res.status(404).json({ error: "No open room with that code." }); return; }
      res.json({ roomId: entry.roomId, token });
    });

    if (existsSync(projectorDist)) app.use("/screen", express.static(projectorDist));
    if (existsSync(phoneDist)) app.use("/", express.static(phoneDist));
  },
});

server.listen(config.port);
console.log(`bug-swarm server listening on :${config.port}`);
