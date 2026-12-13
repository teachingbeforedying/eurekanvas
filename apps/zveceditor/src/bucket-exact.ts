import type { ScreenPoint } from "@eurekanvas/engine";
import { type BucketZone, squaredDistances, traceContours } from "./bucket";

/**
 * The bucket, exactly: the pixels say what borders the zone, the shapes of the drawing say where its edge goes. Each
 * piece of the contour of the zone on the pixels runs along the ink of a stroke, or the inside of a filled one: it is
 * replaced by the middle line of that stroke (the line through its points), or the edge of that inside, between where
 * the piece begins and ends. Where two of them meet, the contour turns where their lines cross; where they do not
 * cross (a stroke ending against another, a gap closed between two strokes), it goes straight across, between their
 * closest points. The zone goes under its borders, so its edge is hidden by their ink, and there is no seam.
 */

/** A line of ink on the screen: the points along its middle, and the half thickness of its ink at each. */
export interface InkLine {
  readonly line: readonly ScreenPoint[];
  readonly radii: readonly number[];
}

/** A stroke or an area as drawn on the screen, in screen pixels. */
export interface Shape {
  /** The points along the middle of its line (none for an area). */
  readonly line: readonly ScreenPoint[];
  /** The half thickness of its ink at each point of `line`. */
  readonly radii: readonly number[];
  /** Where each point of `line` is in its stroke: `[section, point]`. */
  readonly at: readonly (readonly [number, number])[];
  /** Its inside, if it is filled with a visible ink: polygons, even-odd. */
  readonly fill: readonly (readonly ScreenPoint[])[];
  /** For an area: the ink its copies take away from its inside, and the ink they keep it in, if any (see `InkCopy`). */
  readonly cuts: readonly InkLine[];
  readonly adds: readonly InkLine[];
  /** Whether it is drawn: big enough on the screen, with some ink. Only what is drawn can border a zone. */
  readonly drawn: boolean;
}

/**
 * The exact zone: its contours, closed, in screen pixels (even-odd), or `null` when the shapes do not explain the
 * pixels; and the shapes along which they go, its borders, known either way.
 */
export interface ExactZone {
  readonly contours: readonly (readonly ScreenPoint[])[] | null;
  readonly borders: ReadonlySet<number>;
  /**
   * The borders that hold the zone in their ink: it is the ink of one of them, and its contours go round it a little
   * outside, so its copies of their ink add (see `InkCopy`). Clicked in a thick ink: that ink.
   */
  readonly holding: ReadonlySet<number>;
}

/** A line along which the contour may go: the middle of the line of a shape, or the edge of a polygon of its inside. */
interface Edge {
  readonly shape: number;
  /** Its points; when it is closed, the first one again at the end. */
  readonly points: readonly ScreenPoint[];
  readonly radii: readonly number[];
  readonly closed: boolean;
  /** How far along it each point is, in pixels: from 0 at the first one. */
  readonly arcs: readonly number[];
}

/**
 * What a point of the contour on the pixels runs along: an edge, the screen, nothing that explains it, or the page
 * (or something else) just outside the ink of a shape that holds the zone (`out`): the contour then goes a little
 * outside the pixels, and the ink of that shape gives the edge of the zone.
 */
type Label =
  | { readonly kind: "edge"; readonly edge: number }
  | { readonly kind: "out"; readonly shape: number }
  | { readonly kind: "screen" }
  | { readonly kind: "free" };

/** How far outside the pixels the contour goes along the ink that holds the zone, in screen pixels. */
const OUT_PIXELS = 2;

/** How many points at most, at the tip of a notch, nothing explains: as many as the pixels of a few pixels around. */
const NOTCH_POINTS = 8;

/** A piece of the exact contour: along an edge, from a position on it to another (`segment index + fraction`). */
interface Piece {
  readonly edge: number;
  from: number;
  /** How far it goes along its edge, and which way: once round, or more, on a closed edge. */
  travel: number;
}

const distance = (a: ScreenPoint, b: ScreenPoint): number => Math.hypot(a.x - b.x, a.y - b.y);

/** The closest point to `q` on the segment from `a` to `b`, as the fraction along it. */
function along(a: ScreenPoint, b: ScreenPoint, q: ScreenPoint): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length2 = dx * dx + dy * dy;
  return length2 === 0 ? 0 : Math.min(1, Math.max(0, ((q.x - a.x) * dx + (q.y - a.y) * dy) / length2));
}

const lerp = (a: ScreenPoint, b: ScreenPoint, t: number): ScreenPoint => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** Whether `q` is in the ink of a line: within the half thickness, which goes evenly from a point to the next. */
function inLine(line: readonly ScreenPoint[], radii: readonly number[], q: ScreenPoint): boolean {
  if (line.length === 1) return distance(line[0] as ScreenPoint, q) <= (radii[0] as number);
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1] as ScreenPoint, line[i] as ScreenPoint];
    const t = along(a, b, q);
    if (distance(lerp(a, b, t), q) <= (radii[i - 1] as number) + ((radii[i] as number) - (radii[i - 1] as number)) * t) return true;
  }
  return false;
}

/** Whether `q` is inside a shape: in its polygons, and as the copies of an area say. */
function inInside(shape: Shape, q: ScreenPoint): boolean {
  if (shape.fill.length === 0 || !inPolygons(shape.fill, q)) return false;
  if (shape.adds.length > 0 && !shape.adds.some((each) => inLine(each.line, each.radii, q))) return false;
  return !shape.cuts.some((each) => inLine(each.line, each.radii, q));
}

/** The shape drawn on top at `q`, by its ink or its inside; `null` if none. */
export function shapeAt(shapes: readonly Shape[], q: ScreenPoint): number | null {
  for (let s = shapes.length - 1; s >= 0; s--) {
    const shape = shapes[s] as Shape;
    if (shape.drawn && ((shape.line.length > 0 && inLine(shape.line, shape.radii, q)) || inInside(shape, q))) return s;
  }
  return null;
}

/** Whether a point of a shape, of its line or of its inside, is inside polygons: whether it is in a zone. */
export function within(shape: Shape, polygons: readonly (readonly ScreenPoint[])[]): boolean {
  return [...shape.line, ...shape.fill.flat()].some((p) => inPolygons(polygons, p));
}

/** Whether `q` is inside polygons, even-odd. */
export function inPolygons(polygons: readonly (readonly ScreenPoint[])[], q: ScreenPoint): boolean {
  let inside = false;
  for (const polygon of polygons) {
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const [a, b] = [polygon[i] as ScreenPoint, polygon[j] as ScreenPoint];
      if (a.y > q.y !== b.y > q.y && q.x < a.x + ((q.y - a.y) * (b.x - a.x)) / (b.y - a.y)) inside = !inside;
    }
  }
  return inside;
}

/**
 * Whether polygons lie all inside others (even-odd): each of their points inside, and none of their sides crossing a
 * side of the others. Empty polygons are not inside anything.
 */
export function polygonsWithin(inner: readonly (readonly ScreenPoint[])[], outer: readonly (readonly ScreenPoint[])[]): boolean {
  if (inner.length === 0 || !inner.every((polygon) => polygon.every((q) => inPolygons(outer, q)))) return false;
  const sides = (polygons: readonly (readonly ScreenPoint[])[]) =>
    polygons.flatMap((polygon) => polygon.map((a, i) => [a, polygon[(i + 1) % polygon.length] as ScreenPoint] as const));
  const outerSides = sides(outer).map(([a, b]) => ({ a, b, box: [Math.min(a.x, b.x), Math.max(a.x, b.x), Math.min(a.y, b.y), Math.max(a.y, b.y)] as const }));
  const turn = (a: ScreenPoint, b: ScreenPoint, c: ScreenPoint) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  return sides(inner).every(([p, q]) => {
    const [x0, x1, y0, y1] = [Math.min(p.x, q.x), Math.max(p.x, q.x), Math.min(p.y, q.y), Math.max(p.y, q.y)];
    return outerSides.every(({ a, b, box }) => {
      if (box[1] < x0 || box[0] > x1 || box[3] < y0 || box[2] > y1) return true;
      return !(turn(p, q, a) * turn(p, q, b) < 0 && turn(a, b, p) * turn(a, b, q) < 0);
    });
  });
}

/** How far along a line each of its points is. */
function arcsOf(points: readonly ScreenPoint[]): number[] {
  const arcs = [0];
  for (let i = 1; i < points.length; i++) arcs.push((arcs[i - 1] as number) + distance(points[i - 1] as ScreenPoint, points[i] as ScreenPoint));
  return arcs;
}

/** How far along an edge a position is, in pixels. */
function arcAt(edge: Edge, at: number): number {
  const i = Math.min(Math.max(0, Math.floor(at)), lengthOf(edge) - 1);
  return (edge.arcs[i] as number) + ((edge.arcs[i + 1] as number) - (edge.arcs[i] as number)) * (at - i);
}

/** How far apart two positions on an edge are, along it, the short way round when it is closed. */
function arcBetween(edge: Edge, a: number, b: number): number {
  const d = Math.abs(arcAt(edge, a) - arcAt(edge, b));
  return edge.closed ? Math.min(d, (edge.arcs[edge.arcs.length - 1] as number) - d) : d;
}

/** How many segments an edge has, at least one: its positions go from 0 to that. */
const lengthOf = (edge: Edge): number => edge.points.length - 1;

function pointAt(edge: Edge, at: number): ScreenPoint {
  const i = Math.min(Math.max(0, Math.floor(at)), lengthOf(edge) - 1);
  return lerp(edge.points[i] as ScreenPoint, edge.points[i + 1] as ScreenPoint, at - i);
}

function radiusAt(edge: Edge, at: number): number {
  if (edge.radii.length === 0) return 0;
  const i = Math.min(Math.max(0, Math.floor(at)), edge.radii.length - 1);
  return Math.max(edge.radii[i] as number, (edge.radii[Math.min(i + 1, edge.radii.length - 1)] as number) ?? 0);
}

/** The position on an edge closest to `q`. */
function positionOf(edge: Edge, q: ScreenPoint): number {
  let [best, bestDistance] = [0, Infinity];
  for (let i = 0; i < lengthOf(edge); i++) {
    const [a, b] = [edge.points[i] as ScreenPoint, edge.points[i + 1] as ScreenPoint];
    const t = along(a, b, q);
    const d = distance(lerp(a, b, t), q);
    if (d < bestDistance) [best, bestDistance] = [i + t, d];
  }
  return best;
}

/** `to - from` on an edge, the short way round when it is closed. */
function step(edge: Edge, from: number, to: number): number {
  const d = to - from;
  if (!edge.closed) return d;
  const length = lengthOf(edge);
  return d > length / 2 ? d - length : d < -length / 2 ? d + length : d;
}

/** The edges of the shapes, and for each shape the indices of its edges: its line first, if it has one. */
function edgesOf(shapes: readonly Shape[]): { readonly edges: Edge[]; readonly ofShape: number[][] } {
  const edges: Edge[] = [];
  const ofShape = shapes.map((shape, s) => {
    const own: number[] = [];
    if (shape.line.length > 0) {
      const [first, last] = [shape.line[0] as ScreenPoint, shape.line[shape.line.length - 1] as ScreenPoint];
      // closed when its ends touch, ink to ink (a single point, or a short dash, closed on itself, goes both ways)
      const closed = distance(first, last) <= (shape.radii[0] as number) + (shape.radii[shape.radii.length - 1] as number);
      own.push(edges.length);
      const points = closed ? [...shape.line, first] : shape.line.length === 1 ? [first, first] : shape.line;
      edges.push({
        shape: s,
        points,
        radii: closed ? [...shape.radii, shape.radii[0] as number] : shape.radii.length === 1 ? [shape.radii[0] as number, shape.radii[0] as number] : shape.radii,
        closed,
        arcs: arcsOf(points),
      });
    }
    for (const polygon of shape.fill) {
      own.push(edges.length);
      const points = [...polygon, polygon[0] as ScreenPoint];
      edges.push({ shape: s, points, radii: [], closed: true, arcs: arcsOf(points) });
    }
    return own;
  });
  return { edges, ofShape };
}

/** Where a shape reaches on the screen: its points, and its ink around them. */
function boxOf(shape: Shape): { x0: number; y0: number; x1: number; y1: number } {
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const r = Math.max(0, ...shape.radii);
  for (const p of [...shape.line, ...shape.fill.flat()]) {
    box.x0 = Math.min(box.x0, p.x - r);
    box.y0 = Math.min(box.y0, p.y - r);
    box.x1 = Math.max(box.x1, p.x + r);
    box.y1 = Math.max(box.y1, p.y + r);
  }
  return box;
}

/**
 * The exact zone of a zone found on the pixels, from the shapes drawn (in drawing order, the last on top), `source`
 * being the one that gives it its colour, on top at the click (`null`: the page): `null` when
 * it does not match the pixels (a piece of contour that no shape explains, an edge that leaves the zone or cuts into
 * it), so that the zone on the pixels is kept.
 */
export function exactZone(zone: BucketZone, shapes: readonly Shape[], source: number | null = null): ExactZone {
  const { width, height, scale } = zone;
  const { edges, ofShape } = edgesOf(shapes);
  // the edge of the screen, an edge like the others, of no shape
  const screen = edges.length;
  const corners = [{ x: 0, y: 0 }, { x: width * scale, y: 0 }, { x: width * scale, y: height * scale }, { x: 0, y: height * scale }, { x: 0, y: 0 }];
  edges.push({ shape: -1, points: corners, radii: [], closed: true, arcs: arcsOf(corners) });
  const boxes = shapes.map(boxOf);
  // whether a shape covers a point by its ink (`line`) or its inside (`fill`)
  const covering = (s: number, q: ScreenPoint): "line" | "fill" | null => {
    const shape = shapes[s] as Shape;
    const box = boxes[s] as ReturnType<typeof boxOf>;
    if (!shape.drawn || q.x < box.x0 || q.x > box.x1 || q.y < box.y0 || q.y > box.y1) return null;
    if (shape.line.length > 0 && inLine(shape.line, shape.radii, q)) return "line";
    return inInside(shape, q) ? "fill" : null;
  };
  // the polygon of the inside of a shape whose edge is the closest to `q`
  const polygonNear = (s: number, q: ScreenPoint): number => {
    const polygons = (ofShape[s] as number[]).filter((e) => (edges[e] as Edge).radii.length === 0);
    let [best, bestDistance] = [polygons[0] as number, Infinity];
    for (const e of polygons) {
      const d = distance(pointAt(edges[e] as Edge, positionOf(edges[e] as Edge, q)), q);
      if (d < bestDistance) [best, bestDistance] = [e, d];
    }
    return best;
  };
  // the edge along which the contour goes, seen at `q` outside the zone, `inner` being just inside it: of the shape
  // drawn on top at `q`, unless it is also on top at `inner`, where it has the colour of the zone (a smoothed edge, an
  // area painted already): `same`. But the shape that gives the zone its colour (`source`) borders it by its own edge
  // between the two: its line around its inside, the edge of its inside where nothing of it is outside, or, from
  // inside its ink, the outside of that ink (`out`). `null` when nothing is there.
  const ownerAt = (q: ScreenPoint, inner: ScreenPoint): number | { readonly out: number } | "same" | null => {
    for (let s = shapes.length - 1; s >= 0; s--) {
      const [outside, inside] = [covering(s, q), covering(s, inner)];
      if (outside === null && inside === null) continue;
      const own = ofShape[s] as number[];
      if (inside === null) return outside === "line" ? (own[0] as number) : polygonNear(s, q);
      if (inside === outside || s !== source) return "same";
      if (inside === "line") return { out: s };
      return outside === "line" ? (own[0] as number) : polygonNear(s, q);
    }
    return null;
  };

  // whether a point is in the ink of a shape, or less than half a pixel from it
  const nearInk = (s: number, q: ScreenPoint): boolean => {
    const shape = shapes[s] as Shape;
    return shape.line.length > 0 && inLine(shape.line, shape.radii.map((r) => r + 0.5), q);
  };
  const borders = new Set<number>();
  const holding = new Set<number>();
  const contours: ScreenPoint[][] = [];
  let explained = true;
  for (const loop of traceContours(width, height, zone.mask)) {
    const n = loop.length;
    const points = loop.map((p) => ({ x: p.x * scale, y: p.y * scale }));
    // each point moved outwards by `OUT_PIXELS`
    const outwards: ScreenPoint[] = [];
    const labels: Label[] = loop.map((p, i) => {
      // outwards: on the left of the way the contour goes (the zone is on its right)
      const [before, after] = [loop[(i + n - 1) % n] as ScreenPoint, loop[(i + 1) % n] as ScreenPoint];
      const [tx, ty] = [after.x - before.x, after.y - before.y];
      const length = Math.hypot(tx, ty) || 1;
      const [nx, ny] = [ty / length, -tx / length];
      outwards.push({ x: p.x * scale + nx * OUT_PIXELS, y: p.y * scale + ny * OUT_PIXELS });
      if (p.x === 0 || p.y === 0 || p.x === width || p.y === height) return { kind: "screen" };
      // as far as the zone may have stopped from the borders, closing the gaps
      const inner = { x: (p.x - nx * 0.5) * scale, y: (p.y - ny * 0.5) * scale };
      for (let by = 0.5; by <= zone.reach + 3; by += 0.5) {
        const edge = ownerAt({ x: (p.x + nx * by) * scale, y: (p.y + ny * by) * scale }, inner);
        if (typeof edge === "number") return { kind: "edge", edge };
        if (edge !== null && edge !== "same") return { kind: "out", shape: edge.out };
      }
      return { kind: "free" };
    });
    for (const label of labels) {
      if (label.kind === "edge") borders.add((edges[label.edge] as Edge).shape);
      if (label.kind === "out") [borders, holding].forEach((set) => set.add(label.shape));
    }
    const contour = explained ? exactLoop(points, labels, edges, screen, outwards, nearInk) : null;
    if (contour === null) {
      explained = false;
      continue;
    }
    const clean = cleaned(contour);
    if (clean.length >= 3 && Math.abs(signedArea(clean)) > 1e-3) contours.push(clean);
  }
  return { contours: explained && matches(zone, contours) ? contours : null, borders, holding };
}

const sameLabel = (a: Label, b: Label): boolean =>
  a.kind === b.kind && (a.kind !== "edge" || a.edge === (b as typeof a).edge) && (a.kind !== "out" || a.shape === (b as typeof a).shape);

/**
 * The exact contour of one contour on the pixels, its points labelled; `null` when it cannot be made. Along the ink
 * that holds the zone (`out`), it goes through the points moved outwards (`outwards`) that are not near that ink
 * (`nearInk`), on edges of their own, added to `edges`.
 */
function exactLoop(
  points: readonly ScreenPoint[],
  labels: readonly Label[],
  edges: Edge[],
  screen: number,
  outwards: readonly ScreenPoint[],
  nearInk: (shape: number, q: ScreenPoint) => boolean,
): ScreenPoint[] | null {
  const n = points.length;
  // a few pixels of one thing between two pixels of another: noise of the drawing, they go with what is around them
  const smoothed = [...labels];
  for (let i = 0; i < n; i++) {
    const [before, here, after] = [smoothed[(i + n - 1) % n] as Label, smoothed[i] as Label, labels[(i + 1) % n] as Label];
    if (!sameLabel(before, here) && sameLabel(before, after) && before.kind === "edge" && here.kind !== "screen") smoothed[i] = before;
  }
  // at the tip of a narrow notch of the page in the ink that holds the zone, the ink across is too close to tell the
  // edge: a few points that nothing explains between two points along the outside of the same ink go along it too
  for (let i = 0; i < n; i++) {
    const before = smoothed[(i + n - 1) % n] as Label;
    if (before.kind !== "out" || (smoothed[i] as Label).kind !== "free") continue;
    let k = i;
    while (k - i < NOTCH_POINTS && (smoothed[k % n] as Label).kind === "free") k += 1;
    if (sameLabel(smoothed[k % n] as Label, before)) for (let j = i; j < k; j++) smoothed[j % n] = before;
  }
  // along the screen: along its edge
  for (let i = 0; i < n; i++) if ((smoothed[i] as Label).kind === "screen") smoothed[i] = { kind: "edge", edge: screen };
  // the runs of points of one label; the loop is cut where the label changes
  const change = smoothed.findIndex((label, i) => !sameLabel(label, smoothed[(i + n - 1) % n] as Label));
  const runs: { label: Label; points: ScreenPoint[]; outwards: ScreenPoint[] }[] = [];
  // the whole contour along one thing: from anywhere
  const start = Math.max(0, change);
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n;
    const label = smoothed[i] as Label;
    const last = runs[runs.length - 1];
    if (last !== undefined && sameLabel(last.label, label)) {
      last.points.push(points[i] as ScreenPoint);
      last.outwards.push(outwards[i] as ScreenPoint);
    } else runs.push({ label, points: [points[i] as ScreenPoint], outwards: [outwards[i] as ScreenPoint] });
  }

  // the pieces along the edges (none along a gap closed: the contour comes across), cut where a run jumps from a part
  // of its edge to another (a stroke crossing itself, its ends overlapping). Round the end of an open line, a piece
  // goes there and back: a spike, taken out at the end.
  const parts: Piece[] = [];
  for (const run of runs) {
    if (run.label.kind === "out") {
      // along the outside of the ink that holds the zone: through its points moved outwards, but those moved into it (at
      // the tip of a notch of the page, moved towards its end)
      const closed = runs.length === 1;
      const { shape } = run.label;
      const kept = run.points.map((_, k) => k).filter((k) => !nearInk(shape, run.outwards[k] as ScreenPoint));
      // all of them: a hole of the page in that ink too small to go round 2 pixels outside it. The zone goes over
      // it, and paints only that ink: nothing there.
      if (kept.length === 0) {
        if (closed) return [];
        continue;
      }
      // (where the line folds on itself, in a narrow notch of the page, a loop of it is page: the area paints only ink)
      const points = kept.map((k) => run.outwards[k] as ScreenPoint);
      const line = closed ? [...points, points[0] as ScreenPoint] : points.length === 1 ? [points[0] as ScreenPoint, points[0] as ScreenPoint] : points;
      edges.push({ shape: run.label.shape, points: line, radii: [], closed, arcs: arcsOf(line) });
      parts.push({ edge: edges.length - 1, from: 0, travel: line.length - 1 });
      continue;
    }
    if (run.label.kind !== "edge") continue;
    const edge = edges[run.label.edge] as Edge;
    const at = run.points.map((p) => positionOf(edge, p));
    let [from, total] = [at[0] as number, 0];
    for (let j = 1; j < at.length; j++) {
      const [previous, position] = [at[j - 1] as number, at[j] as number];
      if (jumps(edge, previous, position, distance(run.points[j - 1] as ScreenPoint, run.points[j] as ScreenPoint))) {
        parts.push({ edge: run.label.edge, from, travel: total });
        [from, total] = [position, 0];
      } else total += step(edge, previous, position);
    }
    parts.push({ edge: run.label.edge, from, travel: total });
  }
  if (parts.length === 0) return null;

  // where two pieces along edges meet: where the lines cross, or across, between their closest points
  for (let k = 0; k < parts.length; k++) {
    const [a, b] = [parts[k] as Piece, parts[(k + 1) % parts.length] as Piece];
    const [first, second] = [edges[a.edge] as Edge, edges[b.edge] as Edge];
    const end = toOf(first, a);
    // round the end of a line, or on along it
    if (a.edge === b.edge && !jumps(first, end, b.from, 1)) {
      a.travel += step(first, end, b.from);
      continue;
    }
    const meeting = meet(first, end, second, b.from, a.edge === b.edge);
    if (meeting === null) return null;
    a.travel += step(first, end, meeting[0]);
    b.travel -= step(second, b.from, meeting[1]);
    b.from = meeting[1];
  }

  const out: ScreenPoint[] = [];
  for (const part of parts) out.push(...walk(edges[part.edge] as Edge, part));
  return out;
}

/**
 * Whether the contour, going `moved` pixels from a point to the next, goes from a position on its edge to another so
 * far along it that it went to another part of the edge.
 */
function jumps(edge: Edge, from: number, to: number, moved: number): boolean {
  return arcBetween(edge, from, to) > 3 * moved + 2 * Math.max(radiusAt(edge, from), radiusAt(edge, to)) + 3;
}

/** Where a piece ends on its edge. */
function toOf(edge: Edge, piece: Piece): number {
  const to = piece.from + piece.travel;
  if (!edge.closed) return to;
  const length = lengthOf(edge);
  return ((to % length) + length) % length;
}

/** The points of a piece, from its beginning to its end, with the points of its edge between. */
function walk(edge: Edge, piece: Piece): ScreenPoint[] {
  const length = lengthOf(edge);
  const { from } = piece;
  const to = from + piece.travel;
  const out = [pointAt(edge, from)];
  const at = (k: number): ScreenPoint => edge.points[edge.closed ? ((k % length) + length) % length : k] as ScreenPoint;
  if (to >= from) for (let k = Math.floor(from) + 1; k < to; k++) out.push(at(k));
  else for (let k = Math.ceil(from) - 1; k > to; k--) out.push(at(k));
  out.push(pointAt(edge, edge.closed ? ((to % length) + length) % length : to));
  return out;
}

/**
 * Where the contour leaves an edge near position `a` and takes another near `b`: where they cross, close to there, or
 * else their closest points. On the same edge (a gap between two parts of one stroke), only parts away from each
 * other along it count.
 */
function meet(first: Edge, a: number, second: Edge, b: number, same: boolean): [number, number] | null {
  const [pa, pb] = [pointAt(first, a), pointAt(second, b)];
  const middle = lerp(pa, pb, 0.5);
  const reach = distance(pa, pb) / 2 + 2 * (radiusAt(first, a) + radiusAt(second, b)) + 4;
  const near = (edge: Edge): number[] => {
    const found: number[] = [];
    for (let i = 0; i < lengthOf(edge); i++) {
      const [p, q] = [edge.points[i] as ScreenPoint, edge.points[i + 1] as ScreenPoint];
      if (distance(lerp(p, q, along(p, q, middle)), middle) <= reach) found.push(i);
    }
    return found;
  };
  const [ones, others] = [near(first), near(second)];
  // on the same edge, only parts far from each other along it: not the neighbours of a point
  const apart = (i: number, j: number): boolean => !same || arcBetween(first, i + 0.5, j + 0.5) > 2 * reach;
  let crossing: { at: [number, number]; d: number } | null = null;
  let closest: { at: [number, number]; d: number } | null = null;
  for (const i of ones) {
    for (const j of others) {
      if (!apart(i, j)) continue;
      const [p, q] = [first.points[i] as ScreenPoint, first.points[i + 1] as ScreenPoint];
      const [r, s] = [second.points[j] as ScreenPoint, second.points[j + 1] as ScreenPoint];
      const cross = crossingOf(p, q, r, s);
      if (cross !== null) {
        const d = distance(lerp(p, q, cross[0]), middle);
        if (crossing === null || d < crossing.d) crossing = { at: [i + cross[0], j + cross[1]], d };
      } else if (crossing === null) {
        const [t, u, d] = closestOf(p, q, r, s);
        if (closest === null || d < closest.d - 1e-9) closest = { at: [i + t, j + u], d };
      }
    }
  }
  const found = crossing?.at ?? closest?.at ?? null;
  // on the same edge, each end of the meeting goes to the piece it is near
  if (found !== null && same && arcBetween(first, found[1], a) + arcBetween(first, found[0], b) < arcBetween(first, found[0], a) + arcBetween(first, found[1], b)) {
    return [found[1], found[0]];
  }
  return found;
}

/** Where two segments cross, as fractions along each; `null` if they do not (or are parallel). */
function crossingOf(p: ScreenPoint, q: ScreenPoint, r: ScreenPoint, s: ScreenPoint): [number, number] | null {
  const [ux, uy, vx, vy] = [q.x - p.x, q.y - p.y, s.x - r.x, s.y - r.y];
  const denominator = ux * vy - uy * vx;
  if (denominator === 0) return null;
  const [wx, wy] = [r.x - p.x, r.y - p.y];
  const t = (wx * vy - wy * vx) / denominator;
  const u = (wx * uy - wy * ux) / denominator;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [t, u] : null;
}

/** The closest points of two segments that do not cross, as fractions along each, and their distance. */
function closestOf(p: ScreenPoint, q: ScreenPoint, r: ScreenPoint, s: ScreenPoint): [number, number, number] {
  const candidates: [number, number][] = [
    [0, along(r, s, p)],
    [1, along(r, s, q)],
    [along(p, q, r), 0],
    [along(p, q, s), 1],
  ];
  let best: [number, number, number] = [0, 0, Infinity];
  for (const [t, u] of candidates) {
    const d = distance(lerp(p, q, t), lerp(r, s, u));
    if (d < best[2]) best = [t, u, d];
  }
  return best;
}

/**
 * A closed contour without its repeated points, the points on a straight line between their neighbours, and its
 * spikes (where it goes straight back the way it came).
 */
export function cleaned(contour: readonly ScreenPoint[]): ScreenPoint[] {
  let points = [...contour];
  for (let changed = true; changed && points.length >= 3; ) {
    changed = false;
    const kept: ScreenPoint[] = [];
    for (const p of points) {
      const last = kept[kept.length - 1];
      if (last !== undefined && distance(last, p) < 1e-9) {
        changed = true;
        continue;
      }
      kept.push(p);
    }
    while (kept.length > 1 && distance(kept[0] as ScreenPoint, kept[kept.length - 1] as ScreenPoint) < 1e-9) {
      kept.pop();
      changed = true;
    }
    const out: ScreenPoint[] = [];
    const m = kept.length;
    for (let i = 0; i < m; i++) {
      const [a, b, c] = [kept[(i + m - 1) % m] as ScreenPoint, kept[i] as ScreenPoint, kept[(i + 1) % m] as ScreenPoint];
      const [ux, uy, vx, vy] = [b.x - a.x, b.y - a.y, c.x - b.x, c.y - b.y];
      const straight = Math.abs(ux * vy - uy * vx) <= 1e-9 * (Math.hypot(ux, uy) * Math.hypot(vx, vy) + 1e-12);
      if (straight && m > 3) {
        changed = true;
        continue;
      }
      out.push(b);
    }
    points = out;
  }
  return points;
}

function signedArea(contour: readonly ScreenPoint[]): number {
  let twice = 0;
  for (let i = 0; i < contour.length; i++) {
    const [p, q] = [contour[i] as ScreenPoint, contour[(i + 1) % contour.length] as ScreenPoint];
    twice += p.x * q.y - q.x * p.y;
  }
  return twice / 2;
}

/**
 * Whether exact contours match the zone on the pixels: they take in all its pixels, and nothing else but the ink of
 * the borders, except near the borders, where the gaps were closed and the zone came back to them (pixels in the
 * middle of a pixel: their centres count).
 */
function matches(zone: BucketZone, contours: readonly (readonly ScreenPoint[])[]): boolean {
  const { width, height, scale, mask, border, reach } = zone;
  const inside = rasterized(width, height, scale, contours);
  const distances = squaredDistances(width, height, border);
  const near = (reach + 1.5) ** 2;
  for (let i = 0; i < width * height; i++) {
    if ((distances[i] as number) <= near) continue;
    if (mask[i] === 1 && inside[i] === 0) return false;
    if (mask[i] === 0 && inside[i] === 1 && border[i] === 0) return false;
  }
  return true;
}

/** 1 for each pixel whose centre is inside the contours (even-odd), the contours in screen pixels. */
export function rasterized(width: number, height: number, scale: number, contours: readonly (readonly ScreenPoint[])[]): Uint8Array {
  const out = new Uint8Array(width * height);
  const segments: [number, number, number, number][] = [];
  for (const contour of contours) {
    for (let i = 0; i < contour.length; i++) {
      const [p, q] = [contour[i] as ScreenPoint, contour[(i + 1) % contour.length] as ScreenPoint];
      if (p.y !== q.y) segments.push([p.x / scale, p.y / scale, q.x / scale, q.y / scale]);
    }
  }
  for (let y = 0; y < height; y++) {
    const cy = y + 0.5;
    const xs: number[] = [];
    for (const [x0, y0, x1, y1] of segments) {
      if (y0 > cy !== y1 > cy) xs.push(x0 + ((cy - y0) * (x1 - x0)) / (y1 - y0));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(0, Math.ceil((xs[k] as number) - 0.5));
      const to = Math.min(width - 1, Math.ceil((xs[k + 1] as number) - 0.5) - 1);
      for (let x = from; x <= to; x++) out[y * width + x] = 1;
    }
  }
  return out;
}

/** A run of points of a section of a stroke, from `from` to `to`, both included: what an area copies of its ink. */
export interface InkRun {
  readonly section: number;
  readonly from: number;
  readonly to: number;
}

/** How close the ink of a segment comes to contours, in pixels: 0 where it crosses one, or is inside them. */
function gapTo(contours: readonly (readonly ScreenPoint[])[], a: ScreenPoint, b: ScreenPoint, within: number): number {
  if (inPolygons(contours, a) || inPolygons(contours, b)) return 0;
  const [x0, x1, y0, y1] = [Math.min(a.x, b.x) - within, Math.max(a.x, b.x) + within, Math.min(a.y, b.y) - within, Math.max(a.y, b.y) + within];
  let least = Infinity;
  for (const contour of contours) {
    for (let i = 0; i < contour.length; i++) {
      const [p, q] = [contour[i] as ScreenPoint, contour[(i + 1) % contour.length] as ScreenPoint];
      if (Math.max(p.x, q.x) < x0 || Math.min(p.x, q.x) > x1 || Math.max(p.y, q.y) < y0 || Math.min(p.y, q.y) > y1) continue;
      if (crossingOf(a, b, p, q) !== null) return 0;
      least = Math.min(least, closestOf(a, b, p, q)[2]);
    }
  }
  return least;
}

/** How near the zone the ink of a stroke must come for the zone to copy it, in pixels beyond its edge. */
const COPY_REACH = 2;

/**
 * What a zone copies of the ink of a stroke, so as to take it away (see `InkCopy`): in each section, the points of
 * the segments whose ink comes within `COPY_REACH` pixels of its contours (or inside them), and one more point on
 * each side, so that the round ends of the copy are away from the zone (they are not cut as the stroke is). A section
 * ends as the stroke is cut there: its ends are copied as they are. Empty for a shape without a line.
 */
export function inkRuns(shape: Shape, contours: readonly (readonly ScreenPoint[])[]): InkRun[] {
  const runs: InkRun[] = [];
  const { line, radii, at } = shape;
  for (let start = 0; start < line.length; ) {
    const section = (at[start] as readonly [number, number])[0];
    let end = start;
    while (end + 1 < line.length && (at[end + 1] as readonly [number, number])[0] === section) end++;
    const first = (at[start] as readonly [number, number])[1];
    const near = (k: number): boolean => {
      const [a, b] = [line[k] as ScreenPoint, line[Math.min(k + 1, end)] as ScreenPoint];
      const reach = Math.max(radii[k] as number, radii[Math.min(k + 1, end)] as number) + COPY_REACH;
      return gapTo(contours, a, b, reach) <= reach;
    };
    // the segments from point k to point k + 1 of the section (a section of one point: that point)
    let run: [number, number] | null = null;
    const close = (): void => {
      if (run === null) return;
      runs.push({ section, from: first + Math.max(0, run[0] - 1 - start), to: first + Math.min(end - start, run[1] + 2 - start) });
      run = null;
    };
    for (let k = start; k <= Math.max(start, end - 1); k++) {
      if (!near(k)) close();
      else if (run === null) run = [k, k];
      else run[1] = k;
    }
    close();
    start = end + 1;
  }
  // runs of one section that overlap or touch, as one
  const merged: InkRun[] = [];
  for (const each of runs) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.section === each.section && each.from <= last.to) merged[merged.length - 1] = { ...last, to: Math.max(last.to, each.to) };
    else merged.push(each);
  }
  return merged;
}
