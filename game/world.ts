import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Assets } from './assets';
import { HALF, PERIOD, RoadPath, WALK } from './path';
import { facadeMaterial, groundMaterial, leafMaterial, streetPatch, towerMaterial } from './materials';
import { FACADES, facadeGeometry, facadeMask, facadeWidth } from './facades';
import { pick, rng } from './util';

const CH = 40;
const PER_BLOCK = PERIOD / CH;
const Y = new THREE.Vector3(0, 1, 0);
const v0 = new THREE.Vector3();
const v1 = new THREE.Vector3();
const q0 = new THREE.Quaternion();
const sc0 = new THREE.Vector3();
const WHITE = new THREE.Color(1, 1, 1);

/** Limits shadow rendering to the closest instances, which are stored first. */
export function nearShadows(m: THREE.InstancedMesh, near: () => number) {
  let full = 0;
  m.onBeforeShadow = () => {
    full = m.count;
    m.count = Math.min(full, near());
  };
  m.onAfterShadow = () => {
    m.count = full;
  };
}

/** A set of instanced meshes sharing the same transforms (e.g. bark + leaves). */
export class Pool {
  n = 0;
  /** only the first `near` instances are drawn into the shadow map */
  near = 1e6;
  readonly meshes: THREE.InstancedMesh[] = [];
  private aux: THREE.InstancedBufferAttribute | null = null;
  constructor(parts: { geo: THREE.BufferGeometry; mat: THREE.Material | THREE.Material[] }[], readonly cap: number, parent: THREE.Object3D, o: { cast?: boolean; receive?: boolean; color?: boolean; aux?: boolean } = {}) {
    const matrix = new THREE.InstancedBufferAttribute(new Float32Array(cap * 16), 16).setUsage(THREE.DynamicDrawUsage);
    const color = o.color ? new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3).setUsage(THREE.DynamicDrawUsage) : null;
    if (o.aux) this.aux = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    for (const p of parts) {
      if (this.aux) p.geo.setAttribute('aX', this.aux);
      const m = new THREE.InstancedMesh(p.geo, p.mat, cap);
      m.instanceMatrix = matrix;
      if (color) m.instanceColor = color;
      m.castShadow = o.cast ?? true;
      m.receiveShadow = o.receive ?? true;
      m.frustumCulled = false;
      m.count = 0;
      nearShadows(m, () => this.near);
      parent.add(m);
      this.meshes.push(m);
    }
  }
  add(m: THREE.Matrix4, c?: THREE.Color, aux?: number[]) {
    if (this.n >= this.cap) return;
    const f = this.meshes[0];
    m.toArray(f.instanceMatrix.array, this.n * 16);
    if (f.instanceColor) (c ?? WHITE).toArray(f.instanceColor.array, this.n * 3);
    if (this.aux && aux) this.aux.set(aux, this.n * 4);
    this.n++;
  }
  end() {
    const f = this.meshes[0];
    f.instanceMatrix.needsUpdate = true;
    if (f.instanceColor) f.instanceColor.needsUpdate = true;
    if (this.aux) this.aux.needsUpdate = true;
    for (const m of this.meshes) {
      m.count = this.n;
      m.visible = this.n > 0;
    }
  }
}

/** Reusable grid strips for road, sidewalk and curb surfaces. */
class Strips {
  readonly geo = new THREE.BufferGeometry();
  private p: Float32Array;
  private t: Float32Array;
  private u: Float32Array;
  constructor(count: number, private rows: number, private cols: number, private smooth = false) {
    const n = count * rows * cols;
    this.p = new Float32Array(n * 3);
    this.t = new Float32Array(n * 3);
    this.u = new Float32Array(n * 2);
    const nn = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) nn[i * 3 + 1] = 1;
    const ix: number[] = [];
    for (let k = 0; k < count; k++)
      for (let r = 0; r < rows - 1; r++)
        for (let c = 0; c < cols - 1; c++) {
          const a = (k * rows + r) * cols + c;
          ix.push(a, a + 1, a + cols + 1, a, a + cols + 1, a + cols);
        }
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.p, 3));
    this.geo.setAttribute('normal', new THREE.BufferAttribute(nn, 3));
    this.geo.setAttribute('aT', new THREE.BufferAttribute(this.t, 3));
    this.geo.setAttribute('uv', new THREE.BufferAttribute(this.u, 2));
    this.geo.setIndex(ix);
  }
  set(k: number, r: number, c: number, p: THREE.Vector3, tx: number, tz: number, u: number, v: number) {
    const i = (k * this.rows + r) * this.cols + c;
    this.p.set([p.x, p.y, p.z], i * 3);
    this.t.set([tx, 0, tz], i * 3);
    this.u.set([u, v], i * 2);
  }
  commit() {
    for (const k of ['position', 'aT', 'uv']) this.geo.attributes[k].needsUpdate = true;
    if (this.smooth) this.geo.computeVertexNormals();
    this.geo.computeBoundingSphere();
  }
}

export interface ParkedCar {
  type: number;
  s: number;
  d: number;
  dir: number;
  color: number;
  hl: number;
  hw: number;
}
/** Cones and drums that fly away when hit. */
export interface Loose {
  kind: 'cone' | 'drum';
  s: number;
  d: number;
  pos: THREE.Vector3;
  rot: THREE.Euler;
  vel: THREE.Vector3 | null;
  spin: number;
}
export interface Barrier {
  s: number;
  d: number;
  hw: number;
  hl: number;
}
interface Item {
  pool: string;
  far?: string;
  m: THREE.Matrix4;
  c?: THREE.Color;
  aux?: number[];
}
interface Chunk {
  i: number;
  group: THREE.Group;
  road: Strips;
  walk: Strips;
  curb: Strips;
  lotL: THREE.Mesh;
  lotR: THREE.Mesh;
  lotLs: Strips;
  lotRs: Strips;
  cross: { group: THREE.Group; road: Strips; walk: Strips; curb: Strips };
  items: Item[];
  parked: ParkedCar[];
  loose: Loose[];
  barriers: Barrier[];
}
interface Lot {
  s: number;
  scale: number;
  type: number;
  floors: number;
  tint: THREE.Color;
  seed: number;
}
interface Side {
  park: boolean;
  lots: Lot[];
  towers: { s: number; d: number; type: number; yaw: number }[];
}
interface Block {
  right: Side;
  left: Side;
  works: boolean;
  bus: number;
}

const FLOORS = [0, 1, 3];

export class World {
  readonly group = new THREE.Group();
  readonly chunks = new Map<number, Chunk>();
  readonly pools: Record<string, Pool> = {};
  private free: Chunk[] = [];
  private blocks = new Map<number, Block>();
  private ground: Record<string, THREE.MeshStandardMaterial>;
  private glowMats: { m: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial; k: number }[] = [];
  private base: THREE.Mesh;
  private carTypes: { id: string; L: number; W: number; paint: boolean }[];
  ahead = 13;
  behind = 2;

  constructor(scene: THREE.Scene, private path: RoadPath, A: Assets) {
    scene.add(this.group);
    const t = A.tex;
    this.carTypes = A.npc.map((n) => ({ id: n.id, L: n.meta.L, W: n.meta.W, paint: !!n.meta.paint }));
    this.ground = {
      road: groundMaterial('road', t.asphalt_c, t.asphalt_n),
      walk: groundMaterial('walk', t.walk_c, t.walk_n),
      curb: groundMaterial('curb', t.walk_c, t.walk_n),
      grass: groundMaterial('grass', t.grass_c, t.grass_n),
      lot: groundMaterial('lot', t.asphalt_c, t.asphalt_n),
    };
    this.base = new THREE.Mesh(new THREE.CircleGeometry(1400, 40).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x55585a, roughness: 1 }));
    this.base.receiveShadow = false;
    this.group.add(this.base);
    this.buildPools(A);
  }

  private pool(name: string, parts: { geo: THREE.BufferGeometry; mat: THREE.Material | THREE.Material[] }[], cap: number, o = {}) {
    this.pools[name] = new Pool(parts, cap, this.group, o);
  }

  private buildPools(A: Assets) {
    const t = A.tex;
    const wall = (k: 'bricks' | 'plaster') => streetPatch(new THREE.MeshStandardMaterial({ map: t[k + '_c'], vertexColors: true, roughness: 0.93 }));
    const walls = { bricks: wall('bricks'), plaster: wall('plaster') };
    FACADES.forEach((f, i) => {
      const mat = facadeMaterial(t['f_' + f.id], facadeMask(f), f.xs.length, (f.rep[1] - f.rep[0]) / f.ppm);
      FLOORS.forEach((n, j) => this.pool(`b${i}_${j}`, [{ geo: facadeGeometry(f, n), mat: [mat, walls[f.side]] }], 14, { color: true, aux: true }));
    });

    const towers: [string, number, number, number, number][] = [
      ['t_glass', 27, 24, 24, 84], ['t_glass', 27, 30, 22, 58], ['t_brick', 20, 26, 22, 52], ['t_brick', 20, 22, 24, 72],
      ['t_stone', 21, 28, 24, 64], ['t_stone', 21, 24, 22, 96], ['t_dark', 46, 26, 26, 112], ['t_dark', 46, 34, 22, 70],
    ];
    const tm: Record<string, THREE.MeshStandardMaterial> = {};
    towers.forEach(([k, tile, w, d, h], i) => {
      if (!tm[k]) {
        tm[k] = towerMaterial(t[k + '_c'], t[k + '_e'] ?? null);
        this.glowMats.push({ m: tm[k], k: 1.5 });
      }
      const g = new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0);
      const crown = new THREE.BoxGeometry(w * 0.6, 7, d * 0.6).translate(0, h + 3.5, 0);
      for (const [q, hh] of [[g, h], [crown, 7]] as const) {
        const p = q.attributes.position, n = q.attributes.normal, uv = q.attributes.uv;
        for (let j = 0; j < p.count; j++) {
          if (Math.abs(n.getY(j)) > 0.5) uv.setXY(j, 0.01, 0.01);
          else uv.setXY(j, (Math.abs(n.getX(j)) > 0.5 ? p.getZ(j) : p.getX(j)) / tile, hh === 7 ? 0.015 : p.getY(j) / tile);
        }
      }
      this.pool(`t${i}`, [{ geo: mergeGeometries([g, crown])!, mat: tm[k] }], 18, { color: true });
    });

    // --- trees (instanced, two levels of detail)
    const tint: Record<string, number> = { ash: 0xc9d6a4, oak: 0xc6cf9a, pine: 0xb9c7a2, bush: 0xb5c890 };
    for (const [k, m] of Object.entries(A.trees)) {
      const bark = streetPatch(new THREE.MeshStandardMaterial({ map: m.bark, roughness: 0.95 }));
      const leaf = leafMaterial(m.leaf, tint[k], k === 'bush' ? 0.6 : 1);
      this.pool(k + 'N', [{ geo: m.near.bark, mat: bark }, { geo: m.near.leaf, mat: leaf }], k === 'bush' ? 150 : 46, { color: false });
      if (m.far) this.pool(k + 'F', [{ geo: m.far.bark, mat: bark }, { geo: m.far.leaf, mat: leaf }], 130, { cast: false });
    }

    // --- street furniture
    const cyl = (r0: number, r1: number, h: number, x: number, y: number, z: number, seg = 10) => new THREE.CylinderGeometry(r0, r1, h, seg).translate(x, y, z);
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
    const steel = streetPatch(new THREE.MeshStandardMaterial({ color: 0x2b3034, roughness: 0.45, metalness: 0.6 }));
    const arm = new THREE.CylinderGeometry(0.045, 0.06, 2.6, 8).rotateX(Math.PI / 2 - 0.1).translate(0, 8.42, 1.25);
    const lens = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.glowMats.push({ m: lens, k: -1 });
    this.pool('lamp', [
      { geo: mergeGeometries([cyl(0.065, 0.11, 8.3, 0, 4.15, 0), cyl(0.17, 0.2, 0.7, 0, 0.35, 0), arm, box(0.3, 0.09, 0.8, 0, 8.52, 2.6), box(0.5, 1.5, 0.03, 0.36, 5.2, 0)])!, mat: steel },
      { geo: new THREE.PlaneGeometry(0.22, 0.62).rotateX(Math.PI / 2).translate(0, 8.47, 2.6), mat: lens },
    ], 40);
    this.pool('signal', [{
      geo: mergeGeometries([cyl(0.08, 0.13, 6.3, 0, 3.15, 0), cyl(0.05, 0.07, 8.8, 0, 0, 0).rotateX(Math.PI / 2).translate(0, 6.25, 4.3), box(0.26, 1.06, 0.36, 0.02, 6.05, 4.75), box(0.26, 1.06, 0.36, 0.02, 6.05, 8.4), box(0.24, 0.9, 0.32, 0.1, 3.1, 0.3)])!,
      mat: streetPatch(new THREE.MeshStandardMaterial({ color: 0x1d2022, roughness: 0.55, metalness: 0.3 })),
    }], 24);
    this.pool('pit', [{ geo: new THREE.CircleGeometry(0.72, 20).rotateX(-Math.PI / 2), mat: streetPatch(new THREE.MeshStandardMaterial({ color: 0x2c231a, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })) }], 130, { cast: false });
    for (const k of ['bench', 'bin', 'hydrant', 'scooter', 'barrier', 'sign', 'cone', 'drum']) {
      const p = A.props[k];
      if (!p) continue;
      p.mat.envMapIntensity = 0.8;
      this.pool(k, [{ geo: p.geo, mat: streetPatch(p.mat) }], k === 'cone' || k === 'drum' ? 70 : 46);
    }

    // --- billboards and bus shelters carry the advertising artwork
    const ad = (tex: THREE.Texture) => {
      const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0 });
      this.glowMats.push({ m, k: 0.85 });
      return m;
    };
    const frame = mergeGeometries([cyl(0.2, 0.24, 8, -2.6, 4, -0.35), cyl(0.2, 0.24, 8, 2.6, 4, -0.35), box(10.4, 5.3, 0.3, 0, 10.4, -0.2), box(10.4, 0.1, 1, 0, 7.6, 0.4)])!;
    const face = new THREE.PlaneGeometry(10, 5).translate(0, 10.4, 0);
    const glass = streetPatch(new THREE.MeshStandardMaterial({ color: 0x8fa3ab, roughness: 0.04, metalness: 0.2, transparent: true, opacity: 0.3, depthWrite: false }));
    const shelter = mergeGeometries([box(4.4, 0.12, 1.7, 0, 2.55, 0), box(0.08, 2.5, 0.08, -2.1, 1.25, -0.75), box(0.08, 2.5, 0.08, 2.1, 1.25, -0.75), box(0.08, 2.5, 0.08, 0, 1.25, -0.75), box(0.14, 2.3, 1.4, 2.12, 1.3, 0), box(2.8, 0.07, 0.42, -0.5, 0.5, -0.45), box(0.08, 0.5, 0.36, -1.6, 0.25, -0.45), box(0.08, 0.5, 0.36, 0.6, 0.25, -0.45)])!;
    const poster = mergeGeometries([new THREE.PlaneGeometry(1.24, 2.05).rotateY(Math.PI / 2).translate(2.2, 1.3, 0), new THREE.PlaneGeometry(1.24, 2.05).rotateY(-Math.PI / 2).translate(2.04, 1.3, 0)])!;
    const pu = poster.attributes.uv;
    for (let i = 0; i < pu.count; i++) pu.setX(i, 0.53 + pu.getX(i) * 0.3);
    (['bb_car', 'bb_drink'] as const).forEach((k) => {
      const m = ad(t[k]);
      this.pool(k, [{ geo: frame.clone(), mat: steel }, { geo: face.clone(), mat: m }], 10);
      this.pool('stop_' + k, [{ geo: shelter.clone(), mat: steel }, { geo: poster.clone(), mat: m }, { geo: new THREE.PlaneGeometry(4.2, 2).translate(0, 1.4, -0.76), mat: glass }], 6);
    });
  }

  setNight(n: number) {
    for (const { m, k } of this.glowMats) {
      if (k < 0) (m as THREE.MeshBasicMaterial).color.setRGB(0.5 + 9 * n, 0.5 + 6.6 * n, 0.5 + 3.8 * n);
      else (m as THREE.MeshStandardMaterial).emissiveIntensity = k * n;
    }
    (this.base.material as THREE.MeshStandardMaterial).color.setScalar(n > 0.9 ? 0.05 : 0.3);
  }

  // ------------------------------------------------------------------ city planning
  private block(b: number): Block {
    let k = this.blocks.get(b);
    if (k) return k;
    const r = rng(b * 7919 + 1234);
    const side = (sd: number): Side => {
      const park = b > 0 && r() < 0.27;
      const lots: Lot[] = [];
      const towers: Side['towers'] = [];
      const s0 = b * PERIOD + 9.8, len = PERIOD - 19.6;
      if (!park) {
        const seq: number[] = [];
        let sum = 0, last = -1;
        const modern = r() < 0.3;
        for (let g = 0; g < 40; g++) {
          let i = Math.floor(r() * FACADES.length);
          if (modern && i !== 2 && i !== 4 && r() < 0.6) i = r() < 0.5 ? 2 : 4;
          if (i === last) continue;
          const w = facadeWidth(FACADES[i]);
          if (sum + w > len + 4) {
            if (len - sum > 14 && last !== 0) i = 0;
            else break;
          }
          seq.push(i);
          sum += facadeWidth(FACADES[i]);
          last = i;
        }
        const sc = Math.min(1.1, Math.max(0.93, len / sum));
        const gap = Math.max(0, (len - sum * sc) / Math.max(1, seq.length - 1));
        let s = s0;
        for (const i of seq) {
          const w = facadeWidth(FACADES[i]) * sc;
          const l = 0.86 + r() * 0.2, warm = (r() - 0.5) * 0.07;
          lots.push({ s: s + w / 2, scale: sc, type: i, floors: r() < 0.42 ? 0 : r() < 0.6 ? 1 : 2, tint: new THREE.Color(l + warm, l, l - warm), seed: r() });
          s += w + gap;
        }
        for (let i = 0; i < 4; i++) if (r() < 0.75) towers.push({ s: s0 + len * ((i + 0.2 + r() * 0.6) / 4), d: sd * (46 + r() * 26), type: Math.floor(r() * 8), yaw: 0 });
      } else for (let i = 0; i < 6; i++) towers.push({ s: s0 + len * ((i + r() * 0.8) / 6), d: sd * (88 + r() * 30), type: Math.floor(r() * 8), yaw: r() * 0.4 });
      // building that closes the view at the end of the cross street
      towers.push({ s: b * PERIOD, d: sd * (112 + r() * 10), type: Math.floor(r() * 8), yaw: 0 });
      return { park, lots, towers };
    };
    k = { right: side(1), left: side(-1), works: b > 0 && r() < 0.32, bus: r() < 0.6 ? (r() < 0.5 ? 1 : -1) : 0 };
    this.blocks.set(b, k);
    if (this.blocks.size > 12) this.blocks.delete(Math.min(...this.blocks.keys()));
    return k;
  }

  private faceYaw(s: number, side: number) {
    const th = this.path.heading(s);
    return side > 0 ? Math.atan2(-Math.cos(th), -Math.sin(th)) : Math.atan2(Math.cos(th), Math.sin(th));
  }
  private at(s: number, d: number, h: number, yaw: number, sx = 1, sy = sx, sz = sx) {
    return new THREE.Matrix4().compose(this.path.pos(s, d, h, v0), q0.setFromAxisAngle(Y, yaw), sc0.set(sx, sy, sz));
  }

  private makeChunk(): Chunk {
    const group = new THREE.Group();
    const road = new Strips(1, 11, 5), walk = new Strips(2, 11, 3), curb = new Strips(2, 11, 3, true), lotLs = new Strips(1, 6, 3), lotRs = new Strips(1, 6, 3);
    const mesh = (s: Strips, k: string, parent: THREE.Object3D = group) => {
      const m = new THREE.Mesh(s.geo, this.ground[k]);
      m.receiveShadow = true;
      parent.add(m);
      return m;
    };
    mesh(road, 'road');
    mesh(walk, 'walk');
    mesh(curb, 'curb');
    const lotL = mesh(lotLs, 'lot'), lotR = mesh(lotRs, 'lot');
    const cg = new THREE.Group();
    const cross = { group: cg, road: new Strips(2, 6, 4), walk: new Strips(4, 6, 2), curb: new Strips(4, 6, 3, true) };
    mesh(cross.road, 'road', cg);
    mesh(cross.walk, 'walk', cg);
    mesh(cross.curb, 'curb', cg);
    group.add(cg);
    this.group.add(group);
    return { i: 0, group, road, walk, curb, lotL, lotR, lotLs, lotRs, cross, items: [], parked: [], loose: [], barriers: [] };
  }

  private build(i: number) {
    const c = this.free.pop() ?? this.makeChunk();
    const P = this.path;
    c.i = i;
    c.items = [];
    c.parked = [];
    c.loose = [];
    c.barriers = [];
    c.group.visible = true;
    const s0 = i * CH, m = i % PER_BLOCK, b = Math.floor(i / PER_BLOCK), bs = b * PERIOD;
    const base = P.pos(s0, 0, 0, new THREE.Vector3());
    c.group.position.copy(base);
    const put = (st: Strips, k: number, r: number, col: number, s: number, d: number, h: number, u = d, v = s - bs) => {
      const th = P.heading(s);
      st.set(k, r, col, P.pos(s, d, h, v0).sub(base), Math.cos(th), Math.sin(th), u, v);
    };
    const X = 6.8;
    const wa = m === 0 ? s0 + X : s0, wb = m === PER_BLOCK - 1 ? s0 + CH - X : s0 + CH;
    const la = m === 0 ? s0 + 9.7 : s0, lb = m === PER_BLOCK - 1 ? s0 + CH - 9.7 : s0 + CH;
    const rc = [-9.66, -5, 0, 5, 9.66];
    const curbR = [[HALF, 0], [HALF + 0.03, 0.15], [HALF + 0.32, 0.16]];
    for (let r = 0; r <= 10; r++) {
      const s = s0 + (CH * r) / 10, w = wa + ((wb - wa) * r) / 10;
      rc.forEach((d, k) => put(c.road, 0, r, k, s, d, 0));
      [HALF + 0.3, 12.4, WALK + 0.1].forEach((d, k) => {
        put(c.walk, 0, r, k, w, d, 0.16);
        put(c.walk, 1, r, 2 - k, w, -d, 0.16);
      });
      curbR.forEach(([d, h], k) => {
        put(c.curb, 0, r, k, w, d, h);
        put(c.curb, 1, r, 2 - k, w, -d, h);
      });
    }
    for (let r = 0; r <= 5; r++) {
      const s = la + ((lb - la) * r) / 5;
      [WALK, 45, 125].forEach((d, k) => {
        put(c.lotRs, 0, r, k, s, d, 0.13 - k * 0.05);
        put(c.lotLs, 0, r, 2 - k, s, -d, 0.13 - k * 0.05);
      });
    }
    for (const s of [c.road, c.walk, c.curb, c.lotLs, c.lotRs]) s.commit();
    const B = this.block(b);
    c.lotR.material = this.ground[B.right.park ? 'grass' : 'lot'];
    c.lotL.material = this.ground[B.left.park ? 'grass' : 'lot'];
    c.cross.group.visible = m === 0;
    if (m === 0) this.buildCross(c, bs, base);
    this.furnish(c, s0, m, b, B);
    this.chunks.set(i, c);
  }

  private buildCross(c: Chunk, sc: number, base: THREE.Vector3) {
    const P = this.path, X = 6.8;
    const put = (st: Strips, k: number, r: number, col: number, off: number, d: number, h: number, u: number, v: number, side: number) => {
      const th = P.heading(sc);
      st.set(k, r, col, P.pos(sc + off, d, h, v0).sub(base), Math.sin(th) * -side, Math.cos(th) * side, u, v);
    };
    [1, -1].forEach((side, k) => {
      for (let r = 0; r <= 5; r++) {
        const ad = HALF + (108 * r * r) / 25, d = side * ad, v = ad - 2.9;
        [-X, -2, 2, X].forEach((o, q) => put(c.cross.road, k, r, q, -o * side, d, -0.004, o, v, side));
        [1, -1].forEach((e, j) => {
          const kk = k * 2 + j;
          const o = [X + 0.3, 9.8];
          (e > 0 ? o : [-o[1], -o[0]]).forEach((x, q) => put(c.cross.walk, kk, r, q, -x * side, d, r === 0 ? 0.15 : 0.155, x, v, side));
          const cu = [[X, 0], [X + 0.03, 0.15], [X + 0.32, 0.158]];
          (e > 0 ? cu : cu.slice().reverse().map(([x, h]) => [-x, h])).forEach(([x, h], q) => put(c.cross.curb, kk, r, q, -x * side, d, h, x, v, side));
        });
      }
    });
    for (const s of [c.cross.road, c.cross.walk, c.cross.curb]) s.commit();
  }

  private furnish(c: Chunk, s0: number, m: number, b: number, B: Block) {
    const P = this.path, r = rng(c.i * 104729 + 77), s1 = s0 + CH, bs = b * PERIOD;
    const add = (pool: string, mx: THREE.Matrix4, far?: string, col?: THREE.Color, aux?: number[]) => c.items.push({ pool, m: mx, far, c: col, aux });
    const near = (s: number, w: number) => Math.min(s - bs, bs + PERIOD - s) < w;
    for (const sd of [1, -1]) {
      const S = sd > 0 ? B.right : B.left;
      for (const l of S.lots) {
        if (l.s < s0 || l.s >= s1) continue;
        const k = l.scale * (1 - sd * P.curvature(l.s) * 15) + 0.004;
        add(`b${l.type}_${l.floors}`, this.at(l.s, sd * (WALK + 0.05), 0.1, this.faceYaw(l.s, sd), k, 1, 1), undefined, l.tint, [l.s - bs, sd, l.seed, 0]);
        if (l.seed > 0.86 && l.floors < 2) add(r() < 0.5 ? 'bb_car' : 'bb_drink', this.at(l.s, sd * (WALK + 4), [19.5, 22.6][l.floors] ?? 20, this.faceYaw(l.s, sd) - 0.75, 0.8));
      }
      for (const t of S.towers) if (t.s >= s0 && t.s < s1) add(`t${t.type}`, this.at(t.s, t.d, -1, -P.heading(t.s) + t.yaw), undefined, new THREE.Color().setScalar(0.85 + r() * 0.25));
      if (S.park) {
        const s = s0 + 4;
        for (let q = 0; q < 9; q++) {
          const ts = s + r() * 34, d = sd * (18.5 + Math.pow(r(), 1.4) * 62);
          if (near(ts, 13)) continue;
          const kind = r() < 0.42 ? 'ash' : r() < 0.6 ? 'oak' : 'pine';
          add(kind + 'N', this.at(ts, d, 0.05, r() * 6.28, 0.95 + r() * 0.55), kind + 'F');
        }
        for (let q = 0; q < 17; q++) {
          const ts = s0 + q * 2.35;
          if (!near(ts, 11.5)) add('bushN', this.at(ts, sd * 15.75, -0.05, r() * 6.28, 0.95 + r() * 0.25, 0.72 + r() * 0.12, 0.95));
        }
        if (m === 3 && r() < 0.75) add(r() < 0.5 ? 'bb_car' : 'bb_drink', this.at(s0 + 20, sd * 25, 0, -P.heading(s0) + (sd > 0 ? -0.5 : 0.5), 1));
      }
      // street trees and furniture along the curb
      for (let q = 0; q < 3; q++) {
        const s = s0 + 6.5 + q * 13.3;
        if (near(s, 15)) continue;
        const kind = (b + (sd > 0 ? 0 : 1)) % 2 ? 'ash' : 'oak';
        if (r() < 0.86) {
          add(kind + 'N', this.at(s, sd * 10.95, 0.12, r() * 6.28, 0.76 + r() * 0.18), kind + 'F');
          add('pit', this.at(s, sd * 10.95, 0.172, 0));
        }
        const f = s + 4 + r() * 3, yaw = this.faceYaw(f, sd), z = r();
        if (near(f, 14)) continue;
        if (z < 0.3) add('bench', this.at(f, sd * 10.7, 0.16, yaw + Math.PI));
        else if (z < 0.5) add('bin', this.at(f, sd * 10.6, 0.16, yaw + r() * 0.4));
        else if (z < 0.6) add('hydrant', this.at(f, sd * 10.4, 0.16, yaw + r()));
        else if (z < 0.76) for (let u = 0; u < 3; u++) add('scooter', this.at(f + u * 1.05, sd * 10.95, 0.16, yaw + 0.25 + r() * 0.1), undefined);
      }
      // parked cars, never in front of the start position
      for (let q = 0; q < 6; q++) {
        const s = bs + Math.floor((s0 - bs) / 6 + q) * 6 + 6;
        if (s < s0 || s >= s1 || near(s, 20) || r() > 0.6 || (b === 0 && sd > 0 && s > 120 && s < 232)) continue;
        if (B.works && sd > 0 && s - bs > 70 && s - bs < 150) continue;
        const type = pick([0, 0, 1, 1, 2, 2, 3, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 9], r());
        const T = this.carTypes[type];
        c.parked.push({ type, s: s + (r() - 0.5) * 0.4, d: sd * (8.52 + (r() - 0.5) * 0.12), dir: sd, color: Math.floor(r() * 1000), hl: T.L / 2, hw: T.W / 2 - 0.12 });
      }
    }
    // lamps every 40 m on alternating sides (matches the light function in the shaders)
    const ls = s0 + 20, lk = c.i % 2 === 0 ? 1 : -1;
    add('lamp', this.at(ls, lk * 10.4, 0.15, this.faceYaw(ls, lk)));
    if (m === 0 && b >= 0)
      for (const sd of [1, -1]) {
        const s = bs + sd * 9.2;
        if (s > 5) add('signal', this.at(s, sd * 10.3, 0.15, this.faceYaw(s, sd)));
      }
    if (m === 2 && B.bus) {
      const s = s0 + 13;
      add((b % 2 ? 'stop_bb_car' : 'stop_bb_drink'), this.at(s, B.bus * 11.7, 0.16, this.faceYaw(s, B.bus)));
    }
    if (B.works && (m === 2 || m === 3)) {
      const off = s0 - bs;
      const loose = (kind: 'cone' | 'drum', o: number, d: number) => {
        if (o < off || o >= off + CH) return;
        const s = bs + o;
        c.loose.push({ kind, s, d, pos: P.pos(s, d, 0, new THREE.Vector3()), rot: new THREE.Euler(0, o, 0), vel: null, spin: 0 });
      };
      for (let q = 0; q < 6; q++) loose('cone', 84 + q * 3, 7.2 - q * 0.62);
      for (let q = 0; q < 6; q++) loose('drum', 103 + q * 6, 3.95);
      for (let q = 0; q < 4; q++) loose('cone', 137 + q * 3, 4.4 + q * 0.9);
      const heavy = (pool: string, o: number, d: number, hw: number) => {
        if (o < off || o >= off + CH) return;
        const s = bs + o;
        add(pool, this.at(s, d, 0, -P.heading(s) + (pool === 'sign' ? Math.PI : 0)));
        c.barriers.push({ s, d, hw, hl: 0.4 });
      };
      heavy('sign', 80, 7.6, 0.5);
      heavy('barrier', 102, 5, 0.9);
      heavy('barrier', 102, 6.85, 0.9);
      heavy('barrier', 118, 6, 0.9);
    }
  }

  /** Streams chunks around the player. Returns true when something changed. */
  update(ps: number, all = false) {
    const c0 = Math.floor(ps / CH);
    let changed = false;
    for (const [i, c] of this.chunks)
      if (i < c0 - this.behind || i > c0 + this.ahead) {
        c.group.visible = false;
        this.free.push(c);
        this.chunks.delete(i);
        changed = true;
      }
    let budget = all ? 99 : 1;
    for (let i = Math.max(0, c0 - this.behind); i <= c0 + this.ahead && budget > 0; i++)
      if (!this.chunks.has(i)) {
        this.build(i);
        budget--;
        changed = true;
      }
    if (changed || all) this.refresh(c0);
    this.path.pos(ps, 0, -0.6, this.base.position);
    return changed;
  }

  private refresh(c0: number) {
    for (const p of Object.values(this.pools)) p.n = 0;
    const order = [...this.chunks.values()].sort((a, b) => Math.abs(a.i - c0) - Math.abs(b.i - c0));
    let open = true;
    for (const c of order) {
      const far = c.i > c0 + 2 || c.i < c0 - 1;
      if (open && Math.abs(c.i - c0) > 3) {
        open = false;
        for (const p of Object.values(this.pools)) p.near = p.n;
      }
      for (const it of c.items) this.pools[far && it.far ? it.far : it.pool]?.add(it.m, it.c, it.aux);
    }
    for (const [k, p] of Object.entries(this.pools)) if (k !== 'cone' && k !== 'drum') p.end();
  }

  /** Cones are simulated, so their instances are written every frame. */
  updateLoose(dt: number) {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1);
    for (const k of ['cone', 'drum']) if (this.pools[k]) this.pools[k].n = 0;
    for (const c of this.chunks.values())
      for (const l of c.loose) {
        if (l.vel) {
          l.vel.y -= 14 * dt;
          l.pos.addScaledVector(l.vel, dt);
          l.rot.x += l.spin * dt;
          l.rot.z += l.spin * 0.6 * dt;
          const floor = this.path.elevation(l.s) - this.path.oy + 0.12;
          if (l.pos.y < floor) {
            l.pos.y = floor;
            l.vel.y = Math.abs(l.vel.y) * 0.35;
            l.vel.x *= 0.7;
            l.vel.z *= 0.7;
            l.spin *= 0.55;
          }
        }
        this.pools[l.kind]?.add(m.compose(l.pos, q.setFromEuler(l.rot), one));
      }
    for (const k of ['cone', 'drum'])
      if (this.pools[k]) {
        this.pools[k].near = 1e6;
        this.pools[k].end();
      }
  }

  /** Floating origin: move everything by the same offset. */
  shift(d: THREE.Vector3) {
    for (const c of this.chunks.values()) {
      c.group.position.sub(d);
      for (const it of c.items) {
        it.m.elements[12] -= d.x;
        it.m.elements[13] -= d.y;
        it.m.elements[14] -= d.z;
      }
      for (const l of c.loose) l.pos.sub(d);
    }
    v1.copy(d);
    this.base.position.sub(d);
  }
  forceRefresh(ps: number) {
    this.refresh(Math.floor(ps / CH));
  }
  reset() {
    for (const [i, c] of this.chunks) {
      c.group.visible = false;
      this.free.push(c);
      this.chunks.delete(i);
    }
  }
}
