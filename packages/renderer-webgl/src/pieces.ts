/**
 * The pieces of a stroke whose ink changes along it, as convex polygons: each run of points of the same ink as one
 * shape of that ink, and each capsule between two different inks with a gradient along its axis; then the part of each
 * of these capsules between its two points (its body), so that the round end of a capsule does not cover the gradient
 * of the one before; and at each point between two of them, the corner on the outer side of the turn, which neither
 * body covers, in the ink of the point. Drawn in this order, each piece over the ones before (see `Painter.fill`).
 */

import {
  type Camera,
  type Ink,
  type LocalPoint,
  type PathCommand,
  type PlacedSection,
  type PolygonCorner,
  type Viewport,
  arcChords,
  capsulePolygon,
  farAxis,
  farPieces,
  mixInks,
  sameInk,
  strokePolygons,
} from "@eurekanvas/engine";

/** A gradient between two inks along an axis; `range` says where its ends are along the ink, from 0 to 1. */
export interface InkGradient {
  readonly from: PolygonCorner;
  readonly to: PolygonCorner;
  readonly range: readonly [number, number];
  readonly a: Ink;
  readonly b: Ink;
}

export interface Piece {
  /** Convex polygons, in the section's units, or in those of the screen for a section seen from very deep. */
  readonly polygons: readonly (readonly PolygonCorner[])[];
  readonly paint: Ink | InkGradient;
}

/** The polygons of path commands made of `M`, `L` and `Z` only (an outline cut to the screen). */
export function polygonsOf(commands: readonly PathCommand[]): PolygonCorner[][] {
  const polygons: PolygonCorner[][] = [];
  for (const command of commands) {
    if (command.type === "M") polygons.push([{ x: command.x, y: command.y }]);
    else if (command.type === "L") polygons[polygons.length - 1]?.push({ x: command.x, y: command.y });
  }
  return polygons;
}

/** The part of a convex polygon where `(p − origin) · direction` is at least `from` and at most `to`. */
export function withinBand(polygon: readonly PolygonCorner[], origin: PolygonCorner, direction: PolygonCorner, from: number, to: number): PolygonCorner[] {
  const cut = (points: readonly PolygonCorner[], keep: (value: number) => number): PolygonCorner[] => {
    const kept: PolygonCorner[] = [];
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length] as PolygonCorner;
      const [vp, vq] = [keep((p.x - origin.x) * direction.x + (p.y - origin.y) * direction.y), keep((q.x - origin.x) * direction.x + (q.y - origin.y) * direction.y)];
      if (vp >= 0) kept.push(p);
      if ((vp > 0 && vq < 0) || (vp < 0 && vq > 0)) {
        const t = vp / (vp - vq);
        kept.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      }
    });
    return kept;
  };
  return cut(cut(polygon, (value) => value - from), (value) => to - value);
}

/** The trapezoid across the two points of capsule `a`–`b`, as wide as the stroke at each: the capsule contains it. */
function bodyPolygon(a: LocalPoint, b: LocalPoint): PolygonCorner[] {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(length > 0)) return [];
  const [nx, ny] = [-(b.y - a.y) / length, (b.x - a.x) / length];
  return [
    { x: a.x + (nx * a.width) / 2, y: a.y + (ny * a.width) / 2 },
    { x: b.x + (nx * b.width) / 2, y: b.y + (ny * b.width) / 2 },
    { x: b.x - (nx * b.width) / 2, y: b.y - (ny * b.width) / 2 },
    { x: a.x - (nx * a.width) / 2, y: a.y - (ny * a.width) / 2 },
  ];
}

/**
 * The corner at point `p` between `a` and `b`, on the outer side of the turn: the sector of its disc between the lines
 * across the two capsules at that point. Empty where the stroke does not turn.
 */
function cornerPolygon(a: LocalPoint, p: LocalPoint, b: LocalPoint, tolerance: number): PolygonCorner[] {
  const [la, lb] = [Math.hypot(p.x - a.x, p.y - a.y), Math.hypot(b.x - p.x, b.y - p.y)];
  if (!(la > 0 && lb > 0)) return [];
  const d0 = { x: (p.x - a.x) / la, y: (p.y - a.y) / la };
  const d1 = { x: (b.x - p.x) / lb, y: (b.y - p.y) / lb };
  // the normals that point out of the turn: away from the next direction, and towards the previous one
  const [n0, n1] = [{ x: -d0.y, y: d0.x }, { x: -d1.y, y: d1.x }];
  const side0 = n0.x * d1.x + n0.y * d1.y;
  const side1 = n1.x * d0.x + n1.y * d0.y;
  if (side0 === 0 || side1 === 0) return [];
  const o0 = side0 < 0 ? n0 : { x: -n0.x, y: -n0.y };
  const o1 = side1 > 0 ? n1 : { x: -n1.x, y: -n1.y };
  const r = p.width / 2;
  const start = Math.atan2(o0.y, o0.x);
  const span = Math.atan2(o0.x * o1.y - o0.y * o1.x, o0.x * o1.x + o0.y * o1.y);
  const n = arcChords(r, Math.abs(span), tolerance);
  const out: PolygonCorner[] = [{ x: p.x, y: p.y }];
  for (let i = 0; i <= n; i++) {
    const angle = start + (span * i) / n;
    out.push(i === n ? { x: p.x + o1.x * r, y: p.y + o1.y * r } : { x: p.x + r * Math.cos(angle), y: p.y + r * Math.sin(angle) });
  }
  return out;
}

/** The pieces of a section whose points have the inks `inks`, in its own units, its arcs within `tolerance`. */
export function nearPieces(points: readonly LocalPoint[], inks: readonly Ink[], tolerance: number): Piece[] {
  const inkOf = (i: number): Ink => inks[Math.min(i, inks.length - 1)] as Ink;
  const last = points.length - 1;
  const early: Piece[] = [];
  const bodies = new Map<number, Piece>();
  const corners = new Map<number, Piece>();
  const changes = (j: number): boolean => j >= 0 && j < last && !sameInk(inkOf(j), inkOf(j + 1));
  let i = 0;
  while (i < points.length) {
    let j = i;
    while (j + 1 < points.length && sameInk(inkOf(j + 1), inkOf(i))) j += 1;
    // a point alone between two different inks is covered by the capsules on either side
    if (j > i || i === 0 || j === last) early.push({ polygons: strokePolygons(points.slice(i, j + 1), tolerance), paint: inkOf(i) });
    if (j + 1 < points.length) {
      const [a, b] = [points[j] as LocalPoint, points[j + 1] as LocalPoint];
      const paint: InkGradient = { from: a, to: b, range: [0, 1], a: inkOf(j), b: inkOf(j + 1) };
      early.push({ polygons: [capsulePolygon(a, b, tolerance)], paint });
      bodies.set(j, { polygons: [bodyPolygon(a, b)], paint });
    }
    i = j + 1;
  }
  for (let k = 1; k < last; k++) {
    if (changes(k - 1) || changes(k)) corners.set(k, { polygons: [cornerPolygon(points[k - 1] as LocalPoint, points[k] as LocalPoint, points[k + 1] as LocalPoint, tolerance)], paint: inkOf(k) });
  }
  return [...early, ...inOrder(last, bodies, corners)];
}

/** The bodies and the corners, in the order of the section: the corner at a point between the bodies on either side. */
function inOrder(last: number, bodies: ReadonlyMap<number, Piece>, corners: ReadonlyMap<number, Piece>): Piece[] {
  const out: Piece[] = [];
  for (let j = 0; j < last; j++) {
    const corner = corners.get(j);
    if (corner !== undefined) out.push(corner);
    const body = bodies.get(j);
    if (body !== undefined) out.push(body);
  }
  return out;
}

/** The pieces of a section seen from so deep that it is cut to the screen, in the coordinates of the screen. */
export function screenPieces(placed: PlacedSection, camera: Camera, viewport: Viewport): Piece[] {
  const inks = placed.inks as readonly Ink[];
  const inkOf = (i: number): Ink => inks[Math.min(i, inks.length - 1)] as Ink;
  const last = placed.section.points.length - 1;
  const changes = (j: number): boolean => j >= 0 && j < last && !sameInk(inkOf(j), inkOf(j + 1));
  const pieces = farPieces(placed, camera, viewport);
  const cut = new Map(pieces.map(({ capsule, commands }) => [capsule, polygonsOf(commands)]));
  // the axis of a capsule on the screen: where it starts, its direction, and how far along it a position `t` is
  const axes = new Map<number, { readonly from: PolygonCorner; readonly direction: PolygonCorner; readonly along: (t: number) => number } | null>();
  const axisOf = (j: number) => {
    if (!axes.has(j)) {
      const { from, to, tFrom, tTo } = farAxis(placed, camera, viewport, j);
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      axes.set(j, tTo > tFrom && length > 0 ? { from, direction: { x: (to.x - from.x) / length, y: (to.y - from.y) / length }, along: (t: number) => ((t - tFrom) / (tTo - tFrom)) * length } : null);
    }
    return axes.get(j) ?? null;
  };
  const early: Piece[] = [];
  const bodies = new Map<number, Piece>();
  const corners = new Map<number, Piece>();
  for (const [capsule, polygons] of cut) {
    const [a, b] = [inkOf(capsule), inkOf(capsule + 1)];
    if (sameInk(a, b)) {
      early.push({ polygons, paint: a });
      continue;
    }
    const { from, to, tFrom, tTo } = farAxis(placed, camera, viewport, capsule);
    const axis = axisOf(capsule);
    if (axis === null) {
      // seen from so deep that the ink does not change across the screen
      early.push({ polygons, paint: mixInks(a, b, (tFrom + tTo) / 2) });
      continue;
    }
    const paint: InkGradient = { from, to, range: [tFrom, tTo], a, b };
    early.push({ polygons, paint });
    // the part where t goes from 0 to 1 along the axis: between two lines across it
    bodies.set(capsule, { polygons: polygons.map((polygon) => withinBand(polygon, axis.from, axis.direction, axis.along(0), axis.along(1))), paint });
  }
  // the corner at point k: in the round start of capsule k, behind the line across it at k and past the line across
  // capsule k − 1 at k
  for (let k = 1; k < last; k++) {
    const polygons = cut.get(k);
    if (polygons === undefined || !cut.has(k - 1) || !(changes(k - 1) || changes(k))) continue;
    const [next, previous] = [axisOf(k), axisOf(k - 1)];
    if (next === null || previous === null) continue;
    const corner = polygons.map((polygon) => withinBand(withinBand(polygon, next.from, next.direction, -Infinity, next.along(0)), previous.from, previous.direction, previous.along(1), Infinity));
    corners.set(k, { polygons: corner, paint: inkOf(k) });
  }
  return [...early, ...inOrder(last, bodies, corners)];
}
