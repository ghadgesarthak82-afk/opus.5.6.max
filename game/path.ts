import type { Vector3 } from 'three';
import { TAU, lerp, smooth } from './util';

/** Distance between two intersections (one city block). */
export const PERIOD = 240;
/** Lane centres, measured from the road centre line. */
export const LANES = [1.9, 5.55];
/** Curb position and outer edge of the sidewalk. */
export const HALF = 9.6;
export const WALK = 15;

/**
 * The endless road centre line. Everything in the game lives in road space:
 * `s` = metres travelled along the road, `d` = metres to the right of the centre line.
 * A movable origin keeps world coordinates small, so precision never degrades.
 */
export class RoadPath {
  private readonly step = 2;
  private xs = [0];
  private zs = [0];
  ox = 0;
  oy = 0;
  oz = 0;

  heading(s: number) {
    const t = smooth(300, 1000, s);
    return t * (0.4 * Math.sin((s * TAU) / 1750 - 1.1) + 0.13 * Math.sin((s * TAU) / 720 + 0.6));
  }
  curvature(s: number) {
    return (this.heading(s + 1) - this.heading(s - 1)) / 2;
  }
  elevation(s: number) {
    const t = smooth(260, 1000, s);
    return t * (4.5 * Math.sin((s * TAU) / 1400) + 1.6 * Math.sin((s * TAU) / 560 + 1));
  }
  slope(s: number) {
    return (this.elevation(s + 1) - this.elevation(s - 1)) / 2;
  }

  private ensure(i: number) {
    while (this.xs.length <= i + 1) {
      const n = this.xs.length;
      const h = this.heading((n - 0.5) * this.step);
      this.xs.push(this.xs[n - 1] + Math.sin(h) * this.step);
      this.zs.push(this.zs[n - 1] - Math.cos(h) * this.step);
    }
  }

  /** Road space -> world space. */
  pos<T extends Vector3>(s: number, d: number, h: number, out: T): T {
    const f = Math.max(0, s) / this.step;
    const i = Math.floor(f);
    this.ensure(i);
    const u = f - i;
    const th = this.heading(s);
    out.set(
      lerp(this.xs[i], this.xs[i + 1], u) + Math.cos(th) * d - this.ox,
      this.elevation(s) + h - this.oy,
      lerp(this.zs[i], this.zs[i + 1], u) + Math.sin(th) * d - this.oz,
    );
    return out;
  }
}
