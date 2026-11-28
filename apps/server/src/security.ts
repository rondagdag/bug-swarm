/**
 * Join tokens, presenter key checks and input validation (SPEC NET-2, NET-3, NET-8).
 * Pure functions: no Colyseus imports, unit-tested in security.test.ts.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { InputMsg } from "@bugswarm/shared";

/** Constant-time string comparison. Empty secrets never match. */
export function safeEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** HMAC of the room ID with the per-event secret, base64url, 22 chars. */
export function joinToken(roomId: string, secret: string): string {
  if (!secret) throw new Error("JOIN_SECRET is not set");
  return createHmac("sha256", secret).update(`bug-swarm:join:${roomId}`).digest("base64url").slice(0, 22);
}

export function verifyJoinToken(roomId: string, token: unknown, secret: string): boolean {
  if (!secret || typeof token !== "string") return false;
  return safeEqual(token, joinToken(roomId, secret));
}

/**
 * Validates a phone input message. Returns null if it must be rejected:
 * not an object, or dx/dz missing or not finite (NaN/Infinity would poison positions).
 * Valid values are clamped to [-1, 1] and scaled to at most unit length.
 */
export function sanitizeInput(msg: unknown): Required<InputMsg> | null {
  if (!msg || typeof msg !== "object") return null;
  const { dx, dz, dash } = msg as Record<string, unknown>;
  if (typeof dx !== "number" || typeof dz !== "number" || !Number.isFinite(dx) || !Number.isFinite(dz)) return null;
  let x = Math.max(-1, Math.min(1, dx));
  let z = Math.max(-1, Math.min(1, dz));
  const len = Math.hypot(x, z);
  if (len > 1) { x /= len; z /= len; }
  return { dx: x, dz: z, dash: dash === true };
}

/** Token bucket: `perSecond` messages per second, burst of the same size (NET-8). */
export class RateLimiter {
  private tokens: number;
  private last: number;
  constructor(private perSecond: number, now: number) {
    this.tokens = perSecond;
    this.last = now;
  }
  allow(now: number): boolean {
    this.tokens = Math.min(this.perSecond, this.tokens + ((now - this.last) / 1000) * this.perSecond);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // no I or O
export function randomRoomCode(rng: () => number = Math.random): string {
  return Array.from({ length: 4 }, () => CODE_ALPHABET[Math.floor(rng() * CODE_ALPHABET.length)]).join("");
}
