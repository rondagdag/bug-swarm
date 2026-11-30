/**
 * Tick log (TEL-1..TEL-3): one JSONL file per round, one line per brain tick plus start and end lines.
 * Holds the GuardianView, generated names and session-free numbers only: no IPs, user agents or device data.
 * Logging must never break a round, so write errors are reported once and then ignored.
 */
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { join } from "node:path";

export class TickLog {
  private out: WriteStream | null = null;
  private warned = false;
  file = "";

  constructor(private dir: string, private roomId: string) {}

  start(round: number, meta: Record<string, unknown>) {
    this.close();
    if (!this.dir) return;
    try {
      const day = new Date().toISOString().slice(0, 10);
      const folder = join(this.dir, day);
      mkdirSync(folder, { recursive: true });
      const safeRoom = this.roomId.replace(/[^A-Za-z0-9_-]/g, "");
      this.file = join(folder, `${safeRoom}-r${round}-${Date.now()}.jsonl`);
      this.out = createWriteStream(this.file, { flags: "a" });
      this.out.on("error", (e) => this.warn(e));
      this.write({ type: "start", round, at: new Date().toISOString(), ...meta });
    } catch (e) {
      this.warn(e as Error);
    }
  }

  tick(entry: Record<string, unknown>) { this.write({ type: "tick", ...entry }); }

  end(result: Record<string, unknown>) {
    this.write({ type: "end", ...result });
    this.close();
  }

  close() {
    this.out?.end();
    this.out = null;
  }

  private write(o: Record<string, unknown>) {
    if (!this.out) return;
    try { this.out.write(JSON.stringify(o) + "\n"); } catch (e) { this.warn(e as Error); }
  }

  private warn(e: Error) {
    if (this.warned) return;
    this.warned = true;
    console.warn(`tick log disabled for this round: ${e.message}`);
    this.out = null;
  }
}

/** Rolling window for p50/p95 (NFR-2). */
export class Window {
  private xs: number[] = [];
  constructor(private size = 1200) {}
  push(x: number) { this.xs.push(x); if (this.xs.length > this.size) this.xs.shift(); }
  pct(p: number): number | null {
    if (!this.xs.length) return null;
    const s = [...this.xs].sort((a, b) => a - b);
    return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] * 100) / 100;
  }
}
