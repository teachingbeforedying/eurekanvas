import type { ScreenPoint } from "@eurekanvas/engine";
import { type PixelRect, type Raster, tileZone } from "./bucket";
import { type InkLine, type Shape, exactZone, within } from "./bucket-exact";

/**
 * One tile of a zone that grows beyond the screen: the zone found on its pixels, in its core, and its exact contour.
 * Pure, and with nothing but plain data in and out: it runs in a worker (`bucket-worker.ts`).
 */

/** What a tile needs: its pixels, where the zone comes in, the shapes it sees, and the rules of the zone. */
export interface TileJob {
  /** Which growing zone it is for (a number of the editor's), and which tile: its place in the grid around the click. */
  readonly growth: number;
  readonly tile: readonly [number, number];
  readonly raster: Raster;
  /** Where the zone comes in: pixels of the raster, as indices. */
  readonly seeds: readonly number[];
  /** The colour of the zone (its 4 channels), the gaps it closes and its colour tolerance (see `tileZone`). */
  readonly reference: readonly number[];
  readonly gap: number;
  readonly colour: number;
  readonly closing: boolean | null;
  /** The part of the raster the tile stands for; around it, a margin seen by its neighbours too. */
  readonly core: PixelRect;
  /** Where the corner of the raster is, in screen pixels of the view of the click. */
  readonly origin: ScreenPoint;
  /** The strokes and areas of the drawing as the tile sees them, in drawing order, and where each is in the drawing. */
  readonly shapes: readonly Shape[];
  readonly keys: readonly string[];
  /** Where what gives the zone its colour is (`null`: the page). */
  readonly source: string | null;
}

/** What a tile finds. */
export interface TileResult {
  readonly growth: number;
  readonly tile: readonly [number, number];
  /** The contours of the zone in the core, closed, in screen pixels of the view of the click (even-odd). */
  readonly contours: readonly (readonly ScreenPoint[])[];
  /** Whether they are exact; else they go along the pixels. */
  readonly exact: boolean;
  readonly closing: boolean;
  /** Where its borders, the ink that holds it and its details are in the drawing (see `ExactZone`). */
  readonly borders: readonly string[];
  readonly holding: readonly string[];
  readonly details: readonly string[];
  /** Where the zone goes on beyond the core, and where it reaches the edge of the core: pixels of the raster, as indices. */
  readonly beyond: readonly number[];
  readonly rim: readonly number[];
}

const moved = (points: readonly ScreenPoint[], dx: number, dy: number): ScreenPoint[] => points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
const movedLine = (ink: InkLine, dx: number, dy: number): InkLine => ({ line: moved(ink.line, dx, dy), radii: ink.radii });

/** A shape moved by `(dx, dy)` screen pixels. */
export function movedShape(shape: Shape, dx: number, dy: number): Shape {
  return {
    ...shape,
    line: moved(shape.line, dx, dy),
    fill: shape.fill.map((polygon) => moved(polygon, dx, dy)),
    cuts: shape.cuts.map((ink) => movedLine(ink, dx, dy)),
    adds: shape.adds.map((ink) => movedLine(ink, dx, dy)),
  };
}

/** The zone in a tile, exact when its shapes explain its pixels. */
export function growTile(job: TileJob): TileResult {
  const { raster, core, origin } = job;
  const found = tileZone(raster, job.seeds, job.reference, job.gap, job.colour, core, job.closing);
  const [cx, cy] = [core.x0 * raster.scale, core.y0 * raster.scale];
  const shapes = job.shapes.map((shape) => movedShape(shape, -cx, -cy));
  const sourceAt = job.source === null ? -1 : job.keys.indexOf(job.source);
  const exact = exactZone(found.zone, shapes, sourceAt < 0 ? null : sourceAt);
  const contours = exact.contours ?? found.zone.contours;
  const details = shapes.flatMap((shape, i) => (i > sourceAt && !exact.borders.has(i) && within(shape, contours) ? [job.keys[i] as string] : []));
  const keysOf = (set: ReadonlySet<number>) => [...set].sort((a, b) => a - b).map((i) => job.keys[i] as string);
  return {
    growth: job.growth,
    tile: job.tile,
    contours: contours.map((loop) => moved(loop, origin.x + cx, origin.y + cy)),
    exact: exact.contours !== null,
    closing: found.closing,
    borders: keysOf(exact.borders),
    holding: keysOf(exact.holding),
    details,
    beyond: found.beyond,
    rim: found.rim,
  };
}
