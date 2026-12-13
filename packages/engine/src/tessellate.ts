/**
 * The ink of a stroke as convex polygons, for a renderer that fills triangles (WebGL).
 *
 * The outline of a stroke is a union of convex shapes: the hull of the discs of each pair of consecutive points (a
 * tapered capsule), or a disc for a single point (see `outline.ts`). Each becomes one convex polygon here, with the
 * same tangents, its round ends replaced by chords that stay within `tolerance` of the true arcs: every corner is on
 * the true outline, every chord is inside it, at most `tolerance` away. A convex polygon is filled as a fan of
 * triangles from any of its corners.
 *
 * The same polygons must make the ink and, later, the edge of an area along that ink (B2): two shapes meet without a
 * seam only when their edges are the very same segments.
 */

import type { OutlinePoint } from "./outline";

export interface PolygonCorner {
  readonly x: number;
  readonly y: number;
}

/** The fewest chords that replace an arc of this radius and span (radians) within `tolerance`: at least `least`. */
export function arcChords(radius: number, span: number, tolerance: number, least = 1): number {
  if (!(radius > tolerance)) return Math.max(least, Math.ceil(span / Math.PI));
  // a chord over an angle θ is at most r · (1 − cos(θ / 2)) from its arc
  const widest = 2 * Math.acos(1 - tolerance / radius);
  return Math.max(least, Math.ceil(span / widest - 1e-9));
}

/** Pushes the corners of an arc of a circle from angle `from`, turning by `span` (radians, positive), ends included. */
function pushArc(out: PolygonCorner[], cx: number, cy: number, radius: number, from: number, span: number, tolerance: number, least: number): void {
  const n = arcChords(radius, span, tolerance, least);
  for (let i = 0; i <= n; i++) {
    const angle = i === n ? from + span : from + (span * i) / n;
    out.push({ x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) });
  }
}

/** A disc as a convex polygon: at least 8 corners, its chords within `tolerance` of its circle. */
export function discPolygon(cx: number, cy: number, radius: number, tolerance: number): PolygonCorner[] {
  const out: PolygonCorner[] = [];
  pushArc(out, cx, cy, radius, 0, 2 * Math.PI, tolerance, 8);
  out.pop(); // the last corner is the first one again
  return out;
}

/**
 * The hull of the discs centred on `a` and `b` (their diameters are their widths) as a convex polygon: the two outer
 * tangents, as in `pushCapsule`, and the arcs between them replaced by chords within `tolerance`. The bigger disc
 * when one contains the other.
 */
export function capsulePolygon(a: OutlinePoint, b: OutlinePoint, tolerance: number): PolygonCorner[] {
  const r1 = a.width / 2;
  const r2 = b.width / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const distance = Math.hypot(dx, dy);
  if (distance <= Math.abs(r1 - r2)) return r1 >= r2 ? discPolygon(a.x, a.y, r1, tolerance) : discPolygon(b.x, b.y, r2, tolerance);
  // the outer tangents have their normals at `theta ± phi`, with cos(phi) = (r1 − r2) / distance
  const theta = Math.atan2(dy, dx);
  const phi = Math.acos(Math.min(1, Math.max(-1, (r1 - r2) / distance)));
  const out: PolygonCorner[] = [];
  // around the second disc, on the side the stroke is heading to, then around the first one, on the other side; each
  // arc starts and ends on a tangent, so the tangents are the edges between them
  pushArc(out, b.x, b.y, r2, theta - phi, 2 * phi, tolerance, 1);
  pushArc(out, a.x, a.y, r1, theta + phi, 2 * Math.PI - 2 * phi, tolerance, 1);
  return out;
}

/** The ink of a stroke through `points` as convex polygons, one for each pair of consecutive points, or one disc. */
export function strokePolygons(points: readonly OutlinePoint[], tolerance: number): PolygonCorner[][] {
  const first = points[0];
  if (first === undefined) return [];
  if (points.length === 1) return [discPolygon(first.x, first.y, first.width / 2, tolerance)];
  const polygons: PolygonCorner[][] = [];
  for (let i = 0; i + 1 < points.length; i++) polygons.push(capsulePolygon(points[i] as OutlinePoint, points[i + 1] as OutlinePoint, tolerance));
  return polygons;
}
