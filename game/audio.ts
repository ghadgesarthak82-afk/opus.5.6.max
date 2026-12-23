import { TAU, clamp, rng } from './util';

/**
 * All sound is synthesised, so nothing has to be downloaded. The engine is built from
 * individual combustion pulses that run through a resonating exhaust model.
 */
export class GameAudio {
  muted = false;
  private ctx: AudioContext | null = null;
  private out!: GainNode;
  private noise!: AudioBuffer;
  private eng: { on: AudioBufferSourceNode; off: AudioBufferSourceNode; gOn: GainNode; gOff: GainNode; lp: BiquadFilterNode } | null = null;
  private wind!: { g: GainNode; f: BiquadFilterNode };
  private road!: { g: GainNode; f: BiquadFilterNode };
  private skid!: GainNode;
  private rainG!: GainNode;
  private city!: GainNode;
  private boost!: { g: GainNode; f: BiquadFilterNode };
  private horns: { stop: () => void } | null = null;
  private lastScrape = 0;

  start() {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 5;
    this.out = ctx.createGain();
    this.out.gain.value = this.muted ? 0 : 0.8;
    this.out.connect(comp).connect(ctx.destination);
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const bed = (type: BiquadFilterType, freq: number, q: number) => {
      const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
      s.buffer = this.noise;
      s.loop = true;
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      g.gain.value = 0;
      s.connect(f).connect(g).connect(this.out);
      s.start(0, Math.random());
      return { g, f };
    };
    this.wind = bed('bandpass', 600, 0.5);
    this.road = bed('lowpass', 220, 0.4);
    this.rainG = bed('highpass', 2600, 0.2).g;
    this.city = bed('lowpass', 160, 0.3).g;
    this.boost = bed('bandpass', 1500, 1.4);
    const sk = bed('bandpass', 980, 7);
    const sk2 = ctx.createBiquadFilter();
    sk2.type = 'peaking';
    sk2.frequency.value = 1450;
    sk2.gain.value = 14;
    sk.g.disconnect();
    sk.g.connect(sk2).connect(this.out);
    this.skid = sk.g;
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.ctx) this.out.gain.setTargetAtTime(m ? 0 : 0.8, this.ctx.currentTime, 0.05);
  }
  suspend() {
    void this.ctx?.suspend();
  }
  resume() {
    void this.ctx?.resume();
  }

  /** Renders a seamless loop at 3000 rpm for the given cylinder count. */
  private loop(cyl: number, load: number, tone: number) {
    const ctx = this.ctx!, sr = ctx.sampleRate, cycles = 24, n = Math.round((sr * cycles) / 25), per = n / cycles;
    const x = new Float32Array(n), r = rng(cyl * 97 + load * 13 + 5);
    const gains = Array.from({ length: cyl }, () => 0.72 + r() * 0.56);
    for (let c = 0; c < cycles; c++)
      for (let k = 0; k < cyl; k++) {
        const t0 = Math.floor((c + (k + (r() - 0.5) * 0.06) / cyl) * per + n) % n, amp = gains[k] * (0.88 + r() * 0.24), len = Math.floor(sr * 0.026);
        for (let i = 0; i < len; i++) {
          const t = i / sr;
          x[(t0 + i) % n] += amp * (1.25 * Math.exp(-t * 190) * Math.sin(TAU * 92 * tone * t) + 0.45 * Math.exp(-t * 520) * Math.sin(TAU * 410 * tone * t) + (load ? 0.62 : 0.2) * Math.exp(-t * 380) * (r() * 2 - 1));
        }
      }
    for (const [ms, fb] of [[1.9, 0.42], [3.3, 0.36], [5.7, 0.28], [9.1, 0.2]]) {
      const D = Math.round((sr * ms) / 1000 / tone);
      for (let pass = 0; pass < 2; pass++) for (let i = 0; i < n; i++) x[i] = x[i] * (pass ? 1 : 0.92) + fb * 0.5 * x[(i - D + n) % n];
    }
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(x[i]));
    const buf = ctx.createBuffer(1, n, sr), o = buf.getChannelData(0);
    for (let i = 0; i < n; i++) o[i] = Math.tanh((x[i] / peak) * (load ? 3.4 : 1.8)) * 0.8;
    return buf;
  }

  setEngine(cyl: number, tone: number) {
    if (!this.ctx) return;
    this.stopEngine();
    const ctx = this.ctx, lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 0.8;
    lp.connect(this.out);
    const mk = (load: number) => {
      const s = ctx.createBufferSource(), g = ctx.createGain();
      s.buffer = this.loop(cyl, load, tone);
      s.loop = true;
      g.gain.value = 0;
      s.connect(g).connect(lp);
      s.start();
      return { s, g };
    };
    const on = mk(1), off = mk(0);
    this.eng = { on: on.s, off: off.s, gOn: on.g, gOff: off.g, lp };
  }
  stopEngine() {
    if (!this.eng) return;
    this.eng.on.stop();
    this.eng.off.stop();
    this.eng.lp.disconnect();
    this.eng = null;
  }

  update(o: { rpm: number; redline: number; load: number; v: number; skid: number; wet: number; boost: boolean; idle?: boolean }) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, k = 0.045;
    if (this.eng) {
      const rate = (900 + (o.redline - 900) * o.rpm) / 3000;
      this.eng.on.playbackRate.setTargetAtTime(rate, t, 0.03);
      this.eng.off.playbackRate.setTargetAtTime(rate, t, 0.03);
      const vol = o.idle ? 0.1 : 0.2 + o.rpm * 0.18;
      this.eng.gOn.gain.setTargetAtTime(vol * (0.15 + o.load * 0.85), t, k);
      this.eng.gOff.gain.setTargetAtTime(vol * (1 - o.load) * 0.9, t, k);
      this.eng.lp.frequency.setTargetAtTime(380 + o.rpm * 2600 + o.load * 2600, t, k);
    }
    const w = clamp(o.v / 80, 0, 1.2);
    this.wind.g.gain.setTargetAtTime(w * w * 0.34, t, 0.1);
    this.wind.f.frequency.setTargetAtTime(420 + w * 900, t, 0.1);
    this.road.g.gain.setTargetAtTime(clamp(o.v / 40, 0, 1) * 0.26, t, 0.1);
    this.skid.gain.setTargetAtTime(o.skid * 0.16 * (1 - o.wet * 0.6), t, 0.04);
    this.rainG.gain.setTargetAtTime(o.wet > 0.6 ? 0.07 + w * 0.05 : 0, t, 0.3);
    this.city.gain.setTargetAtTime(0.16, t, 0.5);
    this.boost.g.gain.setTargetAtTime(o.boost ? 0.13 : 0, t, 0.06);
    this.boost.f.frequency.setTargetAtTime(o.boost ? 2100 : 900, t, 0.25);
  }

  private burst(type: BiquadFilterType, f0: number, f1: number, q: number, gain: number, dur: number, pan = 0) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), p = ctx.createStereoPanner();
    s.buffer = this.noise;
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.08, dur * 0.25));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    p.pan.value = clamp(pan, -1, 1);
    s.connect(f).connect(g).connect(p).connect(this.out);
    s.start(t, Math.random());
    s.stop(t + dur + 0.05);
  }
  private tone(freq: number, to: number, type: OscillatorType, gain: number, dur: number, delay = 0) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime + delay, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + dur + 0.05);
  }
  whoosh(pan: number, power: number) {
    this.burst('bandpass', 1300, 280, 0.8, 0.34 * power, 0.55, pan);
  }
  crash(power: number) {
    this.burst('lowpass', 2600, 240, 0.4, 0.9 * power, 0.5);
    this.burst('bandpass', 4200, 1700, 2.2, 0.35 * power, 0.75);
    this.tone(120, 38, 'sine', 0.8 * power, 0.32);
    if (power > 0.6) for (let i = 0; i < 6; i++) this.tone(2200 + Math.random() * 3200, 1800, 'triangle', 0.035, 0.12 + Math.random() * 0.2, 0.06 + Math.random() * 0.5);
  }
  thud() {
    this.burst('lowpass', 900, 160, 0.5, 0.4, 0.16);
    this.tone(190, 90, 'triangle', 0.16, 0.1);
  }
  scrapeSound() {
    const now = performance.now();
    if (now - this.lastScrape < 110) return;
    this.lastScrape = now;
    this.burst('bandpass', 2600, 1900, 3, 0.16, 0.16);
  }
  gearShift() {
    this.burst('bandpass', 700, 260, 1.2, 0.12, 0.09);
  }
  chime(step: number) {
    this.tone(520 * Math.pow(1.122, Math.min(step, 9)), 700 * Math.pow(1.122, Math.min(step, 9)), 'sine', 0.05, 0.16);
  }
  /** Dual-tone car horn of another driver. */
  honk(pan: number) {
    if (!this.ctx) return;
    this.horn(true, 0.35 + Math.random() * 0.4, 0.05, pan, 0.9 + Math.random() * 0.3);
  }
  horn(on: boolean, dur = 0, gain = 0.12, pan = 0, pitch = 1) {
    if (!this.ctx) return;
    if (!on) {
      this.horns?.stop();
      this.horns = null;
      return;
    }
    if (!dur && this.horns) return;
    const ctx = this.ctx, t = ctx.currentTime, g = ctx.createGain(), f = ctx.createBiquadFilter(), p = ctx.createStereoPanner();
    f.type = 'bandpass';
    f.frequency.value = 1250;
    f.Q.value = 0.6;
    p.pan.value = clamp(pan, -1, 1);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.02);
    const os = [415, 522].map((h) => {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = h * pitch;
      o.connect(g);
      o.start();
      return o;
    });
    g.connect(f).connect(p).connect(this.out);
    const stop = (at: number) => {
      g.gain.setTargetAtTime(0.0001, at, 0.03);
      os.forEach((o) => o.stop(at + 0.2));
    };
    if (dur) stop(t + dur);
    else this.horns = { stop: () => stop(ctx.currentTime) };
  }
}
