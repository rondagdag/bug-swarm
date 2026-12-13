/**
 * Projector sound (game feel). Everything is synthesized with WebAudio, so there are no asset files to
 * ship or license. The projector is the room's speaker; phones stay silent and buzz instead.
 * Browsers only start audio after a user gesture, so `unlock()` runs on the presenter's first key or click.
 */
export type Sfx = "pickup" | "deliver" | "zap" | "shockwave" | "firewall" | "tick" | "start" | "win" | "lose" | "rally" | "bells" | "warn";

/** Per-sound throttle (ms) and volume, so a 300-bug crowd sounds busy, not like a wall of noise. */
const GAP: Record<Sfx, number> = { pickup: 70, deliver: 90, zap: 60, shockwave: 300, firewall: 300, tick: 400, start: 1000, win: 1000, lose: 1000, rally: 250, bells: 140, warn: 1200 };
const MUTE_STORE = "bs.muted";

export interface Audio {
  unlock(): void;
  play(s: Sfx, opts?: { quiet?: boolean; delay?: number }): void;
  /** Background pulse: on while a round plays; `heat` 0..1 speeds it up (time running out, bugs near the win). */
  music(on: boolean, heat: number): void;
  toggleMute(): boolean;
  readonly muted: boolean;
}

/** `make` swaps in another context (an OfflineAudioContext renders a preview file). */
export function createAudio(make?: () => BaseAudioContext): Audio {
  let ctx: BaseAudioContext | null = null, master: GainNode | null = null, musicBus: GainNode | null = null;
  const store = { get: () => { try { return localStorage.getItem(MUTE_STORE); } catch { return null; } },
    set: (v: string) => { try { localStorage.setItem(MUTE_STORE, v); } catch { /* private mode */ } } };
  let muted = store.get() === "1";
  const last = new Map<Sfx, number>();
  let noiseBuf: AudioBuffer | null = null;

  const ensure = () => {
    if (ctx) return ctx;
    const AC = window.AudioContext ?? (window as any).webkitAudioContext;
    if (!make && !AC) return null;
    ctx = make ? make() : new AC();
    const comp = ctx.createDynamicsCompressor();
    comp.connect(ctx.destination);
    master = ctx.createGain(); master.gain.value = muted ? 0 : 0.7; master.connect(comp);
    musicBus = ctx.createGain(); musicBus.gain.value = 0; musicBus.connect(master);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return ctx;
  };

  /** One enveloped oscillator, optionally sweeping from f0 to f1. */
  const tone = (type: OscillatorType, f0: number, f1: number, at: number, dur: number, vol: number, out = master!) => {
    const c = ctx!, o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, at);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), at + dur);
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(vol, at + Math.min(0.012, dur / 4));
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g).connect(out);
    o.start(at); o.stop(at + dur + 0.02);
  };
  /** A burst of filtered noise (crackle, whoosh). */
  const noise = (at: number, dur: number, vol: number, freq: number, q = 1, type: BiquadFilterType = "bandpass") => {
    const c = ctx!, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    s.buffer = noiseBuf; f.type = type; f.frequency.value = freq; f.Q.value = q;
    g.gain.setValueAtTime(vol, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    s.connect(f).connect(g).connect(master!);
    s.start(at); s.stop(at + dur + 0.02);
  };

  const SOUNDS: Record<Sfx, (t: number, v: number) => void> = {
    // A rising "bloop": grabbed something.
    pickup: (t, v) => { tone("square", 520, 1040, t, 0.09, 0.12 * v); tone("sine", 1040, 1300, t + 0.05, 0.08, 0.1 * v); },
    // Two-note cha-ching plus a shimmer: scored.
    deliver: (t, v) => {
      tone("triangle", 988, 988, t, 0.12, 0.25 * v); tone("triangle", 1318, 1318, t + 0.08, 0.22, 0.25 * v);
      noise(t + 0.06, 0.25, 0.06 * v, 7000, 0.7, "highpass");
    },
    // A falling saw and a crackle: got zapped.
    zap: (t, v) => { tone("sawtooth", 880, 110, t, 0.16, 0.14 * v); noise(t, 0.12, 0.18 * v, 2500, 2); },
    // A deep boom and a whoosh.
    shockwave: (t) => { tone("sine", 140, 38, t, 0.6, 0.6); noise(t, 0.45, 0.25, 600, 0.6, "lowpass"); },
    // A two-tone lock buzz.
    firewall: (t) => { tone("square", 220, 220, t, 0.12, 0.12); tone("square", 165, 165, t + 0.13, 0.18, 0.12); },
    tick: (t) => tone("sine", 1500, 1500, t, 0.05, 0.12),
    // Shockwave incoming: a rising two-pulse alarm.
    warn: (t) => { tone("square", 440, 880, t, 0.18, 0.12); tone("square", 440, 880, t + 0.22, 0.18, 0.12); },
    // Sleigh bells (holiday skin): a quick shake of bright, slightly detuned pings over a hiss.
    bells: (t, v) => {
      for (let i = 0; i < 5; i++) { const f = 2400 + ((i * 337) % 900); tone("sine", f, f, t + i * 0.035, 0.18, 0.07 * v); tone("triangle", f * 1.51, f * 1.51, t + i * 0.035, 0.1, 0.03 * v); }
      noise(t, 0.2, 0.05 * v, 9000, 0.8, "highpass");
    },
    // A two-blast horn: "follow me!"
    rally: (t) => { tone("sawtooth", 392, 392, t, 0.12, 0.12); tone("sawtooth", 523, 523, t + 0.14, 0.2, 0.14); },
    start: (t) => [523, 659, 784, 1046].forEach((f, i) => tone("triangle", f, f, t + i * 0.09, 0.18, 0.2)),
    win: (t) => [523, 659, 784, 1046, 1318].forEach((f, i) => tone("triangle", f, f, t + i * 0.11, 0.3, 0.22)),
    lose: (t) => [392, 330, 262, 196].forEach((f, i) => tone("triangle", f, f * 0.97, t + i * 0.16, 0.32, 0.2)),
  };

  // Music: a simple bass pulse with a 16-step lookahead scheduler; tempo follows `heat`.
  const BASS = [55, 55, 82.4, 55, 65.4, 55, 98, 73.4];
  let musicOn = false, heat = 0, step = 0, nextAt = 0, timer = 0;
  const schedule = () => {
    if (!ctx || !musicOn) return;
    while (nextAt < ctx.currentTime + 0.12) {
      const bpm = 108 + 60 * heat, beat = 60 / bpm / 2; // eighth notes
      const f = BASS[step % BASS.length];
      tone("triangle", f, f, nextAt, beat * 0.9, 0.22, musicBus!);
      if (step % 2 === 0) tone("sine", 120, 45, nextAt, 0.12, 0.35, musicBus!); // kick
      if (heat > 0.6 && step % 2 === 1) noise(nextAt, 0.04, 0.05, 8000, 1, "highpass"); // hats when it's tense
      nextAt += beat; step++;
    }
  };

  return {
    unlock() { const c = ensure(); if (c instanceof AudioContext && c.state === "suspended") c.resume(); },
    play(s, opts) {
      if (muted || !ctx || (ctx instanceof AudioContext && ctx.state !== "running")) return;
      const now = performance.now() + (opts?.delay ?? 0) * 1000;
      if (now - (last.get(s) ?? -1e9) < GAP[s]) return;
      last.set(s, now);
      SOUNDS[s](ctx.currentTime + 0.005 + (opts?.delay ?? 0), opts?.quiet ? 0.45 : 1);
    },
    music(on, h) {
      heat = Math.max(0, Math.min(1, h));
      if (!ctx || !musicBus) return;
      if (on && !musicOn) {
        musicOn = true; nextAt = ctx.currentTime + 0.05; step = 0;
        musicBus.gain.setTargetAtTime(0.35, ctx.currentTime, 0.3);
        timer = window.setInterval(schedule, 40);
        schedule();
      } else if (!on && musicOn) {
        musicOn = false; clearInterval(timer);
        musicBus.gain.setTargetAtTime(0, ctx.currentTime, 0.2);
      }
    },
    toggleMute() {
      muted = !muted;
      store.set(muted ? "1" : "0");
      if (ctx && master) master.gain.setTargetAtTime(muted ? 0 : 0.7, ctx.currentTime, 0.05);
      return muted;
    },
    get muted() { return muted; },
  };
}
