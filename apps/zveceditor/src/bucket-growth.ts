import type { ScreenPoint } from "@eurekanvas/engine";
import type { PixelRect } from "./bucket";
import { cleaned } from "./bucket-exact";
import type { TileResult } from "./bucket-tile";

/**
 * A zone of the bucket that grows beyond the screen, tile after tile: the grid of the tiles, where the zone goes from
 * one to the next, and its contours, the tiles sewn together along their seams. Pure.
 *
 * The tiles are views of the drawing as large as the screen, at the zoom of the click, each moved from the view of the
 * click by a whole number of pixels. Only the core of a tile counts: the screen less a margin on each side, which its
 * neighbours see too, so that the zone closes the gaps across a seam as it does anywhere else.
 */

/** The margin around the core of a tile, in screen pixels: more than the reach of the widest gap closed. */
export const GROWTH_MARGIN = 48;

/** The grid of the tiles: their size (that of the screen), in pixels of their rasters, and their cores. */
export interface TileGrid {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  /** The margin around a core, in pixels of the rasters. */
  readonly margin: number;
}

export function tileGrid(width: number, height: number, scale: number): TileGrid {
  const margin = Math.ceil(GROWTH_MARGIN / scale);
  if (width <= 2 * margin || height <= 2 * margin) throw new RangeError(`a tile of ${width} × ${height} pixels has no core`);
  return { width, height, scale, margin };
}

/** The core of every tile, in pixels of its raster. */
export function coreOf(grid: TileGrid): PixelRect {
  const { width, height, margin } = grid;
  return { x0: margin, y0: margin, x1: width - margin, y1: height - margin };
}

/** How far a tile is from the next one, in pixels of the rasters: the size of a core. */
export function stepOf(grid: TileGrid): readonly [number, number] {
  return [grid.width - 2 * grid.margin, grid.height - 2 * grid.margin];
}

/** Where the corner of the raster of a tile is, in screen pixels of the view of the click. */
export function tileOrigin(grid: TileGrid, i: number, j: number): ScreenPoint {
  const [sx, sy] = stepOf(grid);
  return { x: i * sx * grid.scale, y: j * sy * grid.scale };
}

const keyOf = (i: number, j: number): string => `${i},${j}`;

interface Tile {
  readonly i: number;
  readonly j: number;
  /** The seeds it was run with, and those come since. */
  readonly seeds: Set<number>;
  readonly pending: Set<number>;
  result: TileResult | null;
  rim: Set<number>;
  queued: boolean;
  running: boolean;
}

/** The tiles of a growing zone: which one to find next, from what, and what they found. */
export class Growth {
  private readonly tiles = new Map<string, Tile>();
  private readonly queue: Tile[] = [];
  /** Whether the zone went where the tiles may not go (out of the drawing). */
  private outside = false;

  /**
   * From the tile of the click, `(0, 0)`, with the pixel of the click as its seed; `explorable` says which tiles the
   * zone may go into.
   */
  constructor(
    readonly grid: TileGrid,
    seed: number,
    private readonly explorable: (i: number, j: number) => boolean = () => true,
  ) {
    this.seed(0, 0, [seed]);
  }

  /** The next tile to find, with all its seeds; `null` when there is none (or while all are running). */
  next(): { readonly tile: readonly [number, number]; readonly seeds: readonly number[] } | null {
    const tile = this.queue.shift();
    if (tile === undefined) return null;
    tile.queued = false;
    tile.running = true;
    for (const seed of tile.pending) tile.seeds.add(seed);
    tile.pending.clear();
    return { tile: [tile.i, tile.j], seeds: [...tile.seeds] };
  }

  /** What a tile found: its zone replaces what it had found, and the zone goes on to its neighbours. */
  accept(result: TileResult): void {
    const [i, j] = result.tile;
    const tile = this.tiles.get(keyOf(i, j));
    if (tile === undefined) return;
    tile.running = false;
    tile.result = result;
    tile.rim = new Set(result.rim);
    const { width } = this.grid;
    const [sx, sy] = stepOf(this.grid);
    const core = coreOf(this.grid);
    const sent = new Map<string, number[]>();
    for (const index of result.beyond) {
      const [x, y] = [index % width, Math.floor(index / width)];
      const di = x < core.x0 ? -1 : x >= core.x1 ? 1 : 0;
      const dj = y < core.y0 ? -1 : y >= core.y1 ? 1 : 0;
      const at = (y - dj * sy) * width + (x - di * sx);
      const key = keyOf(i + di, j + dj);
      (sent.get(key) ?? sent.set(key, []).get(key))?.push(at);
    }
    for (const [key, seeds] of sent) {
      const [ni, nj] = key.split(",").map(Number) as [number, number];
      this.seed(ni, nj, seeds);
    }
  }

  private seed(i: number, j: number, seeds: readonly number[]): void {
    if (!this.explorable(i, j)) {
      this.outside = true;
      return;
    }
    const key = keyOf(i, j);
    let tile = this.tiles.get(key);
    if (tile === undefined) {
      tile = { i, j, seeds: new Set(), pending: new Set(), result: null, rim: new Set(), queued: false, running: false };
      this.tiles.set(key, tile);
    }
    let fresh = false;
    for (const seed of seeds) {
      if (tile.seeds.has(seed) || tile.pending.has(seed) || tile.rim.has(seed)) continue;
      tile.pending.add(seed);
      fresh = true;
    }
    if (fresh && !tile.queued) {
      tile.queued = true;
      this.queue.push(tile);
    }
  }

  /** The tiles still to be found or being found. */
  pending(): (readonly [number, number])[] {
    return [...this.tiles.values()].filter((tile) => tile.queued || tile.running).map((tile) => [tile.i, tile.j] as const);
  }

  /** Whether some tile is still to be found or being found. */
  get growing(): boolean {
    return this.queue.length > 0 || [...this.tiles.values()].some((tile) => tile.running);
  }

  /** Whether the zone goes out of where the tiles may go. */
  get beyond(): boolean {
    return this.outside;
  }

  /** What the tiles found so far. */
  get results(): readonly TileResult[] {
    return [...this.tiles.values()].flatMap((tile) => (tile.result === null ? [] : [tile.result]));
  }

  /** The contours of the zone found so far, the tiles sewn together (see `stitched`). */
  contours(): ScreenPoint[][] {
    return stitched(this.grid, this.results.flatMap((result) => result.contours));
  }
}

/** How close two ends of contours must be to be one point, in screen pixels. */
const JOIN = 1e-6;

interface Segment {
  readonly a: ScreenPoint;
  readonly b: ScreenPoint;
}

/**
 * The contours of the tiles of a zone sewn into the contours of the zone: along a seam between two tiles, the zone is
 * on both sides, so their contours go along it both ways there; these pieces cancel out, and the contours join where
 * they leave the seam (where the line of a border crosses it, found by both tiles on the same geometry). Pieces of a
 * seam where only one side is in the zone stay: the zone is cut there.
 */
export function stitched(grid: TileGrid, loops: readonly (readonly ScreenPoint[])[]): ScreenPoint[][] {
  const [sx, sy] = stepOf(grid);
  const { margin, scale } = grid;
  // the seams: the edges of the cores, at the same places for all the tiles
  const seamX = (k: number): number => (k * sx + margin) * scale;
  const seamY = (k: number): number => (k * sy + margin) * scale;
  const snapped = (p: ScreenPoint): ScreenPoint => {
    const [kx, ky] = [Math.round((p.x / scale - margin) / sx), Math.round((p.y / scale - margin) / sy)];
    const [x, y] = [seamX(kx), seamY(ky)];
    return { x: Math.abs(p.x - x) < JOIN ? x : p.x, y: Math.abs(p.y - y) < JOIN ? y : p.y };
  };
  const isSeamX = (x: number): boolean => x === seamX(Math.round((x / scale - margin) / sx));
  const isSeamY = (y: number): boolean => y === seamY(Math.round((y / scale - margin) / sy));
  const free: Segment[] = [];
  // the pieces along each seam: their signed coverage along it
  const along = new Map<string, { readonly vertical: boolean; readonly at: number; readonly pieces: [number, number, number][] }>();
  for (const loop of loops) {
    const points = loop.map(snapped);
    points.forEach((a, k) => {
      const b = points[(k + 1) % points.length] as ScreenPoint;
      if (a.x === b.x && a.y === b.y) return;
      const vertical = a.x === b.x && isSeamX(a.x);
      const horizontal = a.y === b.y && isSeamY(a.y);
      if (!vertical && !horizontal) {
        free.push({ a, b });
        return;
      }
      const key = vertical ? `x${a.x}` : `y${a.y}`;
      const line = along.get(key) ?? along.set(key, { vertical, at: vertical ? a.x : a.y, pieces: [] }).get(key);
      const [u, v] = vertical ? [a.y, b.y] : [a.x, b.x];
      line?.pieces.push([Math.min(u, v), Math.max(u, v), v > u ? 1 : -1]);
    });
  }
  for (const { vertical, at, pieces } of along.values()) {
    const stops = [...new Set(pieces.flatMap(([u, v]) => [u, v]))].sort((p, q) => p - q);
    let run: { from: number; to: number; sign: number } | null = null;
    const close = (): void => {
      // a piece shorter than `JOIN` has its ends joined into one point: it goes away with the others
      if (run === null) return;
      const [from, to] = run.sign > 0 ? [run.from, run.to] : [run.to, run.from];
      free.push(vertical ? { a: { x: at, y: from }, b: { x: at, y: to } } : { a: { x: from, y: at }, b: { x: to, y: at } });
    };
    for (let k = 0; k + 1 < stops.length; k++) {
      const [u, v] = [stops[k] as number, stops[k + 1] as number];
      const net = pieces.reduce((sum, [p, q, sign]) => sum + (p <= u && q >= v ? sign : 0), 0);
      const sign = Math.sign(net);
      if (run !== null && run.sign === sign && run.to === u) run.to = v;
      else {
        close();
        run = sign === 0 ? null : { from: u, to: v, sign };
      }
    }
    close();
  }
  return joined(free);
}

/** Closed contours from segments that go end to start, ends closer than `JOIN` being one point. */
function joined(segments: readonly Segment[]): ScreenPoint[][] {
  // the ends, one id for those close together
  const ends = segments.flatMap((segment, s) => [
    { p: segment.a, s, start: true },
    { p: segment.b, s, start: false },
  ]);
  const order = ends.map((_, k) => k).sort((p, q) => (ends[p] as (typeof ends)[number]).p.x - (ends[q] as (typeof ends)[number]).p.x);
  const parent = ends.map((_, k) => k);
  const root = (k: number): number => {
    while (parent[k] !== k) k = parent[k] = parent[parent[k] as number] as number;
    return k;
  };
  for (let m = 0; m < order.length; m++) {
    const p = (ends[order[m] as number] as (typeof ends)[number]).p;
    for (let n = m + 1; n < order.length; n++) {
      const q = (ends[order[n] as number] as (typeof ends)[number]).p;
      if (q.x - p.x >= JOIN) break;
      if (Math.abs(q.y - p.y) < JOIN) parent[root(order[n] as number)] = root(order[m] as number);
    }
  }
  const startId = segments.map((_, s) => root(2 * s));
  const endId = segments.map((_, s) => root(2 * s + 1));
  const leaving = new Map<number, number[]>();
  segments.forEach((_, s) => (leaving.get(startId[s] as number) ?? leaving.set(startId[s] as number, []).get(startId[s] as number))?.push(s));
  const used = new Uint8Array(segments.length);
  const loops: ScreenPoint[][] = [];
  for (let first = 0; first < segments.length; first++) {
    if (used[first] === 1) continue;
    const loop: ScreenPoint[] = [];
    let s = first;
    for (;;) {
      used[s] = 1;
      loop.push((segments[s] as Segment).a);
      const next = (leaving.get(endId[s] as number) ?? []).find((t) => used[t] === 0);
      if (next !== undefined) {
        s = next;
        continue;
      }
      if (endId[s] === startId[first]) break;
      // an end that nothing leaves (a tile along the pixels next to an exact one): on to the closest free start
      const end = (segments[s] as Segment).b;
      let [best, bestDistance] = [-1, Infinity];
      segments.forEach((segment, t) => {
        if (used[t] === 1) return;
        const d = Math.hypot(segment.a.x - end.x, segment.a.y - end.y);
        if (d < bestDistance) [best, bestDistance] = [t, d];
      });
      const back = (segments[first] as Segment).a;
      if (best < 0 || Math.hypot(back.x - end.x, back.y - end.y) <= bestDistance) break;
      s = best;
    }
    const clean = cleaned(loop);
    if (clean.length >= 3) loops.push(clean);
  }
  return loops;
}
