import * as THREE from 'three';

/** Pixel measurements (1568 px reference) of the photographic facades. */
export interface FacadeDef {
  id: string;
  crop: [number, number, number, number];
  /** pixels per metre */
  ppm: number;
  /** band that can be repeated to add floors: [top, bottom] */
  rep: [number, number];
  cornice: [number, number];
  /** x ranges and y ranges of the windows */
  xs: [number, number][];
  rows: [number, number][];
  shops: [number, number, number, number][];
  /** awning: x0, x1, yTop, yBottom, projection (m) */
  awning?: [number, number, number, number, number];
  side: 'bricks' | 'plaster';
  tint: number;
}

const around = (cs: number[], hw: number) => cs.map((c) => [c - hw, c + hw] as [number, number]);

export const FACADES: FacadeDef[] = [
  {
    id: 'brick', crop: [26, 24, 1122, 1548], ppm: 75, rep: [440, 694], cornice: [150, 0.5],
    xs: around([159, 373, 588, 802, 1015], 49), rows: [[240, 388], [493, 643], [748, 900], [1000, 1150]],
    shops: [[75, 1300, 466, 1475], [522, 1332, 654, 1522], [722, 1285, 842, 1475], [862, 1292, 944, 1480], [952, 1285, 1104, 1475], [720, 1212, 1110, 1268], [250, 1274, 456, 1300]],
    awning: [45, 676, 1212, 1300, 1.15], side: 'bricks', tint: 0xffffff,
  },
  {
    id: 'paris', crop: [36, 6, 1532, 1535], ppm: 71, rep: [518, 753], cornice: [62, 0.55],
    xs: around([162, 370, 577, 784, 991, 1198, 1404], 44), rows: [[112, 262], [357, 500], [598, 742], [860, 1010], [1085, 1200]],
    shops: [[82, 1298, 272, 1468], [420, 1298, 588, 1468], [290, 1340, 404, 1470], [978, 1322, 1142, 1430], [1160, 1338, 1278, 1520], [1298, 1322, 1488, 1430], [84, 1242, 588, 1282], [1162, 1294, 1318, 1320]],
    awning: [940, 1532, 1236, 1320, 1.2], side: 'plaster', tint: 0xe8dcc0,
  },
  {
    id: 'modern', crop: [0, 180, 1568, 1536], ppm: 71, rep: [476, 712], cornice: [282, 0.18],
    xs: [[48, 186], [345, 478], [602, 740], [828, 966], [1102, 1228], [1382, 1525]], rows: [[292, 468], [528, 704], [762, 940], [995, 1172]],
    shops: [[54, 1262, 752, 1522], [818, 1262, 1512, 1522]], side: 'plaster', tint: 0xb9babb,
  },
  {
    id: 'loft', crop: [38, 30, 1530, 1538], ppm: 63, rep: [385, 628], cornice: [168, 0.6],
    xs: around([172, 340, 508, 676, 892, 1060, 1228, 1395], 55), rows: [[232, 380], [470, 615], [712, 855], [952, 1102]],
    shops: [[104, 1250, 300, 1475], [345, 1318, 500, 1505], [543, 1250, 742, 1475], [828, 1250, 1026, 1478], [1072, 1255, 1212, 1510], [1265, 1250, 1462, 1478], [300, 1190, 538, 1228], [1012, 1190, 1285, 1225], [384, 1275, 466, 1310]],
    side: 'bricks', tint: 0xd8d2cc,
  },
  {
    id: 'office', crop: [30, 42, 1538, 1546], ppm: 66, rep: [368, 630], cornice: [112, 0.25],
    xs: [[34, 86], [102, 254], [300, 486], [526, 686], [690, 880], [918, 1074], [1112, 1268], [1280, 1458], [1476, 1536]], rows: [[138, 350], [405, 612], [660, 870], [920, 1122]],
    shops: [[48, 1186, 364, 1530], [432, 1228, 758, 1545], [814, 1186, 1138, 1530], [1200, 1186, 1518, 1530]], side: 'plaster', tint: 0x6d655e,
  },
  {
    id: 'stucco', crop: [0, 48, 1568, 1536], ppm: 74, rep: [388, 640], cornice: [120, 0.75],
    xs: around([231, 508, 784, 1062, 1338], 44), rows: [[210, 316], [448, 560], [697, 815], [957, 1082]],
    shops: [[214, 1302, 406, 1480], [406, 1300, 506, 1520], [1062, 1298, 1352, 1520], [1075, 1252, 1350, 1292], [1415, 1186, 1460, 1262]],
    awning: [125, 562, 1180, 1290, 1.25], side: 'plaster', tint: 0xdc9a6c,
  },
];

export const facadeWidth = (f: FacadeDef) => (f.crop[2] - f.crop[0]) / f.ppm;
export const facadeHeight = (f: FacadeDef, extra: number) => (f.crop[3] - f.crop[1] + extra * (f.rep[1] - f.rep[0])) / f.ppm;
const DEPTH = 15;

/** Builds the mesh: front (material 0) and side walls, roof and roof clutter (material 1). */
export function facadeGeometry(f: FacadeDef, extra: number) {
  const [x0, y0, x1, y1] = f.crop;
  const k = 1 / f.ppm;
  const W = (x1 - x0) * k;
  const X = (x: number) => (x - x0) * k - W / 2;
  const uu = (x: number) => (x - x0) / (x1 - x0);
  const vv = (y: number) => (y1 - y) / (y1 - y0);
  const P: number[] = [], N: number[] = [], T: number[] = [], C: number[] = [];
  const front: number[] = [], rest: number[] = [];
  const quad = (list: number[], p: number[][], n: number[], uv: number[][], c = 1) => {
    const b = P.length / 3;
    p.forEach((q, i) => {
      P.push(...q);
      N.push(...n);
      T.push(...uv[i]);
      const col = new THREE.Color(f.tint).multiplyScalar(c);
      C.push(col.r, col.g, col.b);
    });
    list.push(b, b + 1, b + 2, b, b + 2, b + 3);
  };
  let h = 0;
  const band = (yb: number, yt: number, z = 0) => {
    const t = h + (yb - yt) * k;
    quad(front, [[-W / 2, h, z], [W / 2, h, z], [W / 2, t, z], [-W / 2, t, z]], [0, 0, 1], [[0, vv(yb)], [1, vv(yb)], [1, vv(yt)], [0, vv(yt)]]);
    h = t;
  };
  band(y1, f.rep[0]);
  for (let i = 0; i < extra; i++) band(f.rep[1], f.rep[0]);
  const [cy, out] = f.cornice;
  band(f.rep[0], cy);
  const hc = h;
  band(cy, y0, out);
  const H = h;
  const vc = vv(cy + 4);
  // cornice underside, ends and top
  quad(front, [[-W / 2, hc, 0], [W / 2, hc, 0], [W / 2, hc, out], [-W / 2, hc, out]], [0, -1, 0], [[0, vc], [1, vc], [1, vc], [0, vc]]);
  quad(rest, [[-W / 2, H, out], [W / 2, H, out], [W / 2, H, -0.4], [-W / 2, H, -0.4]], [0, 1, 0], [[0, 0], [W / 3, 0], [W / 3, 0.2], [0, 0.2]], 0.7);
  for (const s of [-1, 1]) {
    const a = [[(s * W) / 2, hc, s > 0 ? out : 0], [(s * W) / 2, hc, s > 0 ? 0 : out], [(s * W) / 2, H, s > 0 ? 0 : out], [(s * W) / 2, H, s > 0 ? out : 0]];
    quad(front, a, [s, 0, 0], [[0.02, vc], [0.05, vc], [0.05, vv(y0 + 3)], [0.02, vv(y0 + 3)]]);
  }
  if (f.awning) {
    const [a0, a1, at, ab, o] = f.awning;
    const yt = (y1 - at) * k + 0.05, yb = (y1 - ab) * k + 0.18;
    const L = Math.hypot(o, yt - yb);
    quad(front, [[X(a0), yb, o], [X(a1), yb, o], [X(a1), yt, 0.03], [X(a0), yt, 0.03]], [0, o / L, (yt - yb) / L], [[uu(a0), vv(ab)], [uu(a1), vv(ab)], [uu(a1), vv(at)], [uu(a0), vv(at)]]);
    // underside so the awning is solid from below
    quad(front, [[X(a0), yt - 0.02, 0.03], [X(a1), yt - 0.02, 0.03], [X(a1), yb - 0.02, o], [X(a0), yb - 0.02, o]], [0, -1, 0], [[uu(a0 + 20), vv(at + 12)], [uu(a1 - 20), vv(at + 12)], [uu(a1 - 20), vv(at + 20)], [uu(a0 + 20), vv(at + 20)]]);
  }
  // side walls, back and roof
  const S = f.side === 'bricks' ? 2.4 : 5;
  for (const s of [-1, 1]) {
    // windows continue around the corner: repeat the upper-floor band
    const z0 = s > 0 ? 0 : -DEPTH, z1 = s > 0 ? -DEPTH : 0, x = (s * W) / 2;
    const floors = Math.max(2, Math.round(H / ((f.rep[1] - f.rep[0]) * k))), fh = H / floors, du = Math.min(1, DEPTH / W);
    const [ua, ub] = s > 0 ? [0, du] : [1 - du, 1];
    for (let j = 0; j < floors; j++)
      quad(front, [[x, j * fh, z0], [x, j * fh, z1], [x, (j + 1) * fh, z1], [x, (j + 1) * fh, z0]], [s, 0, 0], [[ua, vv(f.rep[1])], [ub, vv(f.rep[1])], [ub, vv(f.rep[0])], [ua, vv(f.rep[0])]]);
  }
  quad(rest, [[W / 2, -1, -DEPTH], [-W / 2, -1, -DEPTH], [-W / 2, H, -DEPTH], [W / 2, H, -DEPTH]], [0, 0, -1], [[0, 0], [W / S, 0], [W / S, H / S], [0, H / S]], 0.7);
  quad(rest, [[-W / 2, H - 0.7, 0], [W / 2, H - 0.7, 0], [W / 2, H - 0.7, -DEPTH], [-W / 2, H - 0.7, -DEPTH]], [0, 1, 0], [[0, 0], [W / 6, 0], [W / 6, DEPTH / 6], [0, DEPTH / 6]], 0.38);
  const box = (bx: number, bz: number, w: number, d: number, hh: number, c: number) => {
    const y = H - 0.7;
    const l = bx - w / 2, r = bx + w / 2, fz = bz + d / 2, b = bz - d / 2, t = y + hh;
    const uv = [[0, 0], [w / 3, 0], [w / 3, hh / 3], [0, hh / 3]];
    quad(rest, [[l, y, fz], [r, y, fz], [r, t, fz], [l, t, fz]], [0, 0, 1], uv, c);
    quad(rest, [[r, y, fz], [r, y, b], [r, t, b], [r, t, fz]], [1, 0, 0], uv, c * 0.9);
    quad(rest, [[l, y, b], [l, y, fz], [l, t, fz], [l, t, b]], [-1, 0, 0], uv, c * 0.9);
    quad(rest, [[l, t, fz], [r, t, fz], [r, t, b], [l, t, b]], [0, 1, 0], uv, c * 0.8);
  };
  box(-W * 0.22, -6, 4.2, 3.6, 3.1, 0.72);
  box(W * 0.2, -4.4, 1.8, 1.4, 1.5, 0.95);
  box(W * 0.3, -7.5, 2.4, 1.6, 1.4, 0.9);
  box(W * 0.02, -9.5, 1.1, 1.1, 2.2, 0.8);

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(T, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  g.setIndex([...front, ...rest]);
  g.addGroup(0, front.length, 0);
  g.addGroup(front.length, rest.length, 1);
  return g;
}

const paintRects = (g: CanvasRenderingContext2D, f: FacadeDef, w: number, h: number, win: (i: number, j: number) => string | null, shop: string | null) => {
  const [x0, y0, x1, y1] = f.crop;
  const sx = w / (x1 - x0), sy = h / (y1 - y0);
  f.rows.forEach(([a, b], j) =>
    f.xs.forEach(([l, r], i) => {
      const c = win(i, j);
      if (!c) return;
      g.fillStyle = c;
      g.fillRect((l - x0) * sx, (a - y0) * sy, (r - l) * sx, (b - a) * sy);
    }),
  );
  if (shop) {
    g.fillStyle = shop;
    f.shops.forEach(([l, t, r, b]) => g.fillRect((l - x0) * sx, (t - y0) * sy, (r - l) * sx, (b - t) * sy));
  }
};

/** G = upper windows, B = shop fronts and signs. */
export function facadeMask(f: FacadeDef) {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, 512, 512);
  paintRects(g, f, 512, 512, () => '#0f0', '#00f');
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 4;
  return t;
}

/** Panorama of the street used for sliding reflections on car paint and glass. */
export function reflectionStrip(tex: Record<string, THREE.Texture>, night: number) {
  const c = document.createElement('canvas');
  c.width = 2048;
  c.height = 256;
  const g = c.getContext('2d')!;
  const order = [1, 0, 3, 2, 5, 4, 0, 1, 3, 5, 2];
  let x = 0;
  for (let n = 0; x < 2048; n++) {
    const f = FACADES[order[n % order.length]];
    const w = facadeWidth(f) * 8.53, h = facadeHeight(f, 0) * 8;
    g.drawImage(tex['f_' + f.id].image as CanvasImageSource, x, 256 - h, w, h);
    if (night > 0.02) {
      g.save();
      g.beginPath();
      g.rect(x, 256 - h, w, h);
      g.clip();
      g.fillStyle = `rgba(4,5,9,${0.93 * night})`;
      g.fillRect(x, 256 - h, w, h);
      g.translate(x, 256 - h);
      paintRects(g, f, w, h, (i, j) => (Math.sin(i * 12.9 + j * 78.2 + n * 3.7) > 0.1 ? `rgba(255,190,110,${night})` : null), null);
      const iw = (tex['f_' + f.id].image as HTMLImageElement).width, ih = (tex['f_' + f.id].image as HTMLImageElement).height;
      const [x0, y0, x1, y1] = f.crop;
      for (const [l, t, r, b] of f.shops) {
        const u = (l - x0) / (x1 - x0), v = (t - y0) / (y1 - y0), du = (r - l) / (x1 - x0), dv = (b - t) / (y1 - y0);
        g.drawImage(tex['f_' + f.id].image as CanvasImageSource, u * iw, v * ih, du * iw, dv * ih, u * w, v * h, du * w, dv * h);
      }
      g.restore();
    }
    x += w + (n % 3 === 2 ? 26 : 0);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
