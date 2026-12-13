import { describe, expect, it } from "vitest";
import type { ScreenPoint } from "@eurekanvas/engine";
import { Growth, coreOf, stepOf, stitched, tileGrid, tileOrigin } from "./bucket-growth";
import type { TileResult } from "./bucket-tile";

// tiles of 200 × 160 pixels with a margin of 48: cores of 104 × 64, seams at x = 48 + 104 k and y = 48 + 64 k
const grid = tileGrid(200, 160, 1);

const P = (x: number, y: number): ScreenPoint => ({ x, y });
const loop = (...points: [number, number][]): ScreenPoint[] => points.map(([x, y]) => P(x, y));

/** The area inside contours, even-odd (the zone clockwise on the screen, its holes the other way). */
function areaOf(contours: readonly (readonly ScreenPoint[])[]): number {
  let sum = 0;
  for (const contour of contours) {
    contour.forEach((p, i) => {
      const q = contour[(i + 1) % contour.length] as ScreenPoint;
      sum += p.x * q.y - q.x * p.y;
    });
  }
  return sum / 2;
}

const sortedPoints = (contour: readonly ScreenPoint[]): string[] => contour.map(({ x, y }) => `${x} ${y}`).sort();

describe("the grid of the tiles", () => {
  it("has tiles as large as the screen, their cores a margin in, side by side", () => {
    expect(coreOf(grid)).toEqual({ x0: 48, y0: 48, x1: 152, y1: 112 });
    expect(stepOf(grid)).toEqual([104, 64]);
    expect(tileOrigin(grid, 2, -1)).toEqual({ x: 208, y: -64 });
    // the margin is in screen pixels: twice as many pixels on a screen twice as fine
    expect(tileGrid(400, 320, 0.5).margin).toBe(96);
    expect(tileOrigin(tileGrid(400, 320, 0.5), 1, 1)).toEqual({ x: 104, y: 64 });
    expect(() => tileGrid(96, 200, 1)).toThrow(RangeError);
  });
});

describe("the tiles sewn together", () => {
  it("make one contour of two that meet along their seam", () => {
    const left = loop([60, 60], [152, 60], [152, 100], [60, 100]);
    const right = loop([152, 60], [240, 60], [240, 100], [152, 100]);
    const sewn = stitched(grid, [left, right]);
    expect(sewn).toHaveLength(1);
    expect(sortedPoints(sewn[0] as ScreenPoint[])).toEqual(sortedPoints(loop([60, 60], [240, 60], [240, 100], [60, 100])));
    // ends that are not quite the same point, found by two tiles on the same geometry
    const near = loop([152, 60.000000001], [240, 60], [240, 100], [152, 99.999999999]);
    const close = stitched(grid, [left, near]);
    expect(close).toHaveLength(1);
    expect(close[0]).toHaveLength(4);
    expect(areaOf(close)).toBeCloseTo(180 * 40, 6);
    // a seam found a little off its place (the sums of two tiles): on it
    const off = loop([60, 60], [152.000000001, 60], [152.000000001, 100], [60, 100]);
    const onSeam = stitched(grid, [off, right]);
    expect(onSeam).toHaveLength(1);
    expect(onSeam[0]).toHaveLength(4);
  });

  it("keep the seam where the tile beyond is not found: the zone is cut there", () => {
    const left = loop([60, 60], [152, 60], [152, 100], [60, 100]);
    const sewn = stitched(grid, [left]);
    expect(sewn).toHaveLength(1);
    expect(areaOf(sewn)).toBe(92 * 40);
  });

  it("make a zone of four tiles round a corner, and keep a hole across a seam", () => {
    // four tiles meeting at (152, 112), a zone over them
    const tiles = [
      loop([100, 80], [152, 80], [152, 112], [100, 112]),
      loop([152, 80], [200, 80], [200, 112], [152, 112]),
      loop([152, 112], [200, 112], [200, 150], [152, 150]),
      loop([100, 112], [152, 112], [152, 150], [100, 150]),
    ];
    const four = stitched(grid, tiles);
    expect(four).toHaveLength(1);
    expect(sortedPoints(four[0] as ScreenPoint[])).toEqual(sortedPoints(loop([100, 80], [200, 80], [200, 150], [100, 150])));
    // a ring, its hole across the seam x = 152
    const left = loop([60, 52], [152, 52], [152, 70], [120, 70], [120, 90], [152, 90], [152, 108], [60, 108]);
    const right = loop([152, 52], [240, 52], [240, 108], [152, 108], [152, 90], [180, 90], [180, 70], [152, 70]);
    const ring = stitched(grid, [left, right]);
    expect(ring).toHaveLength(2);
    expect(areaOf(ring)).toBe(180 * 56 - 60 * 20);
  });

  it("leaves out a piece of a seam no wider than a millionth of a pixel", () => {
    const left = loop([60, 60], [152, 60], [152, 100], [60, 100]);
    const right = loop([152, 60.0000001], [240, 60.0000001], [240, 100], [152, 100]);
    const sewn = stitched(grid, [left, right]);
    expect(sewn).toHaveLength(1);
    // the two tops, a ten-millionth apart: one corner between them, no piece of the seam
    expect(sewn[0]).toHaveLength(5);
  });
});

describe("a zone growing tile after tile", () => {
  const result = (tile: [number, number], beyond: readonly [number, number][], rim: readonly [number, number][] = []): TileResult => ({
    growth: 1,
    tile,
    contours: [],
    exact: true,
    closing: true,
    borders: [],
    holding: [],
    details: [],
    beyond: beyond.map(([x, y]) => y * 200 + x),
    rim: rim.map(([x, y]) => y * 200 + x),
  });

  it("goes from the tile of the click to its neighbours, where it goes on, once each", () => {
    const growth = new Growth(grid, 70 * 200 + 100);
    expect(growth.next()).toEqual({ tile: [0, 0], seeds: [70 * 200 + 100] });
    expect(growth.next()).toBeNull();
    expect(growth.growing).toBe(true);
    // on: to the right (x = 152), below (y = 112), and to the corner below on the right
    growth.accept(result([0, 0], [[152, 60], [152, 61], [100, 112], [152, 112]], [[151, 62]]));
    expect(growth.pending()).toHaveLength(3);
    // the seed of the right tile: the same pixel, in its raster, at the edge of its core
    expect(growth.next()).toEqual({ tile: [1, 0], seeds: [60 * 200 + 48, 61 * 200 + 48] });
    expect(growth.next()).toEqual({ tile: [0, 1], seeds: [48 * 200 + 100] });
    expect(growth.next()).toEqual({ tile: [1, 1], seeds: [48 * 200 + 48] });
    // the right tile reached its left edge from there: the zone coming back adds nothing
    growth.accept(result([1, 0], [[47, 62]], [[48, 62]]));
    expect(growth.pending()).toEqual([
      [0, 1],
      [1, 1],
    ]);
    // a new part of the zone coming in: found again, with all its seeds
    growth.accept(result([0, 1], [[47, 70]]));
    growth.accept(result([1, 1], []));
    growth.accept(result([1, 0], [[47, 90]], [[48, 62]]));
    expect(growth.next()).toEqual({ tile: [-1, 1], seeds: [70 * 200 + 151] });
    expect(growth.next()).toEqual({ tile: [0, 0], seeds: [70 * 200 + 100, 90 * 200 + 151] });
    expect(growth.next()).toBeNull();
    expect(growth.results).toHaveLength(4);
  });

  it("does not go where it may not, and says so", () => {
    const growth = new Growth(grid, 70 * 200 + 100, (i) => i <= 0);
    expect(growth.beyond).toBe(false);
    growth.next();
    growth.accept(result([0, 0], [[152, 60], [100, 112]]));
    expect(growth.beyond).toBe(true);
    expect(growth.pending()).toEqual([[0, 1]]);
  });
});
