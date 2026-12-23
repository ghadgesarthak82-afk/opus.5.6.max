import * as THREE from 'three';
import { loadAssets, type Assets } from './assets';
import { GameAudio } from './audio';
import { Post, Rain, Smoke, Sparks } from './effects';
import { reflectionStrip } from './facades';
import { U } from './materials';
import { PERIOD, RoadPath } from './path';
import { People } from './people';
import { CAR_SPECS, PAINT_SWATCHES, Player, type Controls } from './player';
import { Sky, WEATHER, type TimeId } from './sky';
import { live, store, type Quality } from './store';
import { Traffic } from './traffic';
import { clamp, damp, lerp, writeStore } from './util';
import { World } from './world';

const QUALITY: Record<Quality, { dpr: number; shadow: number; half: number; ao: boolean; blur: boolean; msaa: number; ahead: number; people: number }> = {
  low: { dpr: 0.85, shadow: 1024, half: 36, ao: false, blur: false, msaa: 0, ahead: 9, people: 14 },
  medium: { dpr: 1.1, shadow: 2048, half: 46, ao: false, blur: true, msaa: 0, ahead: 11, people: 24 },
  high: { dpr: 1.5, shadow: 4096, half: 58, ao: true, blur: true, msaa: 0, ahead: 13, people: 34 },
};
const CAMERAS = [
  { name: 'Chase', dist: 5.7, h: 1.72, look: 0.98 },
  { name: 'Far', dist: 8.4, h: 2.75, look: 1.0 },
  { name: 'Cockpit', dist: 0, h: 0, look: 0 },
  { name: 'Bonnet', dist: 0, h: 0, look: 0 },
];
const START_S = 172;
const PARK_D = 8.35;

export class Game {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(58, 1, 0.12, 2400);
  readonly audio = new GameAudio();
  readonly keys = new Set<string>();
  /** touch input written by the on-screen controls */
  readonly touch = { steer: 0, brake: false, boost: false, active: false };
  path = new RoadPath();
  world!: World;
  traffic!: Traffic;
  people!: People;
  player!: Player;
  sky!: Sky;
  post!: Post;
  private A!: Assets;
  private sparks!: Sparks;
  private smoke!: Smoke;
  private rain!: Rain;
  private raf = 0;
  private last = 0;
  private time = 0;
  private cam = 0;
  private camD = PARK_D;
  private camLag = 0;
  private fov = 58;
  private shake = 0;
  private orbit = { a: 0.9, drag: 0, idle: 0, h: 1.25 };
  private intro = 0;
  private hitT = 0;
  private calm = 0;
  private overT = 0;
  private flash = 0;
  private fade = 1;
  private stats = { near: 0, top: 0, start: START_S };
  private frames: number[] = [];
  private scale = 1;
  private autoQ = true;
  private disposed = false;
  /** set by automated tests to drive the loop by hand */
  manual = false;
  private strips: Partial<Record<TimeId, THREE.Texture>> = {};
  private toastId = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.info.autoReset = false;
    const mobile = matchMedia('(pointer: coarse)').matches;
    this.touch.active = mobile;
    const q = new URLSearchParams(location.search).get('q') as Quality | null;
    if (q && QUALITY[q]) {
      store.set({ quality: q });
      this.autoQ = false;
    } else store.set({ quality: mobile ? 'low' : 'high' });
  }

  async load() {
    const A = (this.A = await loadAssets((progress, label) => store.set({ progress, label })));
    if (this.disposed) return;
    this.world = new World(this.scene, this.path, A);
    this.sky = new Sky(this.renderer, this.scene, A.sky, A.tex.skyline);
    this.traffic = new Traffic(this.scene, this.path, this.world, A);
    this.people = new People(this.scene, this.path, A, QUALITY.high.people);
    this.player = new Player(this.scene, this.path, A, this.people.mocap);
    this.sparks = new Sparks(this.scene);
    this.smoke = new Smoke(this.scene);
    this.rain = new Rain(this.scene);
    this.post = new Post(this.renderer, this.scene, this.camera);
    this.setTime(store.get().time);
    this.setQuality(store.get().quality, true);
    this.toMenu(true);
    this.resize();
    window.addEventListener('resize', this.resize);
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('visibilitychange', this.onBlur);
    // render once so shaders are compiled before the curtain opens
    this.step(1 / 60);
    this.render(1 / 60);
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.resize);
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    document.removeEventListener('visibilitychange', this.onBlur);
    this.audio.suspend();
    this.renderer.dispose();
  }

  // ------------------------------------------------------------------ settings
  setTime(id: TimeId) {
    const w = WEATHER[id];
    store.set({ time: id });
    this.sky.apply(w);
    U.uNight.value = w.night;
    U.uWet.value = w.wet;
    U.uLamp.value = w.lamp;
    U.uRefI.value = w.refI;
    U.uRoadC.value.setRGB(...w.road);
    U.uLeafT.value.setRGB(...w.leaf);
    U.uRef.value = this.strips[id] ??= reflectionStrip(this.A.tex, id === 'day' ? 0 : id === 'sunset' ? 0.25 : id === 'rain' ? 0.35 : 1);
    this.world.setNight(w.night);
    this.traffic.setLight(w.night, w.wet, w.fogD);
    this.rain.mesh.visible = id === 'rain';
    const l = id === 'night' ? 0.05 : id === 'rain' ? 0.34 : id === 'sunset' ? 0.42 : 0.72;
    this.smoke.light(l, l * 0.97, l * 0.95);
    this.rain.light(l * 1.5, l * 1.55, l * 1.6);
    this.applyGrade();
  }
  private applyGrade() {
    const w = this.sky.weather;
    this.post.set('exposure', w.exposure);
    this.post.set('satur', w.id === 'rain' ? 1.0 : 1.14);
    this.post.set('vig', w.id === 'night' ? 0.42 : 0.32);
    const [tr, tg, tb]: number[] = w.id === 'sunset' ? [1.03, 0.99, 0.95] : w.id === 'night' ? [0.97, 0.99, 1.06] : [1, 1, 1];
    this.post.tint(tr, tg, tb);
    this.post.bloomLevel(w.id === 'night' ? 0.7 : w.id === 'day' ? 1.6 : 1.1, w.id === 'night' ? 0.95 : 0.6);
  }
  setQuality(q: Quality, silent = false) {
    if (!silent) this.autoQ = false;
    store.set({ quality: q });
    const k = QUALITY[q];
    this.scale = 1;
    this.sky.setShadow(k.shadow, k.half);
    this.world.ahead = k.ahead;
    this.people.limit = k.people;
    this.people.list.forEach((w, i) => {
      if (i >= k.people) {
        w.on = false;
        w.root.visible = false;
      }
    });
    this.post.configure({ ao: k.ao, blur: k.blur, bloom: true, msaa: k.msaa });
    this.applyGrade();
    this.resize();
  }
  setCar(i: number) {
    const n = (i + CAR_SPECS.length) % CAR_SPECS.length;
    this.player.select(n);
    const spec = CAR_SPECS[n];
    let p = PAINT_SWATCHES.findIndex((c) => c.hex === spec.paint);
    if (p < 0) p = 0;
    this.player.paint(spec.paint, spec.metal);
    store.set({ car: n, paint: p });
    this.audio.setEngine(spec.cyl, spec.tone);
  }
  setPaint(i: number) {
    this.player.paint(PAINT_SWATCHES[i].hex, PAINT_SWATCHES[i].metal);
    store.set({ paint: i });
  }
  toggleMute() {
    this.audio.setMuted(!this.audio.muted);
    store.set({ muted: this.audio.muted });
  }
  nextCamera() {
    this.cam = (this.cam + 1) % CAMERAS.length;
    store.set({ camera: CAMERAS[this.cam].name });
  }
  drag(dx: number, dy: number) {
    this.orbit.a -= dx * 0.006;
    this.orbit.h = clamp(this.orbit.h + dy * 0.006, 0.45, 3.2);
    this.orbit.idle = 3.5;
  }
  wake() {
    this.audio.start();
    const s = this.player?.spec;
    if (s) this.audio.setEngine(s.cyl, s.tone);
  }

  // ------------------------------------------------------------------ flow
  private place(s: number, d: number) {
    this.path.ox = this.path.oy = this.path.oz = 0;
    const o = this.path.pos(s, 0, 0, new THREE.Vector3());
    this.path.ox = o.x;
    this.path.oy = o.y;
    this.path.oz = o.z;
    this.player.reset(s, d);
    this.camD = d;
    this.world.reset();
    this.world.update(s, true);
    this.traffic.reset();
    this.people.reset();
  }
  private prime() {
    this.traffic.update(0, this.player, [], this.camera.position, true);
    this.traffic.end();
    this.people.update(0, this.player, () => true, this.camera.position, true);
  }
  toMenu(first = false) {
    store.set({ phase: 'menu', toast: null, result: null });
    this.place(START_S, PARK_D);
    this.traffic.onlyOncoming = true;
    this.traffic.density = 0.8;
    this.prime();
    if (first) this.setCar(store.get().car);
    this.fade = 1;
    this.orbit.idle = 0;
    this.shake = 0;
    this.post.speed(0);
  }
  startRun() {
    this.wake();
    if (store.get().phase !== 'menu') this.place(START_S, PARK_D);
    this.traffic.onlyOncoming = false;
    this.traffic.density = 1;
    this.traffic.reset();
    this.traffic.update(0, this.player, [], this.camera.position, true);
    this.traffic.end();
    if (store.get().phase !== 'menu') this.people.update(0, this.player, () => true, this.camera.position, true);
    Object.assign(live, { score: 0, dist: 0, damage: 0, combo: 1, comboT: 0, nitro: 1 });
    this.stats = { near: 0, top: 0, start: this.player.s };
    this.intro = store.get().phase === 'menu' ? 0 : 1;
    this.camD = this.player.d;
    this.hitT = this.calm = this.overT = 0;
    this.keys.clear();
    store.set({ phase: 'playing', toast: null, result: null });
  }
  pause() {
    if (store.get().phase !== 'playing') return;
    store.set({ phase: 'paused' });
    this.audio.suspend();
  }
  resume() {
    if (store.get().phase !== 'paused') return;
    store.set({ phase: 'playing' });
    this.keys.clear();
    this.audio.resume();
    this.last = performance.now();
  }
  private toast(title: string, sub: string, hot = false) {
    store.set({ toast: { id: ++this.toastId, title, sub, hot } });
  }

  private onBlur = () => {
    this.keys.clear();
    if (document.hidden) this.pause();
  };
  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
    if (e.code === 'KeyH') this.audio.horn(false);
  };
  private onKey = (e: KeyboardEvent) => {
    const ph = store.get().phase;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code) && ph !== 'loading') e.preventDefault();
    if (e.repeat) return;
    this.keys.add(e.code);
    if (e.code === 'KeyM') this.toggleMute();
    if (ph === 'menu') {
      if (e.code === 'Enter') this.startRun();
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') this.setCar(store.get().car - 1);
      if (e.code === 'ArrowRight' || e.code === 'KeyD') this.setCar(store.get().car + 1);
    } else if (ph === 'playing') {
      if (e.code === 'KeyC') this.nextCamera();
      if (e.code === 'KeyH') this.audio.horn(true);
      if (e.code === 'Escape' || e.code === 'KeyP') this.pause();
    } else if (ph === 'paused') {
      if (e.code === 'Escape' || e.code === 'KeyP' || e.code === 'Enter') this.resume();
    } else if (ph === 'over' && this.overT > 1.4) {
      if (e.code === 'Enter' || e.code === 'KeyR') this.startRun();
      if (e.code === 'Escape') this.toMenu();
    }
  };

  private controls(): Controls {
    const k = (...c: string[]) => c.some((x) => this.keys.has(x));
    let steer = (k('ArrowRight', 'KeyD') ? 1 : 0) - (k('ArrowLeft', 'KeyA') ? 1 : 0);
    let brake = k('ArrowDown', 'KeyS', 'Space') ? 1 : 0;
    let throttle = k('ArrowUp', 'KeyW') ? 1 : 0;
    let boost = k('ShiftLeft', 'ShiftRight', 'KeyN');
    if (this.touch.active) {
      steer = steer || this.touch.steer;
      brake = brake || (this.touch.brake ? 1 : 0);
      boost ||= this.touch.boost;
      throttle = throttle || (brake ? 0 : 1);
    }
    const pad = navigator.getGamepads?.()[0];
    if (pad) {
      if (Math.abs(pad.axes[0] ?? 0) > 0.12) steer = pad.axes[0];
      throttle = Math.max(throttle, pad.buttons[7]?.value ?? 0);
      brake = Math.max(brake, pad.buttons[6]?.value ?? 0);
      boost ||= !!pad.buttons[0]?.pressed;
    }
    return { steer, throttle: brake ? 0 : throttle, brake, boost };
  }

  // ------------------------------------------------------------------ simulation
  private tick = (now: number) => {
    if (this.disposed || this.manual) return;
    this.raf = requestAnimationFrame(this.tick);
    const raw = (now - this.last) / 1000;
    this.last = now;
    const dt = Math.min(raw, 0.05);
    if (store.get().phase === 'paused') return;
    this.adapt(raw);
    this.step(dt);
    this.render(dt);
  };

  /** Lowers resolution first, then effects, when the frame rate drops. */
  private adapt(raw: number) {
    if (!this.autoQ || raw > 0.5) return;
    this.frames.push(raw);
    if (this.frames.length < 75) return;
    const avg = this.frames.sort((a, b) => a - b).slice(8, 67).reduce((a, b) => a + b, 0) / 59;
    this.frames = [];
    if (avg > 1 / 43) {
      if (this.scale > 0.72) {
        this.scale *= 0.86;
        this.resize();
      } else if (store.get().quality !== 'low') this.setQuality(store.get().quality === 'high' ? 'medium' : 'low', true);
    } else if (avg < 1 / 58 && this.scale < 1) {
      this.scale = Math.min(1, this.scale * 1.06);
      this.resize();
    }
  }

  step(dt: number) {
    const p = this.player, ph = store.get().phase;
    this.time += dt;
    let sdt = dt;
    const night = this.sky.weather.night, wet = this.sky.weather.wet;
    let ctl: Controls = { steer: 0, throttle: 0, brake: 0, boost: false };
    if (ph === 'playing') {
      ctl = this.controls();
      const g = p.gear;
      const curb = p.update(dt, ctl, wet);
      if (p.gear > g) this.audio.gearShift();
      if (curb > 1.4) this.knock(curb * 1.1, Math.sign(p.d) * (p.hw + 0.05), 0, false);
      if (p.scrape && p.v > 9) {
        this.audio.scrapeSound();
        this.shake = Math.max(this.shake, 0.12);
      }
      this.rules(dt);
    } else if (ph === 'over') {
      this.overT += dt;
      sdt = dt * lerp(0.22, 1, clamp((this.overT - 0.7) / 0.9, 0, 1));
      p.coast(sdt);
    }

    // floating origin
    const w = this.path.pos(p.s, 0, 0, new THREE.Vector3());
    if (w.x * w.x + w.z * w.z > 900 * 900) {
      this.path.ox += w.x;
      this.path.oy += w.y;
      this.path.oz += w.z;
      this.world.shift(w);
      this.world.forceRefresh(p.s);
      this.sparks.shift(w);
      this.smoke.shift(w);
    }
    this.world.update(p.s);
    this.world.updateLoose(sdt);

    const th = this.path.heading(p.s);
    this.path.pos(p.s, 0, 0, U.uFC.value);
    U.uFR.value.set(Math.cos(th), 0, Math.sin(th));
    U.uFT.value.set(Math.sin(th), 0, -Math.cos(th));
    U.uFS.value = p.s % PERIOD;
    U.uTime.value = this.time;

    this.moveCamera(dt);
    this.traffic.update(sdt, p, this.people.list, this.camera.position);
    this.people.update(sdt, p, (sc) => this.traffic.signal(sc, p) === 'green', this.camera.position);
    p.draw(this.traffic, night, this.camera.position, ph === 'playing' ? this.cam : 0);
    this.traffic.end();
    this.dust(sdt, ctl, wet);
    this.sparks.update(sdt, this.path.elevation(p.s) - this.path.oy);
    this.smoke.update(sdt);
    const f = p.v * sdt > 0 ? p.v : 0;
    this.rain.update(sdt, this.camera.position, new THREE.Vector3(Math.sin(th) * f, 0, -Math.cos(th) * f));
    this.sky.follow(this.path.pos(p.s + (ph === 'menu' ? 0 : this.sky.sun.shadow.camera.right * 0.55), 0, 0, new THREE.Vector3()), this.camera.position);

    // post effects
    this.shake = damp(this.shake, 0, 4.5, dt);
    this.flash = damp(this.flash, 0, 7, dt);
    this.fade = damp(this.fade, 0, 3.2, dt);
    this.post.set('flash', this.flash);
    this.post.set('fade', this.fade > 0.01 ? this.fade : 0);
    const kv = clamp((p.v - 24) / 62, 0, 1);
    this.post.speed(ph === 'playing' ? kv * 0.075 + (p.boosting ? 0.03 : 0) : 0);

    Object.assign(live, { speed: p.v * 3.6, rpm: p.rpm, gear: p.v < 0.3 ? 0 : p.gear, redline: p.spec.redline, nitro: p.nitro, boosting: p.boosting });
    const slip = ph === 'playing' ? clamp(Math.abs(p.vlat) / 9 - 0.55, 0, 1) + (ctl.brake && p.v > 14 ? 0.55 : 0) : ph === 'over' && p.v > 4 ? 1 : 0;
    this.audio.update({ rpm: p.rpm, redline: p.spec.redline, load: ctl.throttle, v: p.v, skid: slip, wet, boost: p.boosting, idle: ph !== 'playing' });
  }

  private dust(dt: number, ctl: Controls, wet: number) {
    const p = this.player, pos = new THREE.Vector3(), vel = new THREE.Vector3(), th = this.path.heading(p.s);
    const fwd = new THREE.Vector3(Math.sin(th), 0, -Math.cos(th));
    const slide = store.get().phase === 'over' ? (p.v > 3 ? 1 : 0) : Math.max(ctl.brake && p.v > 22 ? 0.8 : 0, Math.abs(p.vlat) > 7.4 && p.v > 24 ? 0.4 : 0, ctl.throttle && p.v < 7 && p.v > 0.5 ? 0.7 : 0);
    const rate = wet > 0.6 ? clamp(p.v / 26, 0, 1) * 60 : slide * 48;
    if (rate > 0 && Math.random() < rate * dt)
      for (const s of [-1, 1]) {
        pos.set(s * 0.8, 0.12, p.hl * 0.68).applyMatrix4(p.matrix);
        vel.copy(fwd).multiplyScalar(p.v * (wet > 0.6 ? 0.62 : 0.28)).add(new THREE.Vector3((Math.random() - 0.5) * 1.6, 0.9 + Math.random(), (Math.random() - 0.5) * 1.6));
        this.smoke.puff(pos, vel, wet > 0.6 ? 0.75 : 0.95, wet > 0.6 ? 0.26 : 0.3 * slide, wet > 0.6 ? 0.55 : 1.1);
      }
    if (live.damage > 55 && Math.random() < dt * 22) {
      pos.set((Math.random() - 0.5) * 0.6, 0.85, -p.hl * 0.55).applyMatrix4(p.matrix);
      vel.copy(fwd).multiplyScalar(p.v * 0.72);
      vel.y = 1.3;
      this.smoke.puff(pos, vel, 0.7, (live.damage - 40) / 160, 1.2, live.damage > 82 ? 0.25 : 0.7);
    }
  }

  // ------------------------------------------------------------------ rules
  private knock(dv: number, lx: number, lz: number, metal = true) {
    const p = this.player;
    const pos = new THREE.Vector3(lx, 0.55, lz).applyMatrix4(p.matrix);
    const th = this.path.heading(p.s);
    this.sparks.burst(pos, new THREE.Vector3(Math.sin(th), 0, -Math.cos(th)), metal ? 14 + Math.min(60, dv * 3) : 8, p.v * 0.55);
    this.shake = Math.max(this.shake, clamp(dv / 13, 0.1, 1.3));
  }
  private hurt(amount: number) {
    live.damage = clamp(live.damage + amount, 0, 100);
    this.calm = 0;
    if (live.combo > 1.05) this.toast('Combo lost', 'Keep it clean', false);
    live.combo = 1;
    live.comboT = 0;
  }

  private rules(dt: number) {
    const p = this.player;
    this.hitT = Math.max(0, this.hitT - dt);
    this.calm += dt;
    if (this.calm > 9 && live.damage > 0) live.damage = Math.max(0, live.damage - 1.1 * dt);
    live.dist = p.s - this.stats.start;
    this.stats.top = Math.max(this.stats.top, p.v * 3.6);
    live.wrong = p.d < -0.6 && p.v > 9;
    live.comboT = Math.max(0, live.comboT - dt);
    if (live.comboT === 0 && live.combo > 1) live.combo = Math.max(1, live.combo - dt * 1.6);
    live.score += p.v * dt * (0.4 + p.v / 42) * live.combo * (live.wrong ? 1.6 : 1);
    this.traffic.density = 1 + clamp(live.dist / 9000, 0, 0.9);

    // moving traffic
    for (const c of this.traffic.cars) {
      if (!c.on) continue;
      const ds = c.s - p.s, dd = c.d - p.d, rel = p.v - c.v * c.dir;
      if (!c.passed && ds < -0.5) {
        c.passed = true;
        const gap = Math.abs(dd) - p.hw - c.hw;
        if (rel > 7) this.audio.whoosh(clamp(dd / 4, -1, 1), clamp(rel / 45, 0.25, 1));
        if (gap < 1.15 && rel > 10 && !c.kick) this.nearMiss(gap, rel, c.dir < 0, dd);
      } else if (c.passed && ds > 2) c.passed = false;
      const ox = p.hl + c.hl - 0.12 - Math.abs(ds), oy = p.hw + c.hw - 0.1 - Math.abs(dd);
      if (ox <= 0 || oy <= 0) continue;
      const side = Math.sign(dd) || 1;
      if (ox < oy * 1.7 || Math.abs(rel) > 25) {
        if (ds > 0 && rel > 0) {
          this.impact(rel, 0, -p.hl);
          p.v = Math.max(0, p.v - rel * (c.dir > 0 ? 0.72 : 0.95));
          p.s = c.s - p.hl - c.hl + 0.08;
          c.v = c.dir > 0 ? c.v + rel * 0.5 : 0;
          c.kick = { vd: side * (0.6 + Math.random()) * Math.min(3.2, rel * 0.13), vy: (Math.random() - 0.5) * Math.min(2.4, rel * 0.1), t: 2.4 };
        } else if (rel < 0) {
          c.v = Math.max(0, p.v - 1);
          if (this.hitT <= 0) this.impact(-rel * 0.4, 0, p.hl);
        }
      } else {
        p.d -= side * (oy + 0.02);
        if (this.hitT <= 0) {
          this.audio.crash(0.32);
          this.knock(5, side * p.hw, clamp(ds, -1.8, 1.8));
          this.hurt(4 + Math.abs(rel) * 0.16);
          this.hitT = 0.5;
          this.audio.honk(clamp(dd / 4, -1, 1));
        }
        p.vlat = -side * 1.6;
        c.kick = { vd: side * 1.9, vy: side * 0.22 * c.dir, t: 0.7 };
      }
    }
    // parked cars, concrete barriers, cones
    for (const ch of this.world.chunks.values()) {
      for (const c of [...ch.parked, ...ch.barriers]) {
        const ds = c.s - p.s, dd = c.d - p.d, ox = p.hl + c.hl - 0.1 - Math.abs(ds), oy = p.hw + c.hw - 0.06 - Math.abs(dd);
        if (ox <= 0 || oy <= 0) continue;
        const side = Math.sign(dd) || 1;
        if (ox < oy * 1.4 && ds > 0) {
          this.impact(p.v, side * 0.4, -p.hl);
          p.s = c.s - p.hl - c.hl + 0.08;
          p.v *= 0.12;
        } else {
          p.d -= side * (oy + 0.02);
          p.vlat = -side * 1.4;
          p.v *= 1 - 0.6 * dt;
          if (this.hitT <= 0) {
            this.audio.crash(0.3);
            this.knock(4, side * p.hw, clamp(ds, -1.8, 1.8));
            this.hurt(3 + p.v * 0.09);
            this.hitT = 0.5;
          }
        }
      }
      for (const l of ch.loose)
        if (!l.vel && Math.abs(l.s - p.s) < p.hl + 0.2 && Math.abs(l.d - p.d) < p.hw + 0.24 && p.v > 1.5) {
          const th = this.path.heading(p.s), k = p.v * (0.7 + Math.random() * 0.4), o = (l.d - p.d) * 5 + (Math.random() - 0.5) * 3;
          l.vel = new THREE.Vector3(Math.sin(th) * k + Math.cos(th) * o, 2.5 + p.v * 0.09, -Math.cos(th) * k + Math.sin(th) * o);
          l.spin = 6 + Math.random() * 9;
          p.v *= l.kind === 'drum' ? 0.94 : 0.98;
          this.audio.thud();
          this.shake = Math.max(this.shake, 0.22);
          if (l.kind === 'drum') this.hurt(1.5);
        }
    }
    // people always have priority
    for (const w of this.people.list)
      if (w.on && w.cross && p.v > 3 && Math.abs(w.s - p.s) < p.hl + 0.25 && Math.abs(w.d - p.d) < p.hw + 0.22) {
        this.people.clearRoad(p.s);
        this.finish('crossing');
        return;
      }
    if (live.damage >= 100) this.finish('crash');
  }

  private impact(dv: number, lx: number, lz: number) {
    if (this.hitT > 0 && dv < 14) return;
    this.hitT = 0.45;
    this.audio.crash(clamp(dv / 26, 0.25, 1));
    this.knock(dv, lx, lz);
    this.flash = clamp(dv / 90, 0, 0.35);
    this.hurt(clamp((dv - 2.5) * 3.1, 2, 100));
    if (dv > 9) {
      this.player.spinRate = (Math.random() - 0.5) * dv * 0.16;
      this.player.vlat += (Math.random() - 0.5) * dv * 0.12;
    }
  }

  private nearMiss(gap: number, rel: number, oncoming: boolean, dd: number) {
    this.stats.near++;
    live.combo = Math.min(8, live.combo + (oncoming ? 0.5 : 0.25));
    live.comboT = 4.5;
    const pts = Math.round(((oncoming ? 260 : 130) + (1.15 - Math.max(0, gap)) * 120 + rel * 2) * live.combo / 10) * 10;
    live.score += pts;
    this.player.nitro = Math.min(1, this.player.nitro + (oncoming ? 0.16 : 0.09));
    this.toast(gap < 0.35 ? 'Paint swap close' : oncoming ? 'Oncoming near miss' : 'Near miss', `+${pts}`, gap < 0.35 || oncoming);
    this.audio.chime(live.combo * 2);
    if (Math.random() < 0.4) this.audio.honk(clamp(dd / 4, -1, 1));
  }

  private finish(reason: 'crash' | 'crossing') {
    if (store.get().phase !== 'playing') return;
    const p = this.player;
    const score = Math.round(live.score), prev = store.get().best, record = score > prev;
    if (record) writeStore('boulevard.best', score);
    this.overT = 0;
    if (reason === 'crash') {
      if (Math.abs(p.spinRate) < 1) p.spinRate = (Math.random() < 0.5 ? -1 : 1) * (1.4 + p.v * 0.03);
      p.vlat += (Math.random() - 0.5) * 4;
      this.shake = 1.2;
    } else {
      this.fade = 0.85;
      p.v = Math.min(p.v, 9);
    }
    this.audio.horn(false);
    store.set({ phase: 'over', best: Math.max(prev, score), result: { reason, score, dist: live.dist, top: this.stats.top, near: this.stats.near, record } });
  }

  // ------------------------------------------------------------------ camera
  private moveCamera(dt: number) {
    const p = this.player, ph = store.get().phase, c = this.camera, P = this.path;
    const pos = new THREE.Vector3(), look = new THREE.Vector3();
    const orbitCam = (R: number, h: number) => {
      const a = this.orbit.a;
      P.pos(p.s + Math.cos(a) * R, p.d - Math.sin(a) * R, h, pos);
      P.pos(p.s, p.d, 0.62, look);
    };
    const wide = c.aspect > 1.15;
    if (ph === 'menu') {
      this.orbit.idle -= dt;
      if (this.orbit.idle < 0) this.orbit.a = damp(this.orbit.a, 1.42 + Math.sin(this.time * 0.13) * 0.98, 0.9, dt);
      this.orbit.a = clamp(this.orbit.a, 0.18, 2.95);
      orbitCam(wide ? 6.1 : 8.4, this.orbit.h);
      c.setViewOffset(1000, 1000, wide ? -150 : 0, wide ? 10 : 130, 1000, 1000);
      this.fov = 44;
    } else {
      c.clearViewOffset();
      const k = CAMERAS[this.cam], sp = clamp(p.v / 85, 0, 1);
      if (ph === 'over') {
        this.orbit.a += dt * 0.16;
        orbitCam(6.6, 1.9);
        pos.y = Math.max(pos.y, 0.5);
        this.fov = damp(this.fov, 52, 2, dt);
      } else if (this.cam >= 2) {
        const [ex, ey, ez] = this.cam === 2 ? p.eye : [0, p.spec.hood[0], p.spec.hood[1]];
        look.set(ex * 0.55, ey - 1.15, ez - 14).applyMatrix4(p.matrix);
        pos.set(ex, ey, ez).applyMatrix4(p.matrix);
        this.fov = damp(this.fov, 66 + sp * 16 + (p.boosting ? 5 : 0), 4, dt);
      } else {
        this.camD = damp(this.camD, p.d, 6.2, dt);
        this.camLag = damp(this.camLag, clamp(p.acc * 0.05, -0.7, 0.55), 3, dt);
        const D = k.dist + this.camLag + sp * 0.35;
        P.pos(p.s - D, this.camD, k.h, pos);
        P.pos(p.s + 7.5, lerp(this.camD, p.d, 0.65), k.look, look);
        this.fov = damp(this.fov, 57 + sp * 17 + (p.boosting ? 7 : 0), 3.2, dt);
        this.orbit.a = Math.PI * 0.85;
      }
      if (this.intro < 1 && ph === 'playing') {
        // glide from the showroom view to the chase view
        this.intro = Math.min(1, this.intro + dt / 1.5);
        const e = this.intro * this.intro * (3 - 2 * this.intro);
        pos.lerpVectors(this.camera.position, pos, clamp(e * 0.25 + e * e * 0.75, 0, 1));
      }
    }
    const sh = this.shake * 0.11 + (ph === 'playing' ? clamp((p.v - 42) / 60, 0, 1) * 0.008 : 0);
    if (sh > 0.0005) pos.add(new THREE.Vector3(Math.sin(this.time * 61) * sh, Math.sin(this.time * 73 + 1) * sh, Math.sin(this.time * 67 + 2) * sh));
    c.position.copy(pos);
    c.up.set(0, 1, 0);
    c.lookAt(look);
    if (ph === 'playing' && this.cam < 2) c.rotateZ(clamp(-p.vlat * 0.0028, -0.03, 0.03));
    c.fov = this.fov;
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
  }

  render(dt: number) {
    this.renderer.info.reset();
    this.post.render(dt);
  }

  resize = () => {
    if (!this.post) return;
    const w = this.canvas.clientWidth || innerWidth, h = this.canvas.clientHeight || innerHeight;
    const k = QUALITY[store.get().quality];
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, k.dpr) * this.scale);
    this.camera.aspect = w / h;
    this.renderer.setSize(w, h, false);
    this.post.size(w, h);
    this.camera.updateProjectionMatrix();
  };
}
