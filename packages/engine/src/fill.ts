/**
 * The inside of a filled stroke: its line closed by a segment from its last point to its first, inside by the
 * even-odd rule, on the screen.
 *
 * A stroke drawn while zooming has sections at several levels, and its inside goes through all of them. Close to the
 * camera, the points of its sections are placed on the screen with floats, as for its line. When one of its sections
 * reaches farther than floats can say (see `far.ts`), every point is placed exactly, the polygon is cut to the screen
 * in exact numbers, and only then given to floats: the edge of the inside is where it must be, at any depth.
 */

import type { Camera, ScreenPoint, Viewport } from "./camera";
import { type Dyadic, compare, fromNumber, mul, quotient, sub, toNumber } from "./dyadic";
import type { Ink } from "./drawing";
import { type Exact, SCREEN_MARGIN, exactMapping } from "./far";
import type { PathCommand } from "./outline";
import { type PlacedCopy, type PlacedSection, projectSection, sectionScale } from "./placement";
import { DEFAULT_MAX_REACH_PIXELS } from "./render";
import type { LocalPoint } from "./stroke";

/** The inside of a filled stroke, to draw: under the line of its stroke. */
export interface DrawableFill {
  /** What stands for the stroke (`PlacedSection.owner`). */
  readonly owner: object;
  readonly ink: Ink;
  /** One polygon, in the coordinates of the screen, to fill by the even-odd rule. */
  readonly commands: readonly PathCommand[];
  /** The whole screen is inside it: it is a background here. */
  readonly background: boolean;
  /** Where the first section of its stroke is among the sections given: it is drawn just before it. */
  readonly first: number;
  /** The copies of ink of an area (see `InkCopy`): not filled under those that cut, filled only under those that add. */
  readonly copies?: readonly PlacedCopy[];
}

/** The points of a stroke's sections, in order (the first point of a section after the first is the end of the one before, again). */
export function strokePoints(sections: readonly PlacedSection[]): { readonly placed: PlacedSection; readonly point: LocalPoint }[] {
  return sections.flatMap((placed) => placed.section.points.map((point) => ({ placed, point })));
}

/**
 * The polygons that make the inside of a stroke, or of an area: all the points of a stroke make one polygon; each
 * contour of an area makes its own.
 */
export function insidePolygons(sections: readonly PlacedSection[]): { readonly placed: PlacedSection; readonly point: LocalPoint }[][] {
  return sections[0]?.area ? sections.map((placed) => strokePoints([placed])) : [strokePoints(sections)];
}

/** The polygons of path commands: each one from an `M`, closed back to it. */
function polygonsOf(commands: readonly PathCommand[]): ScreenPoint[][] {
  const polygons: ScreenPoint[][] = [];
  for (const c of commands) {
    if (c.type === "M") polygons.push([{ x: c.x, y: c.y }]);
    else if (c.type === "L") polygons[polygons.length - 1]?.push({ x: c.x, y: c.y });
  }
  return polygons;
}

/** Each edge of these polygons, each one closed. */
function edgesOf(polygons: readonly (readonly ScreenPoint[])[]): [ScreenPoint, ScreenPoint][] {
  return polygons.flatMap((polygon) => polygon.map((a, i): [ScreenPoint, ScreenPoint] => [a, polygon[(i + 1) % polygon.length] as ScreenPoint]));
}

/** The part of a polygon inside the half-plane `keep(point) >= 0`, its crossings given by `cross`. */
function clipped<P>(polygon: readonly P[], keep: (p: P) => number, cross: (a: P, b: P) => P): P[] {
  const kept: P[] = [];
  polygon.forEach((p, i) => {
    const q = polygon[(i + 1) % polygon.length] as P;
    const [vp, vq] = [keep(p), keep(q)];
    if (vp >= 0) kept.push(p);
    if ((vp > 0 && vq < 0) || (vp < 0 && vq > 0)) kept.push(cross(p, q));
  });
  return kept;
}

/**
 * An exact polygon cut to the rectangle `|x| <= halfWidth`, `|y| <= halfHeight` (pixels from the middle of the
 * screen). Its corners stay exact; where an edge crosses a side, the crossing is computed from the exact ends, as a
 * small number, then made exact again.
 */
function clippedExact(polygon: readonly Exact[], halfWidth: number, halfHeight: number): Exact[] {
  const along = (axis: "x" | "y", bound: Dyadic, below: boolean) => {
    const other = axis === "x" ? "y" : "x";
    const keep = (p: Exact): number => (below ? compare(bound, p[axis]) : compare(p[axis], bound));
    // the other coordinate where the edge meets the side: (a·(b − bound) − b·(a − bound)) / (b − a), along the axis
    const cross = (a: Exact, b: Exact): Exact => {
      const value = quotient(sub(mul(a[other], sub(b[axis], bound)), mul(b[other], sub(a[axis], bound))), sub(b[axis], a[axis]));
      return axis === "x" ? { x: bound, y: fromNumber(value) } : { x: fromNumber(value), y: bound };
    };
    return (points: readonly Exact[]) => clipped(points, keep, cross);
  };
  const [w, h] = [fromNumber(halfWidth), fromNumber(halfHeight)];
  const cuts = [along("x", w, true), along("x", fromNumber(-halfWidth), false), along("y", h, true), along("y", fromNumber(-halfHeight), false)];
  return cuts.reduce((points, cut) => (points.length === 0 ? points : cut(points)), polygon as Exact[]);
}

/**
 * The points of a stroke on the screen in floats, each section placed by its projection; `null` when one of them is
 * not a small enough number for that (a section so deep that its scale is 0 as a float, or placed too far away).
 */
function closePolygon(
  points: readonly { readonly placed: PlacedSection; readonly point: LocalPoint }[],
  camera: Camera,
  viewport: Viewport,
  maxReachPixels: number,
): ScreenPoint[] | null {
  const projections = new Map<PlacedSection, ReturnType<typeof projectSection>>();
  const polygon: ScreenPoint[] = [];
  for (const { placed, point } of points) {
    if (!projections.has(placed)) projections.set(placed, projectSection(placed, camera, viewport));
    const projection = projections.get(placed);
    if (projection === null || projection === undefined) return null;
    const { origin, scale, turn, mirror } = projection;
    const y = mirror ? -point.y : point.y;
    const p = { x: origin.x + scale * (turn.cos * point.x - turn.sin * y), y: origin.y + scale * (turn.sin * point.x + turn.cos * y) };
    if (!(Math.abs(p.x) <= maxReachPixels && Math.abs(p.y) <= maxReachPixels)) return null;
    polygon.push(p);
  }
  return polygon;
}

/**
 * The inside of a stroke on the screen, from the placed sections of that stroke, in order: one polygon of path
 * commands (`M`, `L`, `Z`), to fill by the even-odd rule; or the inside of an area, from the placed contours of that
 * area, one polygon each. Empty when it does not reach the screen.
 */
export function fillOutline(sections: readonly PlacedSection[], camera: Camera, viewport: Viewport, maxReachPixels = DEFAULT_MAX_REACH_PIXELS): PathCommand[] {
  const middle = { x: viewport.width / 2, y: viewport.height / 2 };
  const [halfWidth, halfHeight] = [middle.x + SCREEN_MARGIN, middle.y + SCREEN_MARGIN];
  const commands: PathCommand[] = [];
  for (const points of insidePolygons(sections)) {
    let polygon = closePolygon(points, camera, viewport, maxReachPixels);
    if (polygon === null) {
      // too far for floats, somewhere: every point placed exactly, the polygon cut to the screen, then in floats
      const mappings = new Map(sections.map((placed) => [placed, exactMapping(placed, camera)]));
      const exact = points.map(({ placed, point }) => (mappings.get(placed) as ReturnType<typeof exactMapping>).point(point));
      polygon = clippedExact(exact, halfWidth, halfHeight).map((p) => ({ x: toNumber(p.x) + middle.x, y: toNumber(p.y) + middle.y }));
    } else {
      // nothing of it on the screen
      const xs = polygon.map((p) => p.x);
      const ys = polygon.map((p) => p.y);
      if (Math.max(...xs) < -SCREEN_MARGIN || Math.min(...xs) > viewport.width + SCREEN_MARGIN) continue;
      if (Math.max(...ys) < -SCREEN_MARGIN || Math.min(...ys) > viewport.height + SCREEN_MARGIN) continue;
    }
    if (polygon.length < 3) continue;
    polygon.forEach((p, i) => commands.push({ type: i === 0 ? "M" : "L", x: p.x, y: p.y }));
    commands.push({ type: "Z" });
  }
  return commands;
}

/** Whether `p` is inside the polygons of path commands, by the even-odd rule. */
export function insideFill(commands: readonly PathCommand[], p: ScreenPoint): boolean {
  let inside = false;
  for (const [a, b] of edgesOf(polygonsOf(commands))) {
    if (a.y > p.y !== b.y > p.y && p.x < a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y)) inside = !inside;
  }
  return inside;
}

/** Whether an edge from `a` to `b` goes into the open rectangle from (0, 0) to (`width`, `height`). */
function entersScreen(a: ScreenPoint, b: ScreenPoint, width: number, height: number): boolean {
  let [t0, t1] = [0, 1];
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  for (const [p, q] of [
    [-dx, a.x],
    [dx, width - a.x],
    [-dy, a.y],
    [dy, height - a.y],
  ] as const) {
    if (p === 0) {
      if (q <= 0) return false;
    } else {
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
    }
  }
  return t0 < t1;
}

/** Whether the whole screen is inside the polygons of path commands: its middle is inside, and no edge comes into it. */
export function coversScreen(commands: readonly PathCommand[], viewport: Viewport): boolean {
  const { width, height } = viewport;
  if (!insideFill(commands, { x: width / 2, y: height / 2 })) return false;
  return !edgesOf(polygonsOf(commands)).some(([a, b]) => entersScreen(a, b, width, height));
}

/**
 * The insides to draw for these sections, in drawing order: one for each filled stroke whose inside reaches the
 * screen, with where its first section is, to be drawn just before it.
 */
export function selectDrawableFills(sections: readonly PlacedSection[], camera: Camera, viewport: Viewport, maxReachPixels = DEFAULT_MAX_REACH_PIXELS): DrawableFill[] {
  const fills: DrawableFill[] = [];
  let first = 0;
  for (const run of strokeRuns(sections)) {
    const fill = (run[0] as PlacedSection).fill;
    if (fill !== undefined) {
      const commands = fillOutline(run, camera, viewport, maxReachPixels);
      const { owner, copies } = run[0] as PlacedSection;
      if (commands.length > 0) fills.push({ owner, ink: fill, commands, background: coversScreen(commands, viewport), first, ...(copies && { copies }) });
    }
    first += run.length;
  }
  return fills;
}

/** Placed sections cut into the strokes they come from: each run, the sections of one stroke, in order. */
export function strokeRuns(sections: readonly PlacedSection[]): PlacedSection[][] {
  const runs: PlacedSection[][] = [];
  for (const placed of sections) {
    const last = runs[runs.length - 1];
    if (last !== undefined && (last[0] as PlacedSection).owner === placed.owner) last.push(placed);
    else runs.push([placed]);
  }
  return runs;
}

/**
 * How far apart the two ends of a stroke are on the screen, in pixels, from the edge of the ink of its first point to
 * the edge of the ink of its last one: 0 when they touch. `Infinity` for a stroke of fewer than three points, which
 * has no inside.
 */
export function endGap(sections: readonly PlacedSection[], camera: Camera): number {
  const points = strokePoints(sections);
  const [start, end] = [points[0], points[points.length - 1]];
  if (start === undefined || end === undefined || points.length < 3) return Infinity;
  const [a, b] = [exactMapping(start.placed, camera).point(start.point), exactMapping(end.placed, camera).point(end.point)];
  const distance = Math.hypot(toNumber(sub(a.x, b.x)), toNumber(sub(a.y, b.y)));
  const radii = (start.point.width * sectionScale(start.placed, camera) + end.point.width * sectionScale(end.placed, camera)) / 2;
  const gap = distance - radii;
  return Number.isFinite(gap) ? Math.max(0, gap) : Infinity;
}
