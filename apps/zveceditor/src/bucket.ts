import type { ScreenPoint } from "@eurekanvas/engine";

/**
 * The bucket on the screen: the zone around a point, found on the pixels as they are drawn, its contours traced
 * along the edges of its pixels, then smoothed to half a pixel.
 */

/** Pixels, as a canvas gives them: 4 bytes a pixel (red, green, blue, alpha), row after row. */
export interface Raster {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray | Uint8Array;
  /** Screen pixels (CSS pixels) per pixel of the raster: `1 / devicePixelRatio`, usually. */
  readonly scale: number;
}

/** The widest gap the bucket can close, in screen pixels. */
export const BUCKET_MAX_GAP = 32;
export const BUCKET_DEFAULT_GAP = 4;
/** The colour tolerance moves by this step, between 0 and 1. */
export const BUCKET_COLOUR_STEP = 0.05;
export const BUCKET_DEFAULT_COLOUR = 0.1;

/** How far from the pixel edges the smoothed contour may go, in screen pixels. */
const SMOOTHING_PIXELS = 0.5;

/** A zone found by the bucket. */
export interface BucketZone {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  /** 1 for each pixel of the raster in the zone. */
  readonly mask: Uint8Array;
  /** 1 for each pixel of the raster too far from the colour of the click: the borders. */
  readonly border: Uint8Array;
  /** How far from the borders, in pixels of the raster, the gaps were closed: half the width of the widest one. */
  readonly reach: number;
  /** Its contours, closed, in screen pixels: even-odd, a contour inside another is a hole. */
  readonly contours: readonly (readonly ScreenPoint[])[];
  /** It reaches the edge of the raster: it may go on beyond the screen. */
  readonly cut: boolean;
}

/** Whether a screen point is in the zone. */
export function inZone(zone: BucketZone, p: ScreenPoint): boolean {
  const [x, y] = [Math.floor(p.x / zone.scale), Math.floor(p.y / zone.scale)];
  return x >= 0 && y >= 0 && x < zone.width && y < zone.height && zone.mask[y * zone.width + x] === 1;
}

/**
 * The zone around `at` (screen pixels): the pixels of about the same colour as the one under `at` (no channel further
 * than `colour`, from 0 to 1, of its range), reached from it without crossing the others, the borders, nor a gap
 * between borders about `gap` screen pixels wide or less (from the middles of the pixels: an odd width closes one pixel
 * more too). Closing a gap takes the zone back to the borders near it, except
 * across the gap, where it stops about in its middle. `null` when `at` is off the raster.
 */
export function bucketZone(raster: Raster, at: ScreenPoint, gap: number, colour: number): BucketZone | null {
  const { width, height, data, scale } = raster;
  const [sx, sy] = [Math.floor(at.x / scale), Math.floor(at.y / scale)];
  if (!(sx >= 0 && sy >= 0 && sx < width && sy < height)) return null;
  const seed = sy * width + sx;
  const reference = [0, 1, 2, 3].map((c) => data[seed * 4 + c] as number);
  return tileZone(raster, [seed], reference, gap, colour, { x0: 0, y0: 0, x1: width, y1: height }, null).zone;
}

/** A rectangle of the pixels of a raster: from `(x0, y0)` included to `(x1, y1)` excluded. */
export interface PixelRect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** A zone found in a part of a raster, for a zone that goes on beyond it (see `tileZone`). */
export interface TileZone {
  /** The zone in the core of the raster, as a zone of a raster of the size of the core. */
  readonly zone: BucketZone;
  /** Whether it closes the gaps: decided at its first seed, then the same for all its parts. */
  readonly closing: boolean;
  /** The pixels of the raster just outside the core (one pixel away) where the zone goes on, as indices. */
  readonly beyond: readonly number[];
  /** The pixels of the raster on the edge of the core that it reaches from its seeds, as indices. */
  readonly rim: readonly number[];
}

/**
 * The zone as `bucketZone` finds it, but from several pixels (`seeds`, indices in the raster), of the colour
 * `reference` (its 4 channels), and cut to the `core` of the raster: around it, the raster is a margin where the zone is
 * found too, as the neighbours of the core see it, so that they close the gaps in the same way. It closes the gaps or
 * not as `closing` says (`null`: as `bucketZone`, unless its first seed is too close to a border); a seed it cannot
 * start from (a border, or too close to one when it closes the gaps) is left out.
 */
export function tileZone(
  raster: Raster,
  seeds: readonly number[],
  reference: readonly number[],
  gap: number,
  colour: number,
  core: PixelRect,
  closing: boolean | null,
): TileZone {
  const { width, height, data, scale } = raster;
  const size = width * height;
  const limit = Math.round(Math.max(0, Math.min(1, colour)) * 255);
  const border = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    const at4 = i * 4;
    for (let c = 0; c < 4; c++) {
      if (Math.abs((data[at4 + c] as number) - (reference[c] as number)) > limit) {
        border[i] = 1;
        break;
      }
    }
  }
  const inside = seeds.filter((i) => i >= 0 && i < size);
  // a gap of `g` pixels between borders has its middle pixel at (g + 1) / 2 from them
  const reach = (Math.max(0, gap) / scale + 1) / 2;
  let mask: Uint8Array;
  let flooded: Uint8Array;
  let closes = closing ?? reach >= 1;
  if (reach < 1) closes = false;
  if (!closes) {
    flooded = flood(width, height, inside, border);
    mask = flooded;
  } else {
    const distances = squaredDistances(width, height, border);
    const blocked = new Uint8Array(size);
    for (let i = 0; i < size; i++) if ((distances[i] as number) <= reach * reach) blocked[i] = 1;
    if (closing === null && inside.length > 0 && blocked[inside[0] as number] === 1) {
      // too close to a border for the gaps to be closed around it
      closes = false;
      flooded = flood(width, height, inside, border);
      mask = flooded;
    } else {
      flooded = flood(width, height, inside, blocked);
      mask = flooded.slice();
      growInto(width, height, mask, border, blocked, Math.ceil(reach));
    }
  }
  const { x0, y0, x1, y1 } = core;
  const [w, h] = [x1 - x0, y1 - y0];
  const whole = x0 === 0 && y0 === 0 && w === width && h === height;
  const [cropped, croppedBorder] = whole ? [mask, border] : [new Uint8Array(w * h), new Uint8Array(w * h)];
  if (!whole) {
    for (let y = 0; y < h; y++) {
      cropped.set(mask.subarray((y0 + y) * width + x0, (y0 + y) * width + x1), y * w);
      croppedBorder.set(border.subarray((y0 + y) * width + x0, (y0 + y) * width + x1), y * w);
    }
  }
  let cut = false;
  for (let x = 0; x < w && !cut; x++) cut = cropped[x] === 1 || cropped[(h - 1) * w + x] === 1;
  for (let y = 0; y < h && !cut; y++) cut = cropped[y * w] === 1 || cropped[y * w + w - 1] === 1;
  const contours = traceContours(w, h, cropped)
    .map((loop) => simplified(loop, SMOOTHING_PIXELS / scale).map((p) => ({ x: p.x * scale, y: p.y * scale })))
    .filter((loop) => loop.length >= 3);
  // the ring one pixel outside the core, where the zone goes on to the neighbours of the core
  const beyond: number[] = [];
  const ring = (x: number, y: number): void => {
    if (x >= 0 && y >= 0 && x < width && y < height && flooded[y * width + x] === 1) beyond.push(y * width + x);
  };
  if (!whole) {
    for (let x = x0 - 1; x <= x1; x++) [ring(x, y0 - 1), ring(x, y1)];
    for (let y = y0; y < y1; y++) [ring(x0 - 1, y), ring(x1, y)];
  }
  const rim = new Set<number>();
  const onRim = (x: number, y: number): void => {
    if (flooded[y * width + x] === 1) rim.add(y * width + x);
  };
  for (let x = x0; x < x1; x++) [onRim(x, y0), onRim(x, y1 - 1)];
  for (let y = y0; y < y1; y++) [onRim(x0, y), onRim(x1 - 1, y)];
  return { zone: { width: w, height: h, scale, mask: cropped, border: croppedBorder, reach, contours, cut }, closing: closes, beyond, rim: [...rim] };
}

/** The pixels reached from those of `starts`, from side to side, without going through a `wall`. */
function flood(width: number, height: number, starts: readonly number[], wall: Uint8Array): Uint8Array {
  const mask = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let [head, tail] = [0, 0];
  for (const start of starts) {
    if (wall[start] === 1 || mask[start] === 1) continue;
    queue[tail++] = start;
    mask[start] = 1;
  }
  while (head < tail) {
    const i = queue[head++] as number;
    const [x, y] = [i % width, (i - (i % width)) / width];
    const visit = (j: number): void => {
      if (mask[j] === 0 && wall[j] === 0) {
        mask[j] = 1;
        queue[tail++] = j;
      }
    };
    if (x > 0) visit(i - 1);
    if (x < width - 1) visit(i + 1);
    if (y > 0) visit(i - width);
    if (y < height - 1) visit(i + width);
  }
  return mask;
}

/**
 * Takes the zone back to the borders where closing the gaps kept it away from them: into the pixels near a border
 * (`band`), not into a border, at most `steps` pixels (sides and corners) from where it was.
 */
function growInto(width: number, height: number, mask: Uint8Array, border: Uint8Array, band: Uint8Array, steps: number): void {
  let front: number[] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i] === 1) front.push(i);
  for (let step = 0; step < steps && front.length > 0; step++) {
    const next: number[] = [];
    for (const i of front) {
      const [x, y] = [i % width, (i - (i % width)) / width];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [u, v] = [x + dx, y + dy];
          if (u < 0 || v < 0 || u >= width || v >= height) continue;
          const j = v * width + u;
          if (mask[j] === 0 && band[j] === 1 && border[j] === 0) {
            mask[j] = 1;
            next.push(j);
          }
        }
      }
    }
    front = next;
  }
}

const FAR = 1e20;

/** For each pixel, the square of its distance to the closest `source` pixel, exactly (Felzenszwalb and Huttenlocher). */
export function squaredDistances(width: number, height: number, source: Uint8Array): Float64Array {
  const out = new Float64Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = source[i] === 1 ? 0 : FAR;
  const n = Math.max(width, height);
  const [f, d, z, v] = [new Float64Array(n), new Float64Array(n), new Float64Array(n + 1), new Int32Array(n)];
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) f[y] = out[y * width + x] as number;
    lowerEnvelope(f, height, d, v, z);
    for (let y = 0; y < height; y++) out[y * width + x] = d[y] as number;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) f[x] = out[y * width + x] as number;
    lowerEnvelope(f, width, d, v, z);
    for (let x = 0; x < width; x++) out[y * width + x] = d[x] as number;
  }
  return out;
}

/** `d[q] = min over p of (q - p)² + f[p]`, for the first `n` values. */
function lowerEnvelope(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  const meet = (q: number, p: number): number => ((f[q] as number) + q * q - ((f[p] as number) + p * p)) / (2 * q - 2 * p);
  for (let q = 1; q < n; q++) {
    let s = meet(q, v[k] as number);
    // z[0] is -Infinity: this stops at k = 0 at the latest
    while (s <= (z[k] as number)) {
      k--;
      s = meet(q, v[k] as number);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while ((z[k + 1] as number) < q) k++;
    const p = v[k] as number;
    d[q] = (q - p) * (q - p) + (f[p] as number);
  }
}

// the directions along the edges of the pixels: right, down, left, up (the y axis points down)
const DX = [1, 0, -1, 0] as const;
const DY = [0, 1, 0, -1] as const;

/**
 * The closed contours of the zone, along the edges of its pixels, the zone on their right (clockwise on the screen
 * around the zone, anticlockwise around a hole): each as the middles of its pixel edges, in raster pixels. Where two
 * pixels of the zone touch only by a corner, the contour turns there: they are apart.
 */
export function traceContours(width: number, height: number, mask: Uint8Array): ScreenPoint[][] {
  const columns = width + 1;
  // for each corner of the pixels, a bit for each direction of an edge of the contour leaving it
  const leaving = new Uint8Array(columns * (height + 1));
  const inside = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] === 1;
  const mark = (corner: number, bit: number): void => {
    leaving[corner] = (leaving[corner] as number) | bit;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!inside(x, y)) continue;
      if (!inside(x, y - 1)) mark(y * columns + x, 1); // the top, rightwards
      if (!inside(x + 1, y)) mark(y * columns + x + 1, 2); // the right side, downwards
      if (!inside(x, y + 1)) mark((y + 1) * columns + x + 1, 4); // the bottom, leftwards
      if (!inside(x - 1, y)) mark((y + 1) * columns + x, 8); // the left side, upwards
    }
  }
  const loops: ScreenPoint[][] = [];
  // a contour starts at its first corner, row after row: nothing of it is above, so only one of its edges leaves it,
  // and the contour is closed when it comes back there, that edge gone
  for (let first = 0; first < leaving.length; first++) {
    if (leaving[first] === 0) continue;
    const loop: ScreenPoint[] = [];
    let [corner, direction] = [first, [0, 1, 2, 3].find((d) => ((leaving[first] as number) & (1 << d)) !== 0) as number];
    for (;;) {
      leaving[corner] = (leaving[corner] as number) & ~(1 << direction);
      const [x, y] = [corner % columns, (corner - (corner % columns)) / columns];
      loop.push({ x: x + DX[direction as 0] / 2, y: y + DY[direction as 0] / 2 });
      corner = (y + DY[direction as 0]) * columns + x + DX[direction as 0];
      const open = leaving[corner] as number;
      // the turn to the right first: it keeps close to the zone, and pixels touching by a corner apart
      const next = [1, 0, 3].map((turn) => (direction + turn) % 4).find((d) => (open & (1 << d)) !== 0);
      if (next === undefined) break;
      direction = next;
    }
    loops.push(loop);
  }
  return loops;
}

/**
 * A closed contour with fewer points, none of those left out further than `tolerance` from it (Douglas and Peucker).
 * Its corners stay: where it turns twice the same way in a row, as the middles of the pixel edges do around the corner
 * of a pixel, and not along a staircase, which turns one way then the other. So a side along the pixels stays
 * straight, and a staircase becomes its slope.
 */
export function simplified(loop: readonly ScreenPoint[], tolerance: number): ScreenPoint[] {
  const n = loop.length;
  if (n < 3) return [...loop];
  const at = (i: number): ScreenPoint => loop[((i % n) + n) % n] as ScreenPoint;
  const turns = loop.map((_, i) => {
    const [p, q, r] = [at(i - 1), at(i), at(i + 1)];
    return Math.sign((q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x));
  });
  const turn = (i: number): number => turns[((i % n) + n) % n] as number;
  // corners come by two: each of the two points turns as the other one
  let anchors = loop.map((_, i) => i).filter((i) => turn(i) !== 0 && (turn(i - 1) === turn(i) || turn(i + 1) === turn(i)));
  if (anchors.length === 0) {
    // no corner: cut it in two at the point furthest from the first one
    let [far, farthest] = [0, -1];
    for (let i = 0; i < n; i++) {
      const distance = Math.hypot(at(i).x - at(0).x, at(i).y - at(0).y);
      if (distance > farthest) [far, farthest] = [i, distance];
    }
    anchors = [0, far];
  }
  const keep = new Uint8Array(n);
  const stack: [number, number][] = [];
  anchors.forEach((a, k) => {
    keep[a] = 1;
    stack.push([a, k + 1 < anchors.length ? (anchors[k + 1] as number) : (anchors[0] as number) + n]);
  });
  while (stack.length > 0) {
    const [a, b] = stack.pop() as [number, number];
    const [pa, pb] = [at(a), at(b)];
    const [ux, uy] = [pb.x - pa.x, pb.y - pa.y];
    const length = Math.hypot(ux, uy);
    let [worst, worstDistance] = [-1, tolerance];
    for (let i = a + 1; i < b; i++) {
      const p = at(i);
      const distance = length === 0 ? Math.hypot(p.x - pa.x, p.y - pa.y) : Math.abs(ux * (p.y - pa.y) - uy * (p.x - pa.x)) / length;
      if (distance > worstDistance) [worst, worstDistance] = [i, distance];
    }
    if (worst < 0) continue;
    keep[worst % n] = 1;
    stack.push([a, worst], [worst, b]);
  }
  return loop.filter((_, i) => keep[i] === 1);
}
