import * as THREE from 'three';
import type { Assets, CarMeta } from './assets';
import { LANES, PERIOD, RoadPath } from './path';
import { blobTexture, glowMaterial, streakMaterial, streetPatch } from './materials';
import { clamp, damp, pick, smooth } from './util';
import { nearShadows, type World } from './world';

/** Real-world colour distribution: mostly white, black, grey and silver. */
const PAINTS = [
  0xf2f2f0, 0xe9eaea, 0xf5f4ef, 0x0c0d0f, 0x15171a, 0x101318, 0xa9adb1, 0xb9bcbf, 0x8f9498, 0x4a4e53, 0x5b6066, 0x35393d,
  0x1c3a6b, 0x27507f, 0x0f2547, 0x8c1418, 0xa3191c, 0x5e0d12, 0x24392c, 0x8a7b63, 0x6d5a48, 0xc79a2b, 0x9c4a1c, 0x31586a,
].map((h) => new THREE.Color(h));
const WHITE = new THREE.Color(1, 1, 1);

export interface NpcCar {
  on: boolean;
  type: number;
  s: number;
  d: number;
  v: number;
  v0: number;
  dir: 1 | -1;
  lane: number;
  target: number;
  blink: number;
  timer: number;
  brake: number;
  acc: number;
  spin: number;
  yaw: number;
  color: number;
  hl: number;
  hw: number;
  /** knocked by a collision */
  kick: { vd: number; vy: number; t: number } | null;
  passed: boolean;
}
export interface RoadUser {
  s: number;
  d: number;
  v: number;
  hl: number;
  hw: number;
}
interface Model {
  body: THREE.InstancedMesh;
  wheel: THREE.InstancedMesh | null;
  n: number;
  w: number;
  sn: number;
  sw: number;
  meta: CarMeta;
  paint: boolean;
  id: string;
}

const M = new THREE.Matrix4();
const M2 = new THREE.Matrix4();
const MW = new THREE.Matrix4();
const E = new THREE.Euler(0, 0, 0, 'YXZ');
const Q = new THREE.Quaternion();
const ONE = new THREE.Vector3(1, 1, 1);
const V = new THREE.Vector3();
const V2 = new THREE.Vector3();

export class Traffic {
  readonly cars: NpcCar[] = [];
  readonly models: Model[] = [];
  /** Lanes that may be used; the menu keeps the near side free. */
  onlyOncoming = false;
  density = 1;
  private glow: THREE.InstancedMesh;
  private streak: THREE.InstancedMesh;
  private blob: THREE.InstancedMesh;
  private beam: THREE.InstancedMesh;
  private gn = 0;
  private bn = 0;
  private hn = 0;
  private time = 0;
  private lamps = 0;
  private camPos = new THREE.Vector3();
  private readonly glowMat = glowMaterial();
  private readonly streakMat = streakMaterial();

  constructor(scene: THREE.Scene, private path: RoadPath, private world: World, A: Assets) {
    const dyn = (g: THREE.BufferGeometry, m: THREE.Material, cap: number, color: boolean) => {
      const q = new THREE.InstancedMesh(g, m, cap);
      q.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (color) q.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3).setUsage(THREE.DynamicDrawUsage);
      q.frustumCulled = false;
      q.count = 0;
      scene.add(q);
      return q;
    };
    for (const n of A.npc) {
      const mat = streetPatch(n.mat, { paintMask: true });
      mat.envMapIntensity = 1.15;
      const body = dyn(n.body, mat, 16, true);
      body.castShadow = body.receiveShadow = true;
      let wheel: THREE.InstancedMesh | null = null;
      if (n.wheel) {
        wheel = dyn(n.wheel, mat, 16 * n.meta.wheels.length, true);
        wheel.castShadow = wheel.receiveShadow = true;
      }
      const model: Model = { body, wheel, n: 0, w: 0, sn: 0, sw: 0, meta: n.meta, paint: !!n.meta.paint, id: n.id };
      nearShadows(body, () => model.sn);
      if (wheel) nearShadows(wheel, () => model.sw);
      this.models.push(model);
    }
    this.glow = dyn(new THREE.PlaneGeometry(1, 1), this.glowMat, 320, true);
    this.glow.renderOrder = 20;
    this.streak = dyn(new THREE.PlaneGeometry(1, 1), this.streakMat, 320, true);
    this.streak.renderOrder = 6;
    this.blob = dyn(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, opacity: 0.72, depthWrite: false, color: 0x000000, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
      90,
      false,
    );
    this.blob.renderOrder = 4;
    this.beam = dyn(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), beamMaterial(), 40, false);
    this.beam.renderOrder = 5;
    for (let i = 0; i < 30; i++)
      this.cars.push({ on: false, type: 0, s: 0, d: 0, v: 0, v0: 14, dir: 1, lane: 0, target: 0, blink: 0, timer: 0, brake: 0, acc: 0, spin: 0, yaw: 0, color: 0, hl: 2, hw: 1, kick: null, passed: false });
  }

  setLight(night: number, wet: number, fog: number) {
    this.lamps = night;
    this.glowMat.uniforms.uFog.value = fog * 0.8;
    this.streakMat.uniforms.uI.value = clamp(night, 0, 1) * (0.05 + wet * 0.5) + (wet > 0.5 ? 0.12 : 0);
  }

  reset() {
    for (const c of this.cars) c.on = false;
  }

  private spawn(s: number, dir: 1 | -1, lane: number, v?: number) {
    const c = this.cars.find((q) => !q.on);
    if (!c) return false;
    const r = Math.random();
    const heavy = lane === 1 && r < 0.09;
    c.type = heavy ? (Math.random() < 0.55 ? 16 : 15) : pick([0, 0, 1, 1, 2, 3, 3, 4, 5, 5, 6, 7, 8, 8, 9, 10, 11, 11, 11, 12, 13, 13, 14], Math.random());
    const m = this.models[c.type].meta;
    c.on = true;
    c.s = s;
    c.dir = dir;
    c.lane = lane;
    c.d = c.target = dir * LANES[lane];
    c.v0 = (heavy ? 11.5 : lane === 0 ? 17.5 : 14) + Math.random() * 4.5;
    c.v = v ?? c.v0;
    c.blink = 0;
    c.timer = 3 + Math.random() * 14;
    c.brake = 0;
    c.acc = 0;
    c.yaw = 0;
    c.color = Math.floor(Math.random() * PAINTS.length);
    c.hl = m.L / 2;
    c.hw = Math.min(m.W, m.W > 3 ? 2.7 : 2.0) / 2 - 0.04;
    c.kick = null;
    c.passed = false;
    return true;
  }

  /** Keeps every lane populated ahead of the player. */
  private populate(p: RoadUser, far: number, first: boolean) {
    for (const dir of [1, -1] as const)
      for (const lane of [0, 1]) {
        if (this.onlyOncoming && dir === 1) continue;
        let edge = first ? p.s + (dir === 1 ? 46 : 25) : -1e9;
        for (const c of this.cars) if (c.on && c.dir === dir && Math.abs(c.d - dir * LANES[lane]) < 2) edge = Math.max(edge, c.s + c.hl);
        if (edge < -1e8) edge = p.s + far - 40;
        let guard = 0;
        while (edge < p.s + far && guard++ < 14) {
          edge += 16 + Math.random() * (dir === 1 ? 74 : 92) / this.density;
          if (!first && edge < p.s + far - 60) edge = p.s + far - 60 + Math.random() * 60;
          if (!this.spawn(edge, dir, lane)) return;
          edge += 6;
        }
      }
    // while the player is slow, traffic also arrives from behind
    if (!this.onlyOncoming && p.v < 13 && Math.random() < 0.012) {
      const lane = Math.random() < 0.5 ? 0 : 1;
      if (!this.cars.some((c) => c.on && c.dir === 1 && c.s < p.s - 35 && Math.abs(c.d - LANES[lane]) < 2)) this.spawn(p.s - 66, 1, lane, 13);
    }
  }

  /** Signal state for the main road: turns green as a "green wave" when the player approaches. */
  signal(sc: number, p: RoadUser): 'red' | 'yellow' | 'green' {
    const dist = sc - p.s;
    if (dist < 0) return 'green';
    const eta = dist / Math.max(p.v, 11);
    return eta > 6.2 && dist > 75 ? 'red' : 'green';
  }

  update(dt: number, p: RoadUser, walkers: { s: number; d: number; cross: boolean }[], cam: THREE.Vector3, first = false) {
    this.time += dt;
    this.camPos.copy(cam);
    const far = 400;
    for (const c of this.cars) if (c.on && (c.s < p.s - 85 || c.s > p.s + far + 110)) c.on = false;
    this.populate(p, far, first);

    for (const c of this.cars) {
      if (!c.on) continue;
      if (c.kick) {
        c.kick.t -= dt;
        c.d += c.kick.vd * dt;
        c.yaw += c.kick.vy * dt;
        c.kick.vd *= Math.exp(-2.4 * dt);
        c.kick.vy *= Math.exp(-2.2 * dt);
        c.v = Math.max(0, c.v - 8 * dt);
        c.s += c.v * dt * c.dir;
        c.d = clamp(c.d, -8.6, 8.6);
        c.brake = 1;
        c.blink = 2;
        continue;
      }
      // Intelligent Driver Model: keep distance to the closest obstacle ahead
      let gap = 1e4, vl = 0;
      const see = (os: number, od: number, ov: number, hl: number, hw: number) => {
        const lat = Math.min(Math.abs(od - c.d), Math.abs(od - c.target));
        if (lat > c.hw + hw + 0.25) return;
        const g = (os - c.s) * c.dir - c.hl - hl;
        if (g > -1.5 && g < gap) {
          gap = Math.max(0.2, g);
          vl = ov;
        }
      };
      for (const o of this.cars) if (o !== c && o.on) see(o.s, o.d, o.dir === c.dir ? o.v : -o.v * 0.4, o.hl, o.hw);
      see(p.s, p.d, c.dir === 1 ? p.v : 0, p.hl, p.hw);
      const nextI = c.dir > 0 ? Math.ceil((c.s + 8) / PERIOD) * PERIOD : Math.floor((c.s - 8) / PERIOD) * PERIOD;
      const stop = (nextI - c.s) * c.dir - 13 - c.hl;
      if (stop > -1 && stop < 70 && this.signal(nextI, p) === 'red' && stop > (c.v * c.v) / 14 - 2 && stop < gap) {
        gap = Math.max(0.3, stop + 2);
        vl = 0;
      }
      for (const w of walkers)
        if (w.cross) {
          const g = (w.s - c.s) * c.dir - c.hl - 1.4;
          if (g > 0 && g < 45 && g < gap && Math.abs(w.d - c.d) < 3.4) {
            gap = Math.max(0.3, g);
            vl = 0;
          }
        }
      for (const ch of this.world.chunks.values()) for (const b of ch.barriers) see(b.s, b.d, 0, b.hl, b.hw);
      const want = 3 + Math.max(0, c.v * 1.15 + (c.v * (c.v - vl)) / 4.1);
      let acc = 1.9 * (1 - Math.pow(c.v / c.v0, 4) - Math.pow(want / Math.max(gap, 0.4), 2));
      acc = clamp(acc, -9.5, 2.2);
      c.acc = acc;
      c.v = Math.max(0, c.v + acc * dt);
      c.s += c.v * dt * c.dir;
      c.spin += c.v * dt;
      c.brake = damp(c.brake, acc < -0.7 || (c.v < 0.4 && gap < 12) ? 1 : 0, 12, dt);

      // lane changes with indicator
      c.timer -= dt;
      if (c.blink && Math.abs(c.d - c.target) < 0.05 && c.timer < -4) c.blink = 0;
      if (c.timer < 0 && !c.blink && Math.abs(c.d - c.target) < 0.05) {
        const slow = vl < c.v0 - 4 && gap < 40;
        const other = 1 - c.lane;
        const td = c.dir * LANES[other];
        const heavy = c.type >= 15;
        const clear = (o: RoadUser) => Math.abs(o.d - td) > 2.4 || (o.s - c.s) * c.dir > c.hl + o.hl + 12 || (c.s - o.s) * c.dir > c.hl + o.hl + 14 + Math.max(0, o.v - c.v) * 1.6;
        const blocked = c.dir === 1 && other === 1 && [...this.world.chunks.values()].some((k) => k.barriers.some((b) => b.s > c.s - 5 && b.s < c.s + 60));
        if (!heavy && !blocked && c.v > 5 && (slow || Math.random() < 0.35) && this.cars.every((o) => !o.on || o === c || o.dir !== c.dir || clear(o)) && clear(p)) {
          c.blink = Math.sign(td - c.d) * c.dir;
          c.lane = other;
          c.timer = 1.1;
        } else c.timer = 1.5 + Math.random() * 8;
      }
      if (c.blink && c.timer < 0) c.target = c.dir * LANES[c.lane];
      const dv = clamp((c.target - c.d) * 0.9, -1.6, 1.6);
      c.d += dv * dt;
      c.yaw = damp(c.yaw, clamp((dv * c.dir) / Math.max(c.v, 6), -0.12, 0.12), 6, dt);
    }
    this.draw(p, cam);
  }

  /** Adds a light flare (and its reflection streak on the road). */
  flare(p: THREE.Vector3, size: number, r: number, g: number, b: number, h: number, streak = 1) {
    if (this.gn >= 320) return;
    M2.makeScale(size, Math.max(h, 0.1), size).setPosition(p);
    M2.toArray(this.glow.instanceMatrix.array, this.gn * 16);
    M2.toArray(this.streak.instanceMatrix.array, this.gn * 16);
    this.glow.instanceColor!.setXYZ(this.gn, r, g, b);
    this.streak.instanceColor!.setXYZ(this.gn, r * streak, g * streak, b * streak);
    this.gn++;
  }
  shadow(m: THREE.Matrix4, L: number, W: number) {
    if (this.bn >= 90) return;
    M2.copy(m).multiply(MW.makeScale(W * 1.62, 1, L * 1.26).setPosition(0, 0.025, 0));
    M2.toArray(this.blob.instanceMatrix.array, this.bn++ * 16);
  }
  headlightPool(m: THREE.Matrix4, L: number, k = 1) {
    if (this.hn >= 40 || this.lamps < 0.3) return;
    M2.copy(m).multiply(MW.makeScale(6.5 * k, 1, 17 * k).setPosition(0, 0.05, -L / 2 - 8.2 * k));
    M2.toArray(this.beam.instanceMatrix.array, this.hn++ * 16);
  }
  begin() {
    this.gn = this.bn = this.hn = 0;
  }
  end() {
    const fin = (m: THREE.InstancedMesh, n: number) => {
      m.count = n;
      m.visible = n > 0;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    };
    fin(this.glow, this.gn);
    fin(this.streak, this.streakMat.uniforms.uI.value > 0.01 ? this.gn : 0);
    fin(this.blob, this.bn);
    fin(this.beam, this.hn);
  }

  matrix(s: number, d: number, dir: number, yaw: number, out: THREE.Matrix4, roll = 0, pitch = 0) {
    const th = this.path.heading(s);
    this.path.pos(s, d, 0.012, V);
    E.set(Math.atan(this.path.slope(s) * dir) + pitch, -th - yaw + (dir < 0 ? Math.PI : 0), roll, 'YXZ');
    return out.compose(V, Q.setFromEuler(E), ONE);
  }

  private put(type: number, m: THREE.Matrix4, color: number, spin: number, steer: number) {
    const k = this.models[type];
    if (k.n >= 16) return;
    const col = k.paint ? PAINTS[color % PAINTS.length] : WHITE;
    m.toArray(k.body.instanceMatrix.array, k.n * 16);
    col.toArray(k.body.instanceColor!.array, k.n * 3);
    k.n++;
    if (k.wheel)
      for (const [x, y, z] of k.meta.wheels) {
        E.set(0, (x < 0 ? Math.PI : 0) + (z < 0 ? steer : 0), 0, 'YXZ');
        M2.makeRotationFromEuler(E).setPosition(x, y, z).premultiply(m).multiply(MW.makeRotationX(((x < 0 ? 1 : -1) * spin) / k.meta.R));
        M2.toArray(k.wheel.instanceMatrix.array, k.w * 16);
        WHITE.toArray(k.wheel.instanceColor!.array, k.w * 3);
        k.w++;
      }
  }

  private vehicles(p: RoadUser, cam: THREE.Vector3, flash: boolean, near: boolean) {
    for (const ch of this.world.chunks.values())
      for (const c of ch.parked) {
        if (c.s > p.s + 260 || Math.abs(c.s - p.s) < 78 !== near) continue;
        this.matrix(c.s, c.d, c.dir, 0, M);
        this.put(c.type, M, c.color, c.s, 0);
        const k = this.models[c.type].meta;
        this.shadow(M, k.L, Math.min(k.W, 2.1));
      }
    for (const c of this.cars) {
      if (!c.on || Math.abs(c.s - p.s) < 78 !== near) continue;
      const k = this.models[c.type].meta;
      this.matrix(c.s, c.d, c.dir, c.yaw, M, clamp(c.yaw * 0.12, -0.03, 0.03), clamp(c.acc * 0.0028, -0.025, 0.012));
      this.put(c.type, M, c.color, c.spin, -c.yaw * 2);
      this.shadow(M, k.L, Math.min(k.W, 2.6));
      V2.setFromMatrixPosition(M);
      const e = M.elements;
      // forward axis (-Z) against the view direction decides which lamps are visible
      const toCam = V.copy(cam).sub(V2);
      const dist = toCam.length();
      const facing = (-e[8] * toCam.x - e[9] * toCam.y - e[10] * toCam.z) / Math.max(dist, 1);
      const lampSize = c.type >= 15 ? 0.5 : 0.42;
      if (facing < 0.25) {
        const vis = smooth(0.25, -0.35, facing);
        const I = this.lamps * 0.9 + c.brake * 3.4;
        if (I > 0.05) for (const s of [-1, 1]) this.flare(V.set(s * k.lamps.r[0], k.lamps.r[1], k.lamps.r[2]).applyMatrix4(M), lampSize * (1 + c.brake * 0.35), I * vis, I * 0.05 * vis, I * 0.03 * vis, k.lamps.r[1]);
      } else if (this.lamps > 0.1 || dist > 60) {
        const vis = smooth(0.2, 0.8, facing) * (0.25 + this.lamps * 2.4);
        for (const s of [-1, 1]) this.flare(V.set(s * k.lamps.f[0], k.lamps.f[1], k.lamps.f[2]).applyMatrix4(M), 0.62 + this.lamps * 0.4, 1.1 * vis, 1.02 * vis, 0.86 * vis, k.lamps.f[1]);
      }
      if (c.blink && flash)
        for (const s of c.blink === 2 ? [-1, 1] : [c.blink])
          for (const z of [k.lamps.f, k.lamps.r]) this.flare(V.set(s * (z[0] + 0.12), z[1] - 0.02, z[2]).applyMatrix4(M), 0.36, 2.2, 0.85, 0.06, z[1], 0.6);
      if (this.models[c.type].id === 'police') {
        const a = (this.time * 5) % 1 < 0.5;
        this.flare(V.set(a ? -0.42 : 0.42, 1.6, 0.05).applyMatrix4(M), 1.15, a ? 3.4 : 0.1, 0.1, a ? 0.12 : 4, 1.6);
      }
      if (dist < 110) this.headlightPool(M, k.L);
    }
  }

  private draw(p: RoadUser, cam: THREE.Vector3) {
    for (const k of this.models) k.n = k.w = 0;
    this.begin();
    const flash = (this.time * 1.5) % 1 < 0.5;
    // close vehicles first: only those are rendered into the shadow map
    this.vehicles(p, cam, flash, true);
    for (const k of this.models) {
      k.sn = k.n;
      k.sw = k.w;
    }
    this.vehicles(p, cam, flash, false);

    // traffic lights
    const base = Math.floor(p.s / PERIOD);
    for (let i = base; i <= base + 2; i++) {
      const sc = i * PERIOD;
      if (sc < 100) continue;
      const st = this.signal(sc, p);
      const [r, g, b, h] = st === 'red' ? [3.2, 0.12, 0.08, 6.37] : [0.1, 2.6, 1.1, 5.73];
      for (const side of [1, -1])
        for (const l of LANES) this.flare(this.path.pos(sc + side * 9.05, side * l, h, V), 0.62, r, g, b, h, 0.6);
    }
    for (const k of this.models) {
      for (const [m, n] of [[k.body, k.n], [k.wheel, k.w]] as const) {
        if (!m) continue;
        m.count = n;
        m.visible = n > 0;
        m.instanceMatrix.needsUpdate = true;
        m.instanceColor!.needsUpdate = true;
      }
    }
  }
}

/** Soft elliptical light pool projected on the road by headlights. */
function beamMaterial() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const g = c.getContext('2d')!;
  const im = g.createImageData(64, 128);
  for (let y = 0; y < 128; y++)
    for (let x = 0; x < 64; x++) {
      const v = 1 - y / 127; // 0 at the bumper, 1 far away
      const w = 0.22 + v * 0.75;
      const l = Math.exp(-Math.pow((x / 31.5 - 1) / w, 2) * 2.2) * Math.pow(1 - v, 1.4) * smooth(0, 0.09, v);
      const i = (y * 64 + x) * 4;
      im.data[i] = im.data[i + 1] = im.data[i + 2] = 255 * l;
      im.data[i + 3] = 255;
    }
  g.putImageData(im, 0, 0);
  const t = new THREE.CanvasTexture(c);
  return new THREE.MeshBasicMaterial({ map: t, color: new THREE.Color(0.34, 0.3, 0.23), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, fog: false });
}
