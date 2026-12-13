import { describe, expect, it } from "vitest";
import type { ScreenPoint } from "@eurekanvas/engine";
import { type Raster, bucketZone } from "./bucket";
import { type Shape, cleaned, exactZone, inPolygons, rasterized, shapeAt, within } from "./bucket-exact";

const SIZE = 80;

/** A line through `points`, `width` thick everywhere. */
function line(points: readonly (readonly [number, number])[], width = 4): Shape {
  const pts = points.map(([x, y]) => ({ x, y }));
  return { line: pts, radii: pts.map(() => width / 2), fill: [], drawn: true };
}

/** An area: polygons filled, without a line. */
function area(polygons: readonly (readonly (readonly [number, number])[])[]): Shape {
  return { line: [], radii: [], fill: polygons.map((polygon) => polygon.map(([x, y]) => ({ x, y }))), drawn: true };
}

/** Whether a point is in the ink of a line of `shape`. */
function inInk(shape: Shape, q: ScreenPoint): boolean {
  const { line: pts, radii } = shape;
  if (pts.length === 1) return Math.hypot((pts[0] as ScreenPoint).x - q.x, (pts[0] as ScreenPoint).y - q.y) <= (radii[0] as number);
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1] as ScreenPoint, pts[i] as ScreenPoint];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = Math.min(1, Math.max(0, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(a.x + dx * t - q.x, a.y + dy * t - q.y) <= (radii[i - 1] as number) + ((radii[i] as number) - (radii[i - 1] as number)) * t) return true;
  }
  return false;
}

/**
 * The shapes drawn in black on white, a pixel a screen pixel (or `scale` screen pixels), without smoothing; with
 * `fringe`, the pixels that far around the ink are grey, as smoothing makes them.
 */
function drawn(shapes: readonly Shape[], scale = 1, fringe = 0): Raster {
  const size = Math.round(SIZE / scale);
  const data = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const q = { x: (x + 0.5) * scale, y: (y + 0.5) * scale };
      const covers = (each: Shape): boolean => each.drawn && (inInk(each, q) || (each.fill.length > 0 && inPolygons(each.fill, q)));
      if (shapes.some(covers)) data.set([0, 0, 0, 255], (y * size + x) * 4);
      else if (fringe > 0 && shapes.some((each) => covers({ ...each, radii: each.radii.map((r) => r + fringe) }))) data.set([128, 128, 128, 255], (y * size + x) * 4);
    }
  }
  return { width: size, height: size, data, scale };
}

/** The exact contours of the zone around `at`, gaps closed up to `gap` pixels, and its borders. */
function exact(shapes: readonly Shape[], at: ScreenPoint, gap = 0, scale = 1, fringe = 0): { contours: ScreenPoint[][]; borders: ReadonlySet<number> } {
  const zone = bucketZone(drawn(shapes, scale, fringe), at, gap, 0.1);
  if (zone === null) throw new Error("no zone");
  const found = exactZone(zone, shapes);
  if (found.contours === null) throw new Error("not explained");
  return found as { contours: ScreenPoint[][]; borders: ReadonlySet<number> };
}

/** The points of a contour, rounded to a millionth, from its smallest, the way it goes. */
function normalized(contour: readonly ScreenPoint[]): string[] {
  const text = contour.map(({ x, y }) => `${x.toFixed(6)} ${y.toFixed(6)}`);
  const first = text.indexOf([...text].sort()[0] as string);
  return [...text.slice(first), ...text.slice(0, first)];
}

/** The same contour, whichever way it goes and wherever it starts. */
function sameContour(contour: readonly ScreenPoint[], expected: readonly (readonly [number, number])[]): void {
  const want = expected.map(([x, y]) => ({ x, y }));
  const [a, b] = [normalized(contour), normalized(want)];
  const c = normalized([...want].reverse());
  expect([b, c]).toContainEqual(a);
}

const square = [[20, 20], [60, 20], [60, 60], [20, 60], [20, 20]] as const;

describe("the exact zone of the bucket", () => {
  it("goes along the middle of a closed stroke around it", () => {
    const shapes = [line(square)];
    const found = exact(shapes, { x: 40, y: 40 });
    expect(found.contours).toHaveLength(1);
    sameContour(found.contours[0] as ScreenPoint[], [[20, 20], [60, 20], [60, 60], [20, 60]]);
    expect([...found.borders]).toEqual([0]);
  });

  it("is the same from a raster twice as fine", () => {
    const found = exact([line(square)], { x: 40, y: 40 }, 0, 0.5);
    sameContour(found.contours[0] as ScreenPoint[], [[20, 20], [60, 20], [60, 60], [20, 60]]);
  });

  it("turns where strokes cross, each one going past the others", () => {
    // a triangle of three straight strokes, each one longer than its side
    const shapes = [line([[10, 60], [70, 60]]), line([[16, 66], [44, 10]]), line([[64, 66], [36, 10]])];
    const found = exact(shapes, { x: 40, y: 45 });
    expect(found.contours).toHaveLength(1);
    sameContour(found.contours[0] as ScreenPoint[], [[19, 60], [40, 18], [61, 60]]);
    expect([...found.borders].sort()).toEqual([0, 1, 2]);
  });

  it("goes straight to a stroke that another ends against, without reaching its middle", () => {
    // a U, and a lid whose ends stop in the ink of the U, short of its middle line
    const shapes = [line([[20, 20], [20, 60], [60, 60], [60, 20]]), line([[21.5, 20], [58.5, 20]])];
    const found = exact(shapes, { x: 40, y: 40 });
    expect(found.contours).toHaveLength(1);
    sameContour(found.contours[0] as ScreenPoint[], [[20, 20], [20, 60], [60, 60], [60, 20]]);
  });

  it("closes a gap straight across, between the ends of the stroke", () => {
    // a square open at the top, its ends 8 pixels apart (ink to ink: 4)
    const shapes = [line([[36, 20], [20, 20], [20, 60], [60, 60], [60, 20], [44, 20]])];
    expect(bucketZone(drawn(shapes), { x: 40, y: 40 }, 0, 0.1)?.cut).toBe(true);
    const found = exact(shapes, { x: 40, y: 40 }, 6);
    expect(found.contours).toHaveLength(1);
    // the bridge is on the line of the top: the contour is the square
    sameContour(found.contours[0] as ScreenPoint[], [[20, 20], [20, 60], [60, 60], [60, 20]]);
  });

  it("closes a gap between two strokes at its narrowest", () => {
    // two Ls, their ends side by side, a gap of 8 pixels between their middle lines at the top and at the bottom
    const left = line([[36, 20], [20, 20], [20, 60], [36, 60]]);
    const right = line([[44, 20], [60, 20], [60, 60], [44, 60]]);
    const found = exact([left, right], { x: 40, y: 40 }, 6);
    sameContour(found.contours[0] as ScreenPoint[], [[20, 20], [20, 60], [60, 60], [60, 20]]);
  });

  it("passes under what pokes into the zone, or stands in it, alone", () => {
    // a stroke from the side of the square into it, and a dot in the middle
    const shapes = [line(square), line([[60, 40], [45, 40]]), line([[30, 30]], 6)];
    const found = exact(shapes, { x: 40, y: 52 });
    expect(found.contours).toHaveLength(1);
    sameContour(found.contours[0] as ScreenPoint[], [[20, 20], [60, 20], [60, 60], [20, 60]]);
  });

  it("follows the edge of the inside of a filled shape, and the edge of the screen", () => {
    const shapes = [area([[[30, 30], [50, 30], [50, 50], [30, 50]]])];
    const found = exact(shapes, { x: 5, y: 5 });
    expect(found.contours).toHaveLength(2);
    const [outer, hole] = [...found.contours].sort((a, b) => b.length - a.length) as [ScreenPoint[], ScreenPoint[]];
    expect(Math.min(...outer.map((p) => p.x))).toBe(0);
    expect(Math.max(...outer.map((p) => p.x))).toBe(SIZE);
    sameContour(hole, [[30, 30], [50, 30], [50, 50], [30, 50]]);
  });

  it("follows a stroke drawn by hand round, its ends crossing or apart", () => {
    const round = (from: number, to: number, n: number, wobble = 0): [number, number][] =>
      Array.from({ length: n + 1 }, (_, i) => {
        const a = ((from + ((to - from) * i) / n) * Math.PI) / 180;
        const r = 25 + wobble * Math.sin(i * 1.7);
        return [40 + r * Math.cos(a), 40 + r * Math.sin(a)];
      });
    const near = (contour: readonly ScreenPoint[], radius: number, slack: number): void => {
      for (const p of contour) expect(Math.abs(Math.hypot(p.x - 40, p.y - 40) - radius)).toBeLessThanOrEqual(slack);
    };
    // trembling, its ends past each other, then apart and bridged
    for (const [points, gap] of [[round(0, 365, 90, 1.5), 0], [round(0, 380, 60), 0], [round(10, 350, 60), 8], [round(20, 340, 60), 16]] as const) {
      const found = exact([line(points, 3)], { x: 40, y: 40 }, gap);
        expect(found.contours).toHaveLength(1);
      near(found.contours[0] as ScreenPoint[], 25, 1.6);
    }
  });

  it("goes along strokes that leave the screen, and along the screen between them", () => {
    const shapes = [line([[-10, 30], [90, 30]]), line([[30, -10], [30, 90]])];
    const found = exact(shapes, { x: 50, y: 50 });
    sameContour(found.contours[0] as ScreenPoint[], [[30, 30], [80, 30], [80, 80], [30, 80]]);
  });

  it("leaves a hole for a stroke closed on itself, outside it", () => {
    const shapes = [line(Array.from({ length: 41 }, (_, i) => [40 + 20 * Math.cos((i * Math.PI) / 20), 40 + 20 * Math.sin((i * Math.PI) / 20)] as [number, number]))];
    const found = exact(shapes, { x: 3, y: 3 });
    expect(found.contours).toHaveLength(2);
    expect(found.contours.map((contour) => contour.length).sort((a, b) => a - b)).toEqual([4, 40]);
  });

  it("looks past the smoothing of the edges of the ink", () => {
    const found = exact([line(square)], { x: 40, y: 40 }, 0, 1, 1);
    sameContour(found.contours[0] as ScreenPoint[], [[20, 20], [60, 20], [60, 60], [20, 60]]);
    const crossed = exact([line([[10, 60], [70, 60]]), line([[16, 66], [44, 10]]), line([[64, 66], [36, 10]])], { x: 40, y: 45 }, 0, 1, 1);
    sameContour(crossed.contours[0] as ScreenPoint[], [[19, 60], [40, 18], [61, 60]]);
  });

  it("takes for borders only what is not also on the side of the zone, as an area painted already in its colour", () => {
    // the inside of the square painted white, as the page: the pixels show the square alone, its edges smoothed
    const shapes = [area([[[20, 20], [60, 20], [60, 60], [20, 60]]]), line(square)];
    const zone = bucketZone(drawn([line(square)], 1, 1), { x: 40, y: 40 }, 0, 0.1) as NonNullable<ReturnType<typeof bucketZone>>;
    const found = exactZone(zone, shapes);
    sameContour(found.contours?.[0] as ScreenPoint[], [[20, 20], [60, 20], [60, 60], [20, 60]]);
    expect([...found.borders]).toEqual([1]);
  });

  it("goes along the edge of a hole of an area, from inside the hole", () => {
    const ring = area([[[10, 10], [70, 10], [70, 70], [10, 70]], [[30, 30], [50, 30], [50, 50], [30, 50]]]);
    const found = exact([ring], { x: 40, y: 40 });
    expect(found.contours).toHaveLength(1);
    sameContour(found.contours[0] as ScreenPoint[], [[30, 30], [50, 30], [50, 50], [30, 50]]);
  });

  it("turns at the crossing nearest to where the pixels turn, when two are close", () => {
    // a thin V across a thin line, twice, 6 pixels apart: the zone is the small triangle under the line
    const shapes = [line([[0, 40], [80, 40]], 1), line([[30, 10], [40, 52], [50, 10]], 1)];
    const found = exact(shapes, { x: 40, y: 46 });
    expect(found.contours).toHaveLength(1);
    const half = (10 * 12) / 42;
    sameContour(found.contours[0] as ScreenPoint[], [[40 - half, 40], [40 + half, 40], [40, 52]]);
  });

  it("has no contours when the shapes do not explain the pixels, but knows its borders", () => {
    const shapes = [line(square)];
    const zone = bucketZone(drawn(shapes), { x: 40, y: 40 }, 0, 0.1) as NonNullable<ReturnType<typeof bucketZone>>;
    // nothing drawn where the pixels are
    expect(exactZone(zone, [])).toEqual({ contours: null, borders: new Set() });
    // the shape elsewhere: its middle line would cut into the zone
    expect(exactZone(zone, [line(square.map(([x, y]) => [x + 6, y] as const))])).toEqual({ contours: null, borders: new Set([0]) });
    // a shape that is not drawn does not count
    expect(exactZone(zone, [{ ...line(square), drawn: false }]).contours).toBeNull();
  });

  it("finds the shape drawn on top at a point, and the shapes in a zone", () => {
    const shapes = [area([[[0, 0], [80, 0], [80, 80], [0, 80]]]), line(square), { ...line([[40, 40]], 6), drawn: false }];
    expect(shapeAt(shapes, { x: 20, y: 40 })).toBe(1);
    expect(shapeAt(shapes, { x: 40, y: 40 })).toBe(0);
    expect(shapeAt(shapes, { x: 90, y: 40 })).toBeNull();
    const zone = [[{ x: 30, y: 30 }, { x: 50, y: 30 }, { x: 50, y: 50 }, { x: 30, y: 50 }]];
    expect(shapes.map((shape) => within(shape, zone))).toEqual([false, false, true]);
    // an area inside, by the points of its inside
    expect(within(area([[[35, 35], [45, 35], [45, 45]]]), zone)).toBe(true);
  });
});

describe("the helpers of the exact zone", () => {
  it("leave out repeated points, points on a straight line, and spikes", () => {
    const spiked = [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 10, y: 2 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 0 }];
    expect(cleaned(spiked)).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]);
    // a triangle keeps its three points
    expect(cleaned([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }])).toHaveLength(3);
  });

  it("raster contours by the centres of the pixels, even-odd", () => {
    const inside = rasterized(4, 4, 1, [[{ x: 1, y: 1 }, { x: 3, y: 1 }, { x: 3, y: 3 }, { x: 1, y: 3 }]]);
    expect([...inside]).toEqual([0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0]);
    const ring = rasterized(4, 4, 1, [[{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }], [{ x: 1, y: 1 }, { x: 3, y: 1 }, { x: 3, y: 3 }, { x: 1, y: 3 }]]);
    expect([...ring]).toEqual([1, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 1]);
    // half a pixel of screen per pixel
    expect([...rasterized(4, 4, 0.5, [[{ x: 0.5, y: 0.5 }, { x: 1.5, y: 0.5 }, { x: 1.5, y: 1.5 }, { x: 0.5, y: 1.5 }]])]).toEqual([...inside]);
  });
});
