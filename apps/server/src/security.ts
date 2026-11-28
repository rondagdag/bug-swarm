/**
 * Join tokens, presenter key checks and input validation (SPEC NET-2, NET-3, NET-8).
 * Pure functions: no Colyseus imports, unit-tested in security.test.ts.
 */
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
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
/** Room codes guard open join, so they come from the CSPRNG unless a test passes an rng. */
export function randomRoomCode(rng?: () => number): string {
  const n = CODE_ALPHABET.length;
  return Array.from({ length: 4 }, () => CODE_ALPHABET[rng ? Math.floor(rng() * n) : randomInt(n)]).join("");
}

/** Throttle key for an IP: IPv4 as is, IPv6 by its /64 (one home connection owns a whole /64). */
export function ipKey(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip; // IPv4, or IPv4-mapped IPv6
  const [head, tail] = ip.split("::");
  const h = head ? head.split(":") : [], t = tail ? tail.split(":") : [];
  const groups = [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t];
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":") + "::/64";
}

/**
 * Fixed-window counter per key (e.g. failed room-code guesses per IP). Memory is bounded:
 * the map is cleared when it grows past `maxKeys`, which only resets everyone's window early.
 */
export class FailureLimiter {
  private hits = new Map<string, { n: number; resetAt: number }>();
  constructor(private max: number, private windowMs: number, private maxKeys = 10_000) {}
  blocked(key: string, now: number): boolean {
    const h = this.hits.get(key);
    return !!h && now < h.resetAt && h.n >= this.max;
  }
  fail(key: string, now: number) {
    let h = this.hits.get(key);
    if (!h || now >= h.resetAt) {
      if (this.hits.size >= this.maxKeys) this.hits.clear();
      h = { n: 0, resetAt: now + this.windowMs };
      this.hits.set(key, h);
    }
    h.n++;
  }
}
