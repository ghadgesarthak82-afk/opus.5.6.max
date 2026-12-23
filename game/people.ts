import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { Assets, Clip } from './assets';
import { PERIOD, RoadPath } from './path';
import { streetPatch } from './materials';
import { clamp, damp } from './util';
import type { RoadUser } from './traffic';

type Mode = 'walk' | 'stand' | 'wait' | 'cross' | 'run';

export interface Walker {
  on: boolean;
  root: THREE.Object3D;
  mesh: THREE.SkinnedMesh;
  bones: THREE.Bone[];
  female: boolean;
  s: number;
  d: number;
  dir: number;
  mode: Mode;
  speed: number;
  t: number;
  clip: string;
  prev: string;
  prevT: number;
  mix: number;
  yaw: number;
  want: number;
  y: number;
  cross: boolean;
  size: number;
  who: number;
}

const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();
const v = new THREE.Vector3();

/** Lightweight mocap sampler shared by all pedestrians (23 joints each). */
export class Mocap {
  constructor(private clips: Record<string, Clip>, private count: number) {}
  get(name: string) {
    return this.clips[name];
  }
  private quat(c: Clip, bone: number, t: number, out: THREE.Quaternion) {
    const f = ((((t / c.dur) % 1) + 1) % 1) * (c.loop ? c.frames : c.frames - 1);
    const a = Math.floor(f), b = c.loop ? (a + 1) % c.frames : Math.min(a + 1, c.frames - 1), u = f - a;
    const i = (a * this.count + bone) * 4, j = (b * this.count + bone) * 4, r = c.rot;
    const s = r[i] * r[j] + r[i + 1] * r[j + 1] + r[i + 2] * r[j + 2] + r[i + 3] * r[j + 3] < 0 ? -u : u;
    const w = 1 - u;
    return out.set(r[i] * w + r[j] * s, r[i + 1] * w + r[j + 1] * s, r[i + 2] * w + r[j + 2] * s, r[i + 3] * w + r[j + 3] * s).normalize();
  }
  pose(bones: THREE.Bone[], clip: string, t: number, prev?: string, pt = 0, mix = 1) {
    const c = this.clips[clip], p = prev && mix < 1 ? this.clips[prev] : null;
    for (let b = 0; b < bones.length; b++) {
      this.quat(c, b, t, qa);
      if (p) qa.copy(this.quat(p, b, pt, qb).slerp(qa.clone(), mix));
      bones[b].quaternion.copy(qa);
    }
    const f = Math.floor(((((t / c.dur) % 1) + 1) % 1) * (c.frames - 1)) * 3;
    bones[0].position.set(c.pos[f], c.pos[f + 1], c.pos[f + 2]);
  }
}

/** Living sidewalks: strollers, chatting groups, phone calls and people crossing at the zebra. */
export class People {
  readonly list: Walker[] = [];
  readonly mocap: Mocap;
  private tick = 0;
  limit: number;

  constructor(scene: THREE.Scene, private path: RoadPath, private A: Assets, count: number) {
    this.mocap = new Mocap(A.clips, A.bones.length);
    this.limit = count;
    const mats = new Map<number, THREE.Material>();
    for (let i = 0; i < count; i++) {
      const k = (i * 7) % A.people.length;
      const src = A.people[k];
      const root = cloneSkinned(src.gltf.scene);
      let mesh!: THREE.SkinnedMesh;
      root.traverse((o) => {
        if ((o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh;
      });
      if (!mats.has(k)) {
        const m = streetPatch((mesh.material as THREE.MeshStandardMaterial).clone());
        m.side = THREE.FrontSide;
        m.roughness = 0.8;
        m.envMapIntensity = 0.95;
        m.alphaTest = 0.4;
        m.transparent = false;
        mats.set(k, m);
      }
      mesh.material = mats.get(k)!;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      root.visible = false;
      scene.add(root);
      this.list.push({
        on: false, root, mesh, bones: this.bonesOf(root), female: src.female, s: 0, d: 0, dir: 1, mode: 'walk', speed: 1.3, t: Math.random() * 9, clip: 'mwalk', prev: 'mwalk', prevT: 0, mix: 1,
        yaw: 0, want: 0, y: 0.16, cross: false, size: 0.96 + ((i * 37) % 10) / 100, who: k,
      });
    }
  }

  bonesOf(root: THREE.Object3D) {
    return this.A.bones.map((n) => root.getObjectByName(n.replace(/ /g, '_')) as THREE.Bone);
  }

  reset() {
    for (const w of this.list) {
      w.on = false;
      w.root.visible = false;
    }
  }

  private play(w: Walker, clip: string) {
    if (w.clip === clip) return;
    w.prev = w.clip;
    w.prevT = w.t;
    w.clip = clip;
    w.mix = 0;
    w.t = Math.random() * 6;
  }
  private g(w: Walker, base: string) {
    return (w.female ? 'f' : 'm') + base;
  }

  private spawn(p: RoadUser, near: number, far: number) {
    const side = Math.random() < 0.58 ? 1 : -1;
    let s = p.s + near + Math.random() * (far - near);
    const around = new Set(this.list.filter((w) => w.on && Math.abs(w.s - s) < 34).map((w) => w.who));
    const free = this.list.filter((w, i) => !w.on && i < this.limit && !around.has(w.who)).sort(() => Math.random() - 0.5);
    if (!free.length) return;
    const start = (w: Walker, ss: number, d: number, mode: Mode, dir: number) => {
      Object.assign(w, { on: true, s: ss, d, mode, dir, cross: false, mix: 1, y: 0.16 });
      w.root.visible = true;
      w.clip = mode === 'walk' ? (w.female || Math.random() < 0.6 ? this.g(w, 'walk') : 'mwalkfast') : this.g(w, 'idle');
      w.speed = this.mocap.get(w.clip).speed * w.size;
      w.want = w.yaw = this.heading(ss) + (mode === 'walk' ? (dir > 0 ? 0 : Math.PI) : side > 0 ? -Math.PI / 2 : Math.PI / 2);
    };
    const nearest = Math.round(s / PERIOD) * PERIOD;
    if (Math.random() < 0.34 && nearest > p.s + 60 && nearest > 100 && this.list.filter((w) => w.on && Math.abs(w.s - nearest) < 12).length < 4) {
      // pedestrians gathering at the zebra crossing
      const line = nearest + (Math.random() < 0.5 ? -1 : 1) * 9.05;
      const n = Math.min(free.length, 1 + Math.floor(Math.random() * 3));
      for (let i = 0; i < n; i++) start(free[i], line + (Math.random() - 0.5) * 2, side * (10.4 + i * 0.7), 'wait', -side);
      for (let i = 0; i < n; i++) free[i].want = free[i].yaw = this.heading(nearest) + (side > 0 ? -Math.PI / 2 : Math.PI / 2);
      return;
    }
    if (Math.abs(s - nearest) < 12) s = nearest + 14;
    const r = Math.random();
    if (r < 0.2 && free.length > 1) {
      const d = side * (11.9 + Math.random() * 2);
      const n = Math.min(free.length, Math.random() < 0.35 ? 3 : 2);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + Math.random() * 0.4, R = n === 2 ? 0.52 : 0.68;
        start(free[i], s + Math.cos(a) * R, d + Math.sin(a) * R, 'stand', 1);
        free[i].clip = i === 0 ? this.g(free[i], 'talk') : Math.random() < 0.5 ? this.g(free[i], 'talk') : this.g(free[i], 'idle');
        free[i].want = free[i].yaw = this.heading(s) + Math.atan2(-Math.sin(a), -Math.cos(a));
      }
    } else if (r < 0.36) {
      const w = free[0];
      start(w, s, side * (11.6 + Math.random() * 2.6), 'stand', 1);
      w.clip = Math.random() < 0.55 ? this.g(w, 'phone') : this.g(w, 'idle');
      w.want = w.yaw = this.heading(s) + Math.random() * 6.28;
    } else {
      const dir = Math.random() < 0.5 ? 1 : -1, d = side * (dir * side > 0 ? 13.1 + Math.random() * 1.1 : 11.9 + Math.random());
      start(free[0], s, d, 'walk', dir);
      if (Math.random() < 0.3 && free.length > 1) {
        start(free[1], s + 0.12, d + 0.62 * (d > 0 ? -1 : 1), 'walk', dir);
        free[1].speed = free[0].speed;
      }
    }
  }

  /** Avatars face +Z, so a heading of 0 (driving direction) needs half a turn. */
  private heading(s: number) {
    return this.path.heading(s);
  }

  update(dt: number, p: RoadUser, green: (sc: number) => boolean, cam: THREE.Vector3, first = false) {
    this.tick++;
    let active = 0;
    for (const w of this.list) {
      if (w.on && (w.s < p.s - 32 || w.s > p.s + 235)) {
        w.on = false;
        w.root.visible = false;
      }
      if (w.on) active++;
    }
    if (first) for (let i = 0; i < 40; i++) this.spawn(p, -20, 200);
    else if (active < this.limit) for (let i = 0; i < (p.v > 25 ? 3 : 1); i++) if (Math.random() < 0.3) this.spawn(p, p.v > 6 ? 135 : 60, 225);

    for (let i = 0; i < this.list.length; i++) {
      const w = this.list[i];
      if (!w.on) continue;
      const th = this.heading(w.s);
      const eta = (w.s - p.s) / Math.max(p.v, 3);
      if (w.mode === 'walk') {
        w.s += w.dir * w.speed * dt;
        w.want = th + (w.dir > 0 ? 0 : Math.PI);
      } else if (w.mode === 'wait') {
        const sc = Math.round(w.s / PERIOD) * PERIOD;
        if (!green(sc) && (eta > 8 || eta < 0) && Math.random() < dt * 1.2) {
          w.mode = 'cross';
          w.cross = true;
          this.play(w, this.g(w, 'walk'));
          w.speed = this.mocap.get(w.clip).speed * 1.05;
        }
      } else if (w.mode === 'cross' || w.mode === 'run') {
        // hurry when a car approaches quickly
        const danger = eta > -0.2 && eta < 3.4 && p.v > 5;
        if (danger && w.mode === 'cross') {
          w.mode = 'run';
          this.play(w, this.g(w, 'run'));
          w.speed = 4.3;
          // turn back if the closer curb is behind and the player's side lies ahead
          const ahead = (p.d - w.d) * w.dir;
          if (ahead > 0.4 && ahead < 7 && 9.6 - Math.abs(w.d) < 5 && Math.sign(w.d) === -w.dir) w.dir = -w.dir;
        }
        w.d += w.dir * w.speed * dt;
        w.want = th + (w.dir > 0 ? Math.PI / 2 : -Math.PI / 2);
        if (Math.sign(w.d) === w.dir && Math.abs(w.d) > 11.6) {
          w.mode = 'walk';
          w.cross = false;
          w.dir = Math.random() < 0.5 ? 1 : -1;
          this.play(w, this.g(w, 'walk'));
          w.speed = this.mocap.get(w.clip).speed;
          w.d = clamp(w.d, -13.5, 13.5);
        }
      }
      const off = Math.abs(w.s - Math.round(w.s / PERIOD) * PERIOD);
      w.y = damp(w.y, Math.abs(w.d) < 9.75 || off < 6.7 ? 0.01 : 0.17, 9, dt);
      let dy = (w.want - w.yaw) % (Math.PI * 2);
      if (dy > Math.PI) dy -= Math.PI * 2;
      if (dy < -Math.PI) dy += Math.PI * 2;
      w.yaw += dy * (1 - Math.exp(-7 * dt));
      w.t += dt * (w.mode === 'walk' || w.mode === 'cross' ? 1 / w.size : 1);
      w.mix = Math.min(1, w.mix + dt * 4);
      this.path.pos(w.s, w.d, w.y, v);
      w.root.position.copy(v);
      w.root.rotation.y = Math.PI - w.yaw;
      w.root.scale.setScalar(w.size);
      const dist = v.distanceTo(cam);
      w.mesh.castShadow = dist < 60;
      // distant people update their pose less often
      if (dist < 45 || (this.tick + i) % (dist < 100 ? 2 : 4) === 0) this.mocap.pose(w.bones, w.clip, w.t, w.prev, w.prevT, w.mix);
    }
  }

  /** Someone was in the way: everyone nearby leaps back to the sidewalk. */
  clearRoad(s: number) {
    for (const w of this.list)
      if (w.on && w.cross && Math.abs(w.s - s) < 14) {
        w.d = (w.d >= 0 ? 1 : -1) * 11.2;
        w.cross = false;
        w.mode = 'stand';
        this.play(w, this.g(w, 'idle'));
      }
  }
}
