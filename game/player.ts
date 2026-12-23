import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { bake, type Assets, type CarMeta } from './assets';
import { HALF, RoadPath } from './path';
import { streetPatch } from './materials';
import type { Mocap } from './people';
import type { RoadUser, Traffic } from './traffic';
import { clamp, damp, lerp } from './util';

export interface CarSpec {
  id: string;
  name: string;
  tag: string;
  power: string;
  sprint: string;
  /** km/h */
  top: number;
  /** m/s² off the line */
  acc: number;
  grip: number;
  cyl: number;
  redline: number;
  tone: number;
  paint: number;
  metal: number;
  front: [number, number, number];
  rear: [number, number, number];
  /** hip position of the driver and centre of the steering wheel, car space */
  seat: [number, number, number];
  wheel: [number, number, number];
  hood: [number, number];
}

export const CAR_SPECS: CarSpec[] = [
  {
    id: 'p458', name: '458 Spider', tag: 'Mid-engine V8 roadster', power: '570 hp', sprint: '3.4 s', top: 320, acc: 9.6, grip: 1.05, cyl: 8, redline: 9000, tone: 1.1, paint: 0xb0060c, metal: 0.25,
    front: [0.71, 0.65, -1.83], rear: [0.72, 0.79, 2.06], seat: [-0.36, 0.36, 0.2], wheel: [-0.37, 0.72, -0.32], hood: [1.12, -0.72],
  },
  {
    id: 'r34', name: 'Skyline R34 GT-R', tag: 'Twin-turbo all-wheel-drive coupe', power: '330 hp', sprint: '4.7 s', top: 265, acc: 8.2, grip: 1.12, cyl: 6, redline: 8000, tone: 0.92, paint: 0x0a2f9c, metal: 0.45,
    front: [0.63, 0.66, -2.16], rear: [0.55, 0.83, 2.22], seat: [0.36, 0.44, 0.3], wheel: [0.36, 0.84, -0.3], hood: [1.24, -0.75],
  },
  {
    id: 'rx7', name: 'RX-7 FD', tag: 'Lightweight rotary coupe', power: '280 hp', sprint: '5.0 s', top: 250, acc: 7.8, grip: 1.16, cyl: 4, redline: 8500, tone: 1.02, paint: 0xe0a100, metal: 0.3,
    front: [0.6, 0.57, -1.98], rear: [0.56, 0.74, 2.06], seat: [0.35, 0.4, 0.28], wheel: [0.35, 0.78, -0.28], hood: [1.16, -0.7],
  },
  {
    id: 'sl300', name: '300 SL Gullwing', tag: 'Straight-six classic from 1954', power: '215 hp', sprint: '8.8 s', top: 235, acc: 6.6, grip: 0.96, cyl: 6, redline: 6600, tone: 0.8, paint: 0xa9adb0, metal: 0.75,
    front: [0.66, 0.66, -2.02], rear: [0.62, 0.68, 2.06], seat: [-0.34, 0.42, 0.52], wheel: [-0.34, 0.8, -0.04], hood: [1.18, -0.6],
  },
];

export const PAINT_SWATCHES: { name: string; hex: number; metal: number }[] = [
  { name: 'Racing red', hex: 0xb0060c, metal: 0.25 },
  { name: 'Deep blue', hex: 0x0a2f9c, metal: 0.45 },
  { name: 'Signal yellow', hex: 0xe0a100, metal: 0.3 },
  { name: 'Pearl white', hex: 0xe9e9e6, metal: 0.12 },
  { name: 'Silver', hex: 0xa9adb0, metal: 0.75 },
  { name: 'Graphite', hex: 0x2a2d31, metal: 0.6 },
  { name: 'Black', hex: 0x050506, metal: 0.2 },
  { name: 'British green', hex: 0x0c3524, metal: 0.4 },
  { name: 'Burnt orange', hex: 0xc2410c, metal: 0.3 },
];

export interface Controls {
  steer: number;
  throttle: number;
  brake: number;
  boost: boolean;
}

/** Strong reflections stay visible on otherwise transparent glass. */
function glassPatch(m: THREE.MeshPhysicalMaterial) {
  streetPatch(m);
  const base = m.onBeforeCompile;
  m.onBeforeCompile = (sh, r) => {
    base.call(m, sh, r);
    sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', '#include <opaque_fragment>\n gl_FragColor.a=clamp(max(diffuseColor.a,dot(totalSpecular,vec3(.55))),0.,1.);');
  };
  m.customProgramCacheKey = () => 'glass';
  return m;
}

interface Rig {
  root: THREE.Group;
  body: THREE.Group;
  pivots: { g: THREE.Group; spin: THREE.Group; front: boolean; R: number }[];
  paint: THREE.MeshPhysicalMaterial;
  tail: THREE.MeshStandardMaterial | null;
  tailTex: THREE.MeshStandardMaterial[];
  meta: CarMeta;
  glass: THREE.MeshPhysicalMaterial;
  head: THREE.Bone;
  eye: [number, number, number];
}

const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), t = new THREE.Vector3(), dirV = new THREE.Vector3(), pole = new THREE.Vector3();
const q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), q3 = new THREE.Quaternion();
function aim(bone: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3) {
  q1.setFromUnitVectors(from.normalize(), to.normalize());
  bone.getWorldQuaternion(q2);
  bone.parent!.getWorldQuaternion(q3).invert();
  bone.quaternion.copy(q3.multiply(q1.multiply(q2)));
  bone.updateMatrixWorld(true);
}
/** Two-bone inverse kinematics, used once to seat the driver. */
function reach(up: THREE.Object3D, low: THREE.Object3D, end: THREE.Object3D, target: THREE.Vector3, bend: THREE.Vector3) {
  up.getWorldPosition(a);
  low.getWorldPosition(b);
  end.getWorldPosition(c);
  const la = a.distanceTo(b), lb = b.distanceTo(c);
  dirV.copy(target).sub(a);
  const dist = clamp(dirV.length(), 0.08, la + lb - 0.006);
  dirV.normalize();
  const ca = clamp((la * la + dist * dist - lb * lb) / (2 * la * dist), -1, 1);
  pole.copy(bend).addScaledVector(dirV, -bend.dot(dirV)).normalize();
  t.copy(dirV).multiplyScalar(la * ca).addScaledVector(pole, la * Math.sqrt(1 - ca * ca));
  aim(up, b.clone().sub(a), t.clone());
  low.getWorldPosition(b);
  end.getWorldPosition(c);
  aim(low, c.clone().sub(b), target.clone().sub(b));
}

export class Player implements RoadUser {
  s = 172;
  d = 8.4;
  v = 0;
  hl = 2.2;
  hw = 0.94;
  yaw = 0;
  vlat = 0;
  steer = 0;
  acc = 0;
  gear = 1;
  rpm = 0.12;
  nitro = 1;
  boosting = false;
  braking = 0;
  shift = 0;
  /** extra yaw while spinning out after a crash */
  spinOut = 0;
  spinRate = 0;
  scrape = 0;
  spec = CAR_SPECS[0];
  readonly root = new THREE.Group();
  readonly matrix = new THREE.Matrix4();
  readonly head = new THREE.SpotLight(0xfff0d8, 0, 95, 0.52, 0.85, 1.35);
  private rigs = new Map<string, Rig>();
  private rig!: Rig;
  private roll = 0;
  private pitch = 0;
  private dist = 0;
  private bump = 0;

  constructor(scene: THREE.Scene, private path: RoadPath, private A: Assets, private mocap: Mocap) {
    scene.add(this.root);
    this.head.position.set(0, 0.78, -1.9);
    this.head.target.position.set(0, -0.35, -32);
    this.head.castShadow = false;
    this.root.add(this.head, this.head.target);
    this.select(0);
  }

  select(i: number) {
    this.spec = CAR_SPECS[i];
    if (!this.rigs.has(this.spec.id)) this.rigs.set(this.spec.id, this.build(this.spec));
    if (this.rig) this.root.remove(this.rig.root);
    this.rig = this.rigs.get(this.spec.id)!;
    this.root.add(this.rig.root);
    this.hl = this.rig.meta.L / 2;
    this.hw = 0.9;
  }
  /** driver's eye point in car space */
  get eye() {
    return this.rig.eye;
  }
  paint(hex: number, metal: number) {
    this.rig.paint.color.setHex(hex);
    this.rig.paint.metalness = metal;
    this.rig.paint.roughness = lerp(0.42, 0.3, metal);
  }

  private build(spec: CarSpec): Rig {
    const g = this.A.cars[spec.id];
    g.scene.updateMatrixWorld(true);
    const meta = g.scene.userData as CarMeta;
    const root = new THREE.Group(), body = new THREE.Group();
    root.add(body);
    const paint = streetPatch(new THREE.MeshPhysicalMaterial({ color: spec.paint, metalness: spec.metal, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.025, envMapIntensity: 1.1 }));
    const glass = glassPatch(new THREE.MeshPhysicalMaterial({ color: 0x0a0f12, roughness: 0.03, metalness: 0, transparent: true, opacity: 0.44, depthWrite: false, envMapIntensity: 1.2, side: THREE.DoubleSide }));
    const lens = glassPatch(new THREE.MeshPhysicalMaterial({ color: 0xdfe8ee, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.22, depthWrite: false, envMapIntensity: 1.3 }));
    let tail: THREE.MeshStandardMaterial | null = null;
    const tailTex: THREE.MeshStandardMaterial[] = [];
    const cache = new Map<string, THREE.Material>();
    const material = (src: THREE.MeshStandardMaterial) => {
      const k = src.name;
      if (k === 'paint') return paint;
      if (k === 'glass') return glass;
      if (k === 'lens') return lens;
      if (cache.has(k)) return cache.get(k)!;
      if (k === 'tail') {
        tail = streetPatch(new THREE.MeshStandardMaterial({ color: 0x6b0404, roughness: 0.12, metalness: 0.1, emissive: 0xff1206, emissiveIntensity: 0.1 }));
        cache.set(k, tail);
        return tail;
      }
      streetPatch(src);
      if (src.emissiveMap) tailTex.push(src);
      cache.set(k, src);
      return src;
    };
    const attach = (from: THREE.Object3D | undefined, to: THREE.Object3D, m: THREE.Matrix4) =>
      from?.traverse((o) => {
        const src = o as THREE.Mesh;
        if (!src.isMesh) return;
        const mat = material(src.material as THREE.MeshStandardMaterial);
        const mesh = new THREE.Mesh(bake(src, m.clone().multiply(src.matrixWorld)), mat);
        const see = mat === glass || mat === lens;
        mesh.castShadow = !see;
        mesh.receiveShadow = !see;
        mesh.renderOrder = see ? 3 : 0;
        to.add(mesh);
      });
    attach(g.scene.getObjectByName('body'), body, new THREE.Matrix4());
    const pivots: Rig['pivots'] = [];
    for (const name of ['wfR', 'wfL', 'wrR', 'wrL']) {
      const front = name[1] === 'f', right = name[2] === 'R';
      const w = meta.wheels.find((k) => k[2] < 0 === front && k[0] > 0 === right);
      if (!w) continue;
      const p = new THREE.Group(), spin = new THREE.Group();
      p.position.set(...w);
      p.add(spin);
      attach(g.scene.getObjectByName(name), spin, new THREE.Matrix4().makeTranslation(-w[0], -w[1], -w[2]));
      root.add(p);
      pivots.push({ g: p, spin, front, R: meta.R });
    }
    const { group, head, eye } = this.driver(spec);
    body.add(group);
    return { root, body, pivots, paint, tail, tailTex, meta, glass, head, eye };
  }

  /** A real person behind the wheel. */
  private driver(spec: CarSpec) {
    const src = this.A.people.find((p) => p.name === 'Male_Adult_12') ?? this.A.people[0];
    const seat = new THREE.Group();
    seat.position.set(...spec.seat);
    seat.rotation.set(-0.3, Math.PI, 0, 'YXZ');
    const h = cloneSkinned(src.gltf.scene);
    h.scale.setScalar(0.94);
    h.position.y = -0.56;
    seat.add(h);
    let mesh!: THREE.SkinnedMesh;
    h.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh;
    });
    const m = (mesh.material as THREE.MeshStandardMaterial).clone();
    m.side = THREE.FrontSide;
    mesh.material = streetPatch(m);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    const bones = this.A.bones.map((n) => h.getObjectByName(n.replace(/ /g, '_')) as THREE.Bone);
    this.mocap.pose(bones, 'msit', 0.4);
    const bone = (n: string) => bones[this.A.bones.indexOf(n)];
    const holder = new THREE.Group();
    holder.add(seat);
    holder.updateMatrixWorld(true);
    const [wx, wy, wz] = spec.wheel;
    // the avatar looks towards -Z here, so its left hand is on the car's left side
    for (const [k, sd] of [['L', -1], ['R', 1]] as const) {
      reach(bone(`Bip01 ${k} UpperArm`), bone(`Bip01 ${k} Forearm`), bone(`Bip01 ${k} Hand`), new THREE.Vector3(wx + sd * 0.17, wy + 0.02, wz + 0.09), new THREE.Vector3(sd * 0.7, -1, 0.35));
      reach(bone(`Bip01 ${k} Thigh`), bone(`Bip01 ${k} Calf`), bone(`Bip01 ${k} Foot`), new THREE.Vector3(spec.seat[0] + sd * 0.12, 0.24, spec.seat[2] - 0.86), new THREE.Vector3(sd * 0.15, 1, 0));
    }
    const head = bone('Bip01 Head');
    const e = head.getWorldPosition(new THREE.Vector3());
    return { group: holder, head, eye: [e.x, e.y + 0.09, e.z - 0.09] as [number, number, number] };
  }

  reset(s: number, d: number) {
    Object.assign(this, { s, d, v: 0, yaw: 0, vlat: 0, steer: 0, acc: 0, gear: 1, rpm: 0.12, nitro: 1, boosting: false, braking: 0, spinOut: 0, spinRate: 0, scrape: 0 });
  }

  update(dt: number, k: Controls, wet: number) {
    const S = this.spec, vmax = S.top / 3.6;
    this.boosting = k.boost && this.nitro > 0.02 && k.throttle > 0;
    this.nitro = clamp(this.nitro + (this.boosting ? -0.24 : 0.035) * dt, 0, 1);
    const tops = [0.15, 0.26, 0.39, 0.53, 0.68, 0.84, 1.06];
    const gv = tops[this.gear - 1] * vmax;
    this.shift = Math.max(0, this.shift - dt);
    let rpm = clamp(this.v / gv, 0, 1.02);
    if (rpm > 0.96 && this.gear < 7 && k.throttle > 0) {
      this.gear++;
      this.shift = 0.16;
    } else if (this.gear > 1 && this.v < tops[this.gear - 2] * vmax * 0.72) {
      this.gear--;
      this.shift = 0.08;
    }
    rpm = clamp(this.v / (tops[this.gear - 1] * vmax), 0, 1.02);
    const launch = this.v < 5 ? k.throttle * 0.35 : 0;
    this.rpm = damp(this.rpm, Math.max(0.12 + launch, rpm), this.shift > 0 ? 9 : 14, dt);

    const lim = vmax * (this.boosting ? 1.1 : 1);
    let acc = k.throttle * S.acc * (this.boosting ? 1.55 : 1) * Math.max(0, 1 - Math.pow(this.v / lim, 2.1)) * (this.shift > 0 ? 0.35 : 1);
    if (this.v > lim) acc = -2.5;
    acc -= (k.throttle > 0 ? 0 : 0.9) + 0.00022 * this.v * this.v;
    if (k.brake > 0) acc -= k.brake * lerp(14.5, 9.5, wet);
    acc -= this.scrape * 6;
    this.acc = damp(this.acc, acc, 10, dt);
    this.v = Math.max(0, this.v + acc * dt);
    this.braking = damp(this.braking, k.brake > 0 ? 1 : 0, 16, dt);

    this.steer = damp(this.steer, k.steer, k.steer === 0 ? 7.5 : 5.2, dt);
    const grip = S.grip * lerp(1, 0.86, wet);
    const want = this.steer * Math.min(1 + this.v * 0.24, 9.4) * grip * clamp(this.v / 7, 0, 1);
    const before = this.vlat;
    this.vlat = damp(this.vlat, want, 7.5 * grip, dt);
    this.d += this.vlat * dt;
    this.s += this.v * Math.cos(this.yaw) * dt;
    this.yaw = damp(this.yaw, Math.atan2(this.vlat, Math.max(this.v, 4)) * 1.15, 12, dt);
    this.scrape = 0;
    const edge = HALF - this.hw - 0.1;
    let curb = 0;
    if (Math.abs(this.d) > edge) {
      curb = Math.abs(this.vlat);
      this.d = clamp(this.d, -edge, edge);
      this.vlat *= -0.12;
      if (this.v > 6) this.scrape = 0.5;
    }
    const latAcc = (this.vlat - before) / Math.max(dt, 1e-3) + this.v * this.v * this.path.curvature(this.s);
    this.roll = damp(this.roll, clamp(latAcc * 0.0036, -0.055, 0.055), 7, dt);
    this.pitch = damp(this.pitch, clamp(this.acc * 0.0026, -0.034, 0.022), 7, dt);
    this.dist += this.v * dt;
    this.bump = Math.sin(this.dist * 0.83) * 0.0022 + Math.sin(this.dist * 2.17) * 0.0014;
    return curb;
  }

  /** Free spin after a heavy crash. */
  coast(dt: number) {
    this.v = Math.max(0, this.v - 13 * dt);
    this.s += this.v * dt;
    this.d = clamp(this.d + this.vlat * dt, -8.5, 8.5);
    this.vlat *= Math.exp(-1.6 * dt);
    this.spinOut += this.spinRate * dt;
    this.spinRate *= Math.exp(-1.5 * dt);
    this.rpm = damp(this.rpm, 0.05, 3, dt);
    this.roll = damp(this.roll, 0, 3, dt);
    this.pitch = damp(this.pitch, 0, 5, dt);
    this.dist += this.v * dt;
  }

  /** Writes transforms, lights and contact shadow. */
  draw(tr: Traffic, night: number, cam: THREE.Vector3, view: number) {
    const close = view >= 2;
    tr.matrix(this.s, this.d, 1, this.yaw + this.spinOut, this.matrix);
    this.root.matrixAutoUpdate = true;
    this.matrix.decompose(this.root.position, this.root.quaternion, this.root.scale);
    const r = this.rig;
    // first person: look through clean glass and leave out our own head
    r.head.scale.setScalar(view === 2 ? 0.001 : 1);
    r.glass.opacity = view === 2 ? 0.05 : 0.44;
    r.body.rotation.set(this.pitch, 0, this.roll);
    r.body.position.y = this.bump * clamp(this.v / 20, 0, 1);
    for (const w of r.pivots) {
      if (w.front) w.g.rotation.y = -this.steer * lerp(0.42, 0.07, clamp(this.v / 50, 0, 1)) - this.path.curvature(this.s) * 2.6;
      w.spin.rotation.x = -this.dist / w.R;
    }
    tr.shadow(this.matrix, r.meta.L, 1.95);
    const S = this.spec;
    const glow = night * 0.75 + this.braking * 3.6;
    if (r.tail) r.tail.emissiveIntensity = 0.08 + night * 0.9 + this.braking * 3.2;
    for (const m of r.tailTex) m.emissiveIntensity = 0.25 + night * 1.6 + this.braking * 4;
    this.head.intensity = night > 0.3 ? 420 * night : 0;
    const p = new THREE.Vector3();
    const e = this.matrix.elements;
    p.setFromMatrixPosition(this.matrix);
    const toCam = cam.clone().sub(p);
    const facing = (-e[8] * toCam.x - e[10] * toCam.z) / Math.max(1, toCam.length());
    for (const sd of [-1, 1]) {
      if (facing < 0.2 && glow > 0.05 && !close) tr.flare(p.set(sd * S.rear[0], S.rear[1], S.rear[2]).applyMatrix4(this.matrix), 0.4 + this.braking * 0.16, glow, glow * 0.045, glow * 0.03, S.rear[1]);
      if (facing > 0.1 && night > 0.2) tr.flare(p.set(sd * S.front[0], S.front[1], S.front[2]).applyMatrix4(this.matrix), 0.75, 2.4 * night, 2.2 * night, 1.9 * night, S.front[1]);
      if (this.boosting && !close) {
        const f = 0.75 + Math.random() * 0.5;
        tr.flare(p.set(sd * 0.32, 0.36, r.meta.L / 2 + 0.12).applyMatrix4(this.matrix), 0.55 * f, 0.7 * f, 1.0 * f, 3.4 * f, 0.36, 0.7);
        tr.flare(p.set(sd * 0.32, 0.36, r.meta.L / 2 + 0.38).applyMatrix4(this.matrix), 0.42 * f, 2.6 * f, 1.0 * f, 0.35 * f, 0.36, 0.4);
      }
    }
  }
}
