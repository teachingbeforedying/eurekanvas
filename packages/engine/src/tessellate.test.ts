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

describe("strokePolygons", () => {
  it("makes one polygon for each pair of consecutive points, or a disc for one point", () => {
    expect(strokePolygons([], 0.1)).toEqual([]);
    expect(strokePolygons([{ x: 1, y: 2, width: 6 }], 0.1)).toEqual([discPolygon(1, 2, 3, 0.1)]);
    const points = [{ x: 0, y: 0, width: 4 }, { x: 10, y: 0, width: 6 }, { x: 10, y: 10, width: 2 }];
    expect(strokePolygons(points, 0.1)).toEqual([capsulePolygon(at(points, 0), at(points, 1), 0.1), capsulePolygon(at(points, 1), at(points, 2), 0.1)]);
  });
});
