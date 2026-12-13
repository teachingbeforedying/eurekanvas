import { describe, expect, it } from "vitest";
import type { OutlinePoint } from "./outline";
import { type PolygonCorner, arcChords, capsulePolygon, discPolygon, strokePolygons } from "./tessellate";
import { at, createRandom } from "./test-utils";

/**
 * How far a point is outside the hull of the discs at `a` and `b`, negative inside: that hull is the union of the
 * discs in between (centres and radii interpolated), so this is the least, over them, of the distance to the centre
 * minus the radius, found by a fine search.
 */
function outside(q: PolygonCorner, a: OutlinePoint, b: OutlinePoint): number {
  let best = Infinity;
  const steps = 4000;
  let around = 0;
  const value = (t: number): number => Math.hypot(q.x - (a.x + (b.x - a.x) * t), q.y - (a.y + (b.y - a.y) * t)) - (a.width + (b.width - a.width) * t) / 2;
  for (let i = 0; i <= steps; i++) {
    const v = value(i / steps);
    if (v < best) [best, around] = [v, i / steps];
  }
  // refine around the best step
  let [lo, hi] = [Math.max(0, around - 1 / steps), Math.min(1, around + 1 / steps)];
  for (let k = 0; k < 60; k++) {
    const [m1, m2] = [lo + (hi - lo) / 3, hi - (hi - lo) / 3];
    if (value(m1) < value(m2)) hi = m2;
    else lo = m1;
  }
  return Math.min(best, value((lo + hi) / 2));
}

/** Whether a polygon is convex, its corners all turning the same way (straight runs allowed). */
function convex(polygon: readonly PolygonCorner[]): boolean {
  let sign = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [p, q, r] = [at(polygon, i), at(polygon, (i + 1) % polygon.length), at(polygon, (i + 2) % polygon.length)];
    const cross = (q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x);
    const scale = Math.hypot(q.x - p.x, q.y - p.y) * Math.hypot(r.x - q.x, r.y - q.y);
    if (Math.abs(cross) <= 1e-12 * scale) continue;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}

/** Checks that every corner is on the outline of the capsule and every edge within `tolerance` inside it. */
function expectWithin(polygon: readonly PolygonCorner[], a: OutlinePoint, b: OutlinePoint, tolerance: number): void {
  const size = Math.max(a.width, b.width, 1);
  for (const [i, p] of polygon.entries()) {
    expect(Math.abs(outside(p, a, b))).toBeLessThan(1e-9 * size);
    const q = at(polygon, (i + 1) % polygon.length);
    for (const s of [0.25, 0.5, 0.75]) {
      const m = { x: p.x + (q.x - p.x) * s, y: p.y + (q.y - p.y) * s };
      const d = outside(m, a, b);
      expect(d).toBeLessThan(1e-9 * size);
      expect(d).toBeGreaterThan(-tolerance - 1e-9 * size);
    }
  }
}

describe("arcChords", () => {
  it("takes the fewest chords that stay within the tolerance", () => {
    for (const [radius, span, tolerance] of [[100, 2 * Math.PI, 0.1], [7, Math.PI, 1 / 16], [3000, 0.3, 0.01]] as const) {
      const n = arcChords(radius, span, tolerance);
      const sag = (chords: number) => radius * (1 - Math.cos(span / chords / 2));
      expect(sag(n)).toBeLessThanOrEqual(tolerance * (1 + 1e-9));
      if (n > 1) expect(sag(n - 1)).toBeGreaterThan(tolerance);
    }
  });

  it("gives a tiny arc the least it may have, at least a chord for each half turn", () => {
    expect(arcChords(0.01, Math.PI, 0.1)).toBe(1);
    expect(arcChords(0.01, 2 * Math.PI, 0.1, 8)).toBe(8);
    expect(arcChords(0, 1.5 * Math.PI, 0.1)).toBe(2);
  });
});

describe("discPolygon", () => {
  it("is a convex polygon of at least 8 corners on the circle, within the tolerance", () => {
    const disc = { x: 3, y: -2, width: 40 };
    const polygon = discPolygon(3, -2, 20, 0.05);
    expect(polygon.length).toBe(arcChords(20, 2 * Math.PI, 0.05, 8));
    expect(convex(polygon)).toBe(true);
    expectWithin(polygon, disc, disc, 0.05);
    expect(discPolygon(0, 0, 0.001, 0.05).length).toBe(8);
  });
});

describe("capsulePolygon", () => {
  it("follows the hull of the two discs, its corners on it and its chords within the tolerance", () => {
    const random = createRandom(7);
    for (let k = 0; k < 40; k++) {
      const a = { x: random.next() * 100 - 50, y: random.next() * 100 - 50, width: random.next() * 30 };
      const b = { x: a.x + random.next() * 60 - 30, y: a.y + random.next() * 60 - 30, width: random.next() * 30 };
      const tolerance = [1, 0.1, 1 / 16][k % 3] as number;
      const polygon = capsulePolygon(a, b, tolerance);
      expect(convex(polygon)).toBe(true);
      expectWithin(polygon, a, b, tolerance);
    }
  });

  it("starts and ends its arcs on the outer tangents", () => {
    const [a, b] = [{ x: 0, y: 0, width: 20 }, { x: 100, y: 0, width: 10 }];
    const polygon = capsulePolygon(a, b, 0.01);
    // the tangents meet the line through the centres at x = 200, where the two radii shrink to nothing
    const onTangents = polygon.filter((p) => Math.abs(Math.abs(p.y) - Math.abs((200 - p.x) * Math.tan(Math.asin(10 / 200)))) < 1e-9);
    expect(onTangents.length).toBe(4);
  });

  it("is the bigger disc when it contains the other", () => {
    const [a, b] = [{ x: 0, y: 0, width: 40 }, { x: 5, y: 0, width: 10 }];
    expect(capsulePolygon(a, b, 0.1)).toEqual(discPolygon(0, 0, 20, 0.1));
    expect(capsulePolygon(b, a, 0.1)).toEqual(discPolygon(0, 0, 20, 0.1));
  });

  it("uses more corners where the ink is wider or the tolerance finer", () => {
    const [a, b] = [{ x: 0, y: 0, width: 10 }, { x: 50, y: 0, width: 10 }];
    const corners = (width: number, tolerance: number) => capsulePolygon({ ...a, width }, { ...b, width }, tolerance).length;
    expect(corners(100, 0.1)).toBeGreaterThan(corners(10, 0.1));
    expect(corners(10, 0.01)).toBeGreaterThan(corners(10, 0.1));
  });
});

/**
 * `outside`, faster: the distance to the centre minus the radius is convex along the capsule (a distance to a moving
 * point, minus a radius that changes evenly), so a ternary search finds its least.
 */
function outsideCapsule(q: PolygonCorner, a: OutlinePoint, b: OutlinePoint): number {
  const value = (t: number): number => Math.hypot(q.x - (a.x + (b.x - a.x) * t), q.y - (a.y + (b.y - a.y) * t)) - (a.width + (b.width - a.width) * t) / 2;
  let [lo, hi] = [0, 1];
  for (let k = 0; k < 80; k++) {
    const [m1, m2] = [lo + (hi - lo) / 3, hi - (hi - lo) / 3];
    if (value(m1) < value(m2)) hi = m2;
    else lo = m1;
  }
  return Math.min(value(0), value(1), value((lo + hi) / 2));
}

/** How far a point is outside the ink of a stroke (the union of its capsules), negative inside. */
function outsideStroke(q: PolygonCorner, points: readonly OutlinePoint[]): number {
  if (points.length === 1) return outsideCapsule(q, at(points, 0), at(points, 0));
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const [a, b] = [at(points, i), at(points, i + 1)];
    // far from this capsule: no need for the fine search
    const near = Math.min(Math.hypot(q.x - a.x, q.y - a.y), Math.hypot(q.x - b.x, q.y - b.y)) - Math.hypot(b.x - a.x, b.y - a.y) - Math.max(a.width, b.width);
    if (near > best) continue;
    best = Math.min(best, outsideCapsule(q, a, b));
  }
  return best;
}

/** Whether a point is in a convex polygon, edges included. */
function inConvex(q: PolygonCorner, polygon: readonly PolygonCorner[]): boolean {
  let sign = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [p, r] = [at(polygon, i), at(polygon, (i + 1) % polygon.length)];
    const cross = (r.x - p.x) * (q.y - p.y) - (r.y - p.y) * (q.x - p.x);
    if (Math.abs(cross) < 1e-12) continue;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}

const triangles = (polygons: readonly (readonly PolygonCorner[])[]): number => polygons.reduce((n, p) => n + p.length - 2, 0);

/** Strokes of every kind: straight, turning sharply, turning back, wider then thinner, a disc in another, points on each other. */
function strokes(): { readonly name: string; readonly points: OutlinePoint[] }[] {
  const random = createRandom(11);
  const out: { name: string; points: OutlinePoint[] }[] = [];
  out.push({ name: "straight", points: [0, 10, 20, 30].map((x) => ({ x, y: 0, width: 8 })) });
  out.push({ name: "zigzag", points: [[0, 0], [20, 15], [40, 0], [60, 15], [80, 0]].map(([x, y]) => ({ x: x as number, y: y as number, width: 10 })) });
  out.push({ name: "back", points: [{ x: 0, y: 0, width: 12 }, { x: 30, y: 0, width: 12 }, { x: 5, y: 2, width: 12 }] });
  out.push({ name: "swelling", points: [0, 6, 12, 18, 24, 30].map((x, i) => ({ x, y: 0, width: [4, 10, 18, 18, 9, 3][i] as number })) });
  out.push({ name: "swallowed", points: [{ x: 0, y: 0, width: 6 }, { x: 10, y: 0, width: 6 }, { x: 12, y: 1, width: 40 }, { x: 14, y: 0, width: 6 }, { x: 30, y: 4, width: 6 }] });
  out.push({ name: "repeated", points: [{ x: 0, y: 0, width: 6 }, { x: 0, y: 0, width: 6 }, { x: 10, y: 5, width: 6 }, { x: 10, y: 5, width: 9 }, { x: 20, y: 0, width: 6 }] });
  for (let k = 0; k < 6; k++) {
    const points: OutlinePoint[] = [];
    let [x, y, angle, width] = [0, 0, 0, 2 + random.next() * 20];
    for (let i = 0; i < 12; i++) {
      points.push({ x, y, width });
      angle += (random.next() - 0.5) * (k < 3 ? 1 : 4);
      const step = random.next() * 15;
      [x, y] = [x + step * Math.cos(angle), y + step * Math.sin(angle)];
      width = Math.max(0.5, width * (0.6 + random.next() * 0.8));
    }
    out.push({ name: `random ${k}`, points });
  }
  return out;
}

describe("strokePolygons", () => {
  it("makes a disc for a single point, and nothing for no point", () => {
    expect(strokePolygons([], 0.1)).toEqual([]);
    expect(strokePolygons([{ x: 1, y: 2, width: 6 }], 0.1)).toEqual([discPolygon(1, 2, 3, 0.1)]);
  });

  it("cuts the ink into convex pieces inside it", () => {
    for (const { name, points } of strokes()) {
      const size = Math.max(...points.map((p) => p.width), 1);
      for (const polygon of strokePolygons(points, 0.05)) {
        expect(convex(polygon), name).toBe(true);
        for (const p of polygon) expect(outsideStroke(p, points), name).toBeLessThan(1e-9 * size);
      }
    }
  });

  it("covers the ink, but for the tolerance along its edge", () => {
    const random = createRandom(5);
    for (const { name, points } of strokes()) {
      const tolerance = 0.05;
      const polygons = strokePolygons(points, tolerance);
      const xs = points.map((p) => p.x);
      const ys = points.map((p) => p.y);
      const margin = Math.max(...points.map((p) => p.width));
      let tried = 0;
      while (tried < 600) {
        const q = { x: Math.min(...xs) - margin + random.next() * (Math.max(...xs) - Math.min(...xs) + 2 * margin), y: Math.min(...ys) - margin + random.next() * (Math.max(...ys) - Math.min(...ys) + 2 * margin) };
        if (outsideStroke(q, points) > -tolerance - 1e-6) continue;
        tried++;
        expect(polygons.some((polygon) => inConvex(q, polygon)), `${name}: ${q.x}, ${q.y}`).toBe(true);
      }
    }
  });

  it("covers a disc between bodies that leave a strip across it, where the stroke is widest", () => {
    // the bodies on either side of the wide point touch its circle behind and ahead of it: the strip between their
    // chords, through the centre, is ink too
    const points = [{ x: 0, y: 0, width: 4 }, { x: 10, y: 0, width: 16 }, { x: 20, y: 0, width: 4 }];
    const polygons = strokePolygons(points, 0.01);
    for (const y of [-7, -3, 0, 3, 7]) expect(polygons.some((polygon) => inConvex({ x: 10, y }, polygon))).toBe(true);
  });

  it("makes nothing at the points of a straight stroke of even width", () => {
    const points = [0, 10, 20, 30].map((x) => ({ x, y: 0, width: 8 }));
    // three bodies and the two round ends
    expect(strokePolygons(points, 0.1)).toHaveLength(5);
  });

  it("gives the pieces that meet the same corners", () => {
    const points = [{ x: 0, y: 0, width: 10 }, { x: 20, y: 0, width: 12 }, { x: 30, y: 15, width: 8 }];
    const polygons = strokePolygons(points, 0.1);
    const [first, second] = [polygons[0] as PolygonCorner[], polygons[1] as PolygonCorner[]];
    // the first body's corners at the middle point are those of the piece there (the very same objects)
    const middle = polygons.find((polygon) => polygon.includes(first[1] as PolygonCorner) && polygon !== first);
    expect(middle).toBeDefined();
    expect(middle?.includes(first[2] as PolygonCorner)).toBe(true);
    expect(middle?.includes(second[0] as PolygonCorner)).toBe(true);
  });

  it("has far fewer triangles than a capsule a pair of points", () => {
    const points = Array.from({ length: 60 }, (_, i) => ({ x: 6 * i, y: 40 * Math.sin(i / 8), width: 16 }));
    const capsules = points.slice(1).map((p, i) => capsulePolygon(at(points, i), p, 1 / 16));
    expect(triangles(capsules)).toBeGreaterThan(5 * triangles(strokePolygons(points, 1 / 16)));
  });
});
