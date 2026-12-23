import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import clipsJson from '../assets/hum/clips.json';

/* All models and textures are bundled, so the game runs from a single HTML file. */
const files = import.meta.glob('../assets/**/*.{glb,webp}', {
  query: '?url&inline',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const url = (p: string) => {
  const u = files[`../assets/${p}`];
  if (!u) throw new Error(`Missing asset: ${p}`);
  return u;
};

async function bytes(uri: string): Promise<ArrayBuffer> {
  if (!uri.startsWith('data:')) return (await fetch(uri)).arrayBuffer();
  const bin = atob(uri.slice(uri.indexOf(',') + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export interface CarMeta {
  L: number;
  W: number;
  H: number;
  R: number;
  wheels: [number, number, number][];
  lamps: { f: number[]; r: number[] };
  paint?: number;
}
export interface NpcModel {
  id: string;
  body: THREE.BufferGeometry;
  wheel: THREE.BufferGeometry | null;
  mat: THREE.MeshStandardMaterial;
  meta: CarMeta;
}
export interface Clip {
  dur: number;
  frames: number;
  loop: number;
  speed: number;
  pos: number[];
  rot: Int16Array;
}
export interface TreeModel {
  near: { bark: THREE.BufferGeometry; leaf: THREE.BufferGeometry };
  far: { bark: THREE.BufferGeometry; leaf: THREE.BufferGeometry } | null;
  bark: THREE.Texture;
  leaf: THREE.Texture;
}
export interface PropModel {
  geo: THREE.BufferGeometry;
  mat: THREE.MeshStandardMaterial;
}
export interface Assets {
  tex: Record<string, THREE.Texture>;
  sky: Record<string, THREE.Texture>;
  cars: Record<string, GLTF>;
  npc: NpcModel[];
  people: { name: string; female: boolean; gltf: GLTF }[];
  clips: Record<string, Clip>;
  bones: string[];
  trees: Record<string, TreeModel>;
  props: Record<string, PropModel>;
}

export const NPC_IDS = [
  'g_sedan', 'g_hatchback', 'g_compact', 'g_wagon', 'g_coupe', 'g_minivan', 'g_pickup', 'g_offroad', 'g_suv', 'g_sport',
  'coupe2', 'taxi', 'suv', 'van', 'police', 'bus', 'truck',
];
export const PLAYER_IDS = ['p458', 'r34', 'rx7', 'sl300'];

/** Undo quantisation and move a mesh into the given space. */
export function bake(mesh: THREE.Mesh, m: THREE.Matrix4) {
  const src = mesh.geometry;
  const { position, normal, uv } = src.attributes;
  const n = position.count;
  const P = new Float32Array(n * 3);
  const N = new Float32Array(n * 3);
  const T = new Float32Array(n * 2);
  const v = new THREE.Vector3();
  const nm = new THREE.Matrix3().getNormalMatrix(m);
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(position as THREE.BufferAttribute, i).applyMatrix4(m).toArray(P, i * 3);
    v.fromBufferAttribute(normal as THREE.BufferAttribute, i).applyMatrix3(nm).normalize().toArray(N, i * 3);
    if (uv) {
      T[i * 2] = uv.getX(i);
      T[i * 2 + 1] = uv.getY(i);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(T, 2));
  if (src.index) g.setIndex(new THREE.BufferAttribute(src.index.array.slice() as Uint16Array | Uint32Array, 1));
  return g;
}

const meshOf = (root: THREE.Object3D, name: string) => {
  let hit: THREE.Mesh | null = null;
  const o = root.getObjectByName(name);
  o?.traverse((c) => {
    if (!hit && (c as THREE.Mesh).isMesh) hit = c as THREE.Mesh;
  });
  return hit as THREE.Mesh | null;
};
const meshesOf = (root: THREE.Object3D, name: string) => {
  const out: THREE.Mesh[] = [];
  root.getObjectByName(name)?.traverse((c) => {
    if ((c as THREE.Mesh).isMesh) out.push(c as THREE.Mesh);
  });
  return out;
};

const SRGB_TEX = [
  'f_brick', 'f_paris', 'f_modern', 'f_loft', 'f_office', 'f_stucco', 'bb_car', 'bb_drink', 'skyline',
  'asphalt_c', 'walk_c', 'grass_c', 'plaster_c', 'bricks_c', 't_glass_c', 't_brick_c', 't_stone_c', 't_dark_c', 't_brick_e', 't_stone_e', 't_dark_e',
];
const DATA_TEX = ['asphalt_n', 'walk_n', 'grass_n', 'plaster_n', 'bricks_n'];

export async function loadAssets(onProgress: (p: number, label: string) => void): Promise<Assets> {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const texLoader = new THREE.TextureLoader();
  const A: Assets = { tex: {}, sky: {}, cars: {}, npc: [], people: [], clips: {}, bones: clipsJson.bones, trees: {}, props: {} };

  for (const [k, c] of Object.entries(clipsJson.clips)) {
    const raw = new Uint8Array(await bytes('data:;base64,' + c.rot));
    A.clips[k] = { dur: c.dur, frames: c.frames, loop: c.loop, speed: c.speed, pos: c.pos, rot: new Int16Array(raw.buffer) };
  }

  const glb = async (p: string) => loader.parseAsync(await bytes(url(p)), '');
  const tasks: [string, () => Promise<void>][] = [];

  const texture = (dir: string, name: string, srgb: boolean, into: Record<string, THREE.Texture>) =>
    tasks.push(['Streaming textures', async () => {
      const t = await texLoader.loadAsync(url(`${dir}/${name}.webp`));
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 8;
      into[name] = t;
    }]);
  SRGB_TEX.forEach((n) => texture('env', n, true, A.tex));
  DATA_TEX.forEach((n) => texture('env', n, false, A.tex));
  ['day', 'sunset', 'night', 'rain'].forEach((n) => texture('sky', n, false, A.sky));

  PLAYER_IDS.forEach((id) => tasks.push(['Preparing your garage', async () => void (A.cars[id] = await glb(`cars/${id}.glb`))]));

  NPC_IDS.forEach((id, i) =>
    tasks.push(['Building city traffic', async () => {
      const g = await glb(`cars/${id}.glb`);
      g.scene.updateMatrixWorld(true);
      const meta = g.scene.userData as CarMeta;
      const body = meshOf(g.scene, 'body')!;
      let wheel: THREE.BufferGeometry | null = null;
      const wi = meta.wheels.findIndex((w) => w[0] > 0);
      if (wi >= 0) {
        const w = meshOf(g.scene, `wheel${wi}`)!;
        const [x, y, z] = meta.wheels[wi];
        wheel = bake(w, new THREE.Matrix4().makeTranslation(-x, -y, -z).multiply(w.matrixWorld));
      }
      A.npc[i] = { id, body: bake(body, body.matrixWorld), wheel, mat: body.material as THREE.MeshStandardMaterial, meta };
    }]),
  );

  const people = Object.keys(files).filter((f) => f.includes('/hum/')).map((f) => f.split('/').pop()!.replace('.glb', ''));
  people.forEach((name, i) =>
    tasks.push(['Inviting the locals', async () => {
      A.people[i] = { name, female: name.includes('Female'), gltf: await glb(`hum/${name}.glb`) };
    }]),
  );

  ['ash', 'oak', 'pine', 'bush'].forEach((id) =>
    tasks.push(['Planting trees', async () => {
      const g = await glb(`trees/${id}.glb`);
      g.scene.updateMatrixWorld(true);
      const lod = (n: string) => {
        const ms = meshesOf(g.scene, n);
        if (!ms.length) return null;
        const get = (k: string) => ms.find((m) => (m.material as THREE.Material).name === k)!;
        return { bark: bake(get('bark'), get('bark').matrixWorld), leaf: bake(get('leaf'), get('leaf').matrixWorld), ms };
      };
      const near = lod('near')!;
      const map = (k: string) => (near.ms.find((m) => (m.material as THREE.Material).name === k)!.material as THREE.MeshStandardMaterial).map!;
      A.trees[id] = { near, far: lod('far'), bark: map('bark'), leaf: map('leaf') };
    }]),
  );

  Object.keys(files).filter((f) => f.includes('/props/')).forEach((f) => {
    const id = f.split('/').pop()!.replace('.glb', '');
    tasks.push(['Dressing the street', async () => {
      const g = await glb(`props/${id}.glb`);
      g.scene.updateMatrixWorld(true);
      const m = meshOf(g.scene, 'body')!;
      A.props[id] = { geo: bake(m, m.matrixWorld), mat: m.material as THREE.MeshStandardMaterial };
    }]);
  });

  let done = 0;
  const queue = tasks.slice();
  const worker = async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      onProgress(done / tasks.length, t[0]);
      await t[1]();
      done++;
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  onProgress(1, 'Starting engine');
  return A;
}
