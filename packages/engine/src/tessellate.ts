/**
 * The ink of a stroke as convex polygons, for a renderer that fills triangles (WebGL).
 *
 * The outline of a stroke is a union of convex shapes: the hull of the discs of each pair of consecutive points (a
 * tapered capsule), or a disc for a single point (see `outline.ts`). `capsulePolygon` makes one of them a convex
 * polygon, with the same tangents, its round ends replaced by chords that stay within `tolerance` of the true arcs:
 * every corner is on the true outline, every chord is inside it, at most `tolerance` away. `strokePolygons` cuts the
 * same union into lighter convex pieces, which do not draw every round end twice. A convex polygon is filled as a fan
 * of triangles from any of its corners.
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

const TAU = 2 * Math.PI;

/**
 * The body of the hull of the discs at `a` and `b`, between its two outer tangents: their normals are at `theta ± phi`,
 * and they touch the first disc at `a[0]` (`theta + phi`) and `a[1]` (`theta − phi`), the second at `b[0]` and `b[1]`.
 * `null` when one disc contains the other.
 */
interface Body {
  readonly theta: number;
  readonly phi: number;
  readonly a: readonly [PolygonCorner, PolygonCorner];
  readonly b: readonly [PolygonCorner, PolygonCorner];
}

function bodyOf(a: OutlinePoint, b: OutlinePoint): Body | null {
  const [r1, r2] = [a.width / 2, b.width / 2];
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const distance = Math.hypot(dx, dy);
  if (distance <= Math.abs(r1 - r2)) return null;
  const theta = Math.atan2(dy, dx);
  const phi = Math.acos(Math.min(1, Math.max(-1, (r1 - r2) / distance)));
  const on = (p: OutlinePoint, r: number, angle: number): PolygonCorner => ({ x: p.x + r * Math.cos(angle), y: p.y + r * Math.sin(angle) });
  return { theta, phi, a: [on(a, r1, theta + phi), on(a, r1, theta - phi)], b: [on(b, r2, theta + phi), on(b, r2, theta - phi)] };
}

/** The parts of two arcs (`[start, span]`, spans from 0 to 2π, in radians) that are in both: none, one or two arcs. */
function arcsInBoth(s1: number, l1: number, s2: number, l2: number): [number, number][] {
  const d = (((s2 - s1) % TAU) + TAU) % TAU; // where the second starts, along the first
  const out: [number, number][] = [];
  const end = Math.min(l1, d + l2);
  if (end > d + 1e-12) out.push([s1 + d, end - d]);
  const wrapped = Math.min(l1, d + l2 - TAU); // the part of the second past a full turn, from the start of the first
  if (wrapped > 1e-12) out.push([s1, wrapped]);
  return out;
}

/** The corners of an arc around `p` from `first` to `last` (both given, on the circle), `span` radians from `from`. */
function arcCorners(p: OutlinePoint, r: number, from: number, span: number, first: PolygonCorner, last: PolygonCorner, tolerance: number): PolygonCorner[] {
  const n = arcChords(r, span, tolerance);
  const out = [first];
  for (let k = 1; k < n; k++) out.push({ x: p.x + r * Math.cos(from + (span * k) / n), y: p.y + r * Math.sin(from + (span * k) / n) });
  out.push(last);
  return out;
}

/**
 * The ink of a stroke through `points` as convex polygons, a disc for a single point. Each pair of consecutive points
 * gives a quadrilateral between the outer tangents of their discs (the body of their capsule); each point gives what
 * the bodies on either side leave of its disc: its round end at the ends of the stroke, and at a turn (or where the
 * stroke is wider than on either side) the polygon through the points where the bodies touch its circle and along the
 * arcs between them that no body covers. A straight stroke of even width has nothing at its points. Where one disc
 * contains the other, that pair gives the bigger disc. The union is that of the capsules (`capsulePolygon`), with
 * about a tenth of the corners; neighbouring pieces share the very same corners where they meet, or overlap.
 */
export function strokePolygons(points: readonly OutlinePoint[], tolerance: number): PolygonCorner[][] {
  const first = points[0];
  if (first === undefined) return [];
  if (points.length === 1) return [discPolygon(first.x, first.y, first.width / 2, tolerance)];
  const polygons: PolygonCorner[][] = [];
  const bodies: (Body | null)[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const [a, b] = [points[i] as OutlinePoint, points[i + 1] as OutlinePoint];
    const body = bodyOf(a, b);
    bodies.push(body);
    if (body !== null) polygons.push([body.a[0], body.b[0], body.b[1], body.a[1]]);
    else {
      const bigger = a.width >= b.width ? a : b;
      polygons.push(discPolygon(bigger.x, bigger.y, bigger.width / 2, tolerance));
    }
  }
  points.forEach((p, i) => {
    const r = p.width / 2;
    const before = i > 0 ? (bodies[i - 1] ?? null) : null; // ends at p
    const after = bodies[i] ?? null; // starts at p
    if (before !== null && after !== null) {
      // the body before covers the arc behind its chord at p, the body after the arc ahead of its chord at p
      const gaps = arcsInBoth(before.theta - before.phi, 2 * before.phi, after.theta + after.phi, TAU - 2 * after.phi);
      if (gaps.length === 0) return;
      const around: { readonly angle: number; readonly corner: PolygonCorner }[] = [
        { angle: before.theta + before.phi, corner: before.b[0] },
        { angle: before.theta - before.phi, corner: before.b[1] },
        { angle: after.theta + after.phi, corner: after.a[0] },
        { angle: after.theta - after.phi, corner: after.a[1] },
      ];
      for (const [from, span] of gaps) {
        const n = arcChords(r, span, tolerance);
        for (let k = 1; k < n; k++) {
          const angle = from + (span * k) / n;
          around.push({ angle, corner: { x: p.x + r * Math.cos(angle), y: p.y + r * Math.sin(angle) } });
        }
      }
      const turn = (angle: number): number => (((angle - before.theta) % TAU) + TAU) % TAU;
      around.sort((u, v) => turn(u.angle) - turn(v.angle));
      const corners: PolygonCorner[] = [];
      for (const { corner } of around) {
        const last = corners[corners.length - 1];
        if (last === undefined || last.x !== corner.x || last.y !== corner.y) corners.push(corner);
      }
      if (corners.length >= 3) polygons.push(corners);
    } else if (before !== null) {
      // the round end of the stroke ahead of the last body
      polygons.push(arcCorners(p, r, before.theta - before.phi, 2 * before.phi, before.b[1], before.b[0], tolerance));
    } else if (after !== null) {
      // the round end behind the first body
      polygons.push(arcCorners(p, r, after.theta + after.phi, TAU - 2 * after.phi, after.a[0], after.a[1], tolerance));
    }
  });
  return polygons;
}
