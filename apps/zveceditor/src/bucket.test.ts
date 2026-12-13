import { describe, expect, it } from "vitest";
import type { ScreenPoint } from "@eurekanvas/engine";
import { type Raster, bucketZone, inZone, simplified, tileZone, traceContours } from "./bucket";

type Rgba = readonly [number, number, number, number];
const WHITE: Rgba = [255, 255, 255, 255];
const BLACK: Rgba = [0, 0, 0, 255];

/** A white raster, `width` by `height`, on which `paint` draws. */
function raster(width: number, height: number, paint: (set: (x: number, y: number, rgba?: Rgba) => void) => void, scale = 1): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  const set = (x: number, y: number, rgba: Rgba = BLACK): void => data.set(rgba, (y * width + x) * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(x, y, WHITE);
  paint(set);
  return { width, height, data, scale };
}

/** The outline of the square from (x0, y0) to (x1, y1), included, `thickness` pixels thick, but for the pixels where `gap` says so. */
function squareOutline(x0: number, y0: number, x1: number, y1: number, thickness = 2, gap: (x: number, y: number) => boolean = () => false) {
  return (set: (x: number, y: number, rgba?: Rgba) => void): void => {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const edge = x < x0 + thickness || x > x1 - thickness || y < y0 + thickness || y > y1 - thickness;
        if (edge && !gap(x, y)) set(x, y);
      }
    }
  };
}

/** The area inside contours, even-odd: the zone clockwise, its holes anticlockwise. */
function areaOf(contours: readonly (readonly ScreenPoint[])[]): number {
  let sum = 0;
  for (const loop of contours) {
    for (let i = 0; i < loop.length; i++) {
      const [p, q] = [loop[i] as ScreenPoint, loop[(i + 1) % loop.length] as ScreenPoint];
      sum += p.x * q.y - q.x * p.y;
    }
  }
  return sum / 2;
}

/** How many pixels are in the zone. */
const count = (mask: Uint8Array): number => mask.reduce((total, each) => total + each, 0);

describe("the bucket on the pixels", () => {
  it("fills the inside of an outline up to it, with a contour smoothed to half a pixel", () => {
    const picture = raster(60, 60, squareOutline(10, 10, 49, 49));
    const zone = bucketZone(picture, { x: 30.5, y: 30.5 }, 0, 0.1);
    expect(zone).not.toBeNull();
    const { contours, mask, cut } = zone as NonNullable<typeof zone>;
    // inside: from 12 to 47, 36 pixels a side
    expect(count(mask)).toBe(36 * 36);
    expect(cut).toBe(false);
    expect(contours).toHaveLength(1);
    // the middles of the pixel edges: the corners cut by a quarter of a pixel square
    expect(areaOf(contours)).toBeCloseTo(36 * 36 - 0.5, 5);
    // a square: four sides, each corner cut
    expect((contours[0] as readonly ScreenPoint[]).length).toBe(8);
    expect(inZone(zone as NonNullable<typeof zone>, { x: 12.2, y: 47.9 })).toBe(true);
    expect(inZone(zone as NonNullable<typeof zone>, { x: 11.9, y: 30 })).toBe(false);
    expect(inZone(zone as NonNullable<typeof zone>, { x: -1, y: 30 })).toBe(false);
  });

  it("fills the outside with the inside as a hole, cut by the edge of the screen", () => {
    const zone = bucketZone(raster(60, 60, squareOutline(10, 10, 49, 49)), { x: 2, y: 2 }, 0, 0.1);
    const { contours, mask, cut } = zone as NonNullable<typeof zone>;
    expect(cut).toBe(true);
    expect(contours).toHaveLength(2);
    expect(count(mask)).toBe(60 * 60 - 40 * 40);
    // left of the raster, not in it (the pixel before, at the end of the row above, is in the zone)
    expect(inZone(zone as NonNullable<typeof zone>, { x: -0.5, y: 30 })).toBe(false);
    // the corners of the hole cut too: it is smaller
    expect(areaOf(contours)).toBeCloseTo(60 * 60 - 0.5 - (40 * 40 - 0.5), 5);
  });

  it("takes the colour of the click as what fills: on a line, the line", () => {
    const zone = bucketZone(raster(60, 60, squareOutline(10, 10, 49, 49)), { x: 10.5, y: 30.5 }, 0, 0.1);
    expect(count((zone as NonNullable<typeof zone>).mask)).toBe(40 * 40 - 36 * 36);
    expect((zone as NonNullable<typeof zone>).contours).toHaveLength(2);
  });

  it("is null off the raster", () => {
    const picture = raster(10, 10, () => {});
    expect(bucketZone(picture, { x: -0.5, y: 3 }, 0, 0)).toBeNull();
    expect(bucketZone(picture, { x: 3, y: 10 }, 0, 0)).toBeNull();
  });

  it("closes the gaps up to the width chosen, and stops about in their middle", () => {
    // a gap 5 pixels wide in the top of the outline, from x = 28 to 32
    const picture = raster(60, 60, squareOutline(10, 10, 49, 49, 2, (x, y) => y < 12 && x >= 28 && x <= 32));
    const inside = { x: 30.5, y: 30.5 };
    for (const gap of [0, 3, 4]) expect(bucketZone(picture, inside, gap, 0.1)?.cut).toBe(true);
    for (const gap of [5, 8, 32]) {
      const zone = bucketZone(picture, inside, gap, 0.1) as NonNullable<ReturnType<typeof bucketZone>>;
      expect(zone.cut).toBe(false);
      // up to the outline everywhere else, and into the gap, a pixel past it at most
      const inner = 36 * 36;
      expect(count(zone.mask)).toBeGreaterThanOrEqual(inner);
      expect(count(zone.mask)).toBeLessThanOrEqual(inner + 5 * 2 + 7);
      for (let y = 0; y < 9; y++) for (let x = 0; x < 60; x++) expect(zone.mask[y * 60 + x]).toBe(0);
      for (const p of [{ x: 12.5, y: 12.5 }, { x: 47.5, y: 47.5 }, { x: 12.5, y: 47.5 }, { x: 47.5, y: 12.5 }]) expect(inZone(zone, p)).toBe(true);
    }
  });

  it("closes a gap of a pixel with a width of 1, and of 2 with it, measured from the middles of the pixels", () => {
    // an even width closes the gaps as wide; an odd one, a pixel wider too
    for (const [hole, gap, cut] of [[1, 0, true], [1, 1, false], [2, 1, false], [3, 1, true], [2, 2, false], [3, 2, true], [4, 3, false], [5, 3, true]] as const) {
      const picture = raster(60, 60, squareOutline(10, 10, 49, 49, 2, (x, y) => y < 12 && x >= 30 && x < 30 + hole));
      expect(bucketZone(picture, { x: 30.5, y: 30.5 }, gap, 0.1)?.cut).toBe(cut);
    }
  });

  it("goes back to the borders only near them: hardly past a thin wall through a gap it closes", () => {
    // a wall a pixel thick, a gap 8 pixels wide in it: the zone goes 2 pixels past it, no more
    const picture = raster(60, 60, squareOutline(10, 10, 49, 49, 1, (x, y) => y === 10 && x >= 26 && x < 34));
    const zone = bucketZone(picture, { x: 30.5, y: 30.5 }, 8, 0.1) as NonNullable<ReturnType<typeof bucketZone>>;
    expect(zone.cut).toBe(false);
    let past = 0;
    for (let y = 0; y < 10; y++) for (let x = 0; x < 60; x++) past += zone.mask[y * 60 + x] as number;
    expect(past).toBeLessThanOrEqual(2 * 12);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 60; x++) expect(zone.mask[y * 60 + x]).toBe(0);
  });

  it("says it is cut by any edge of the raster", () => {
    // a rectangle open at the left, along the left edge: the zone in it reaches only that edge
    const open = (set: (x: number, y: number) => void): void => {
      for (let x = 0; x <= 30; x++) [set(x, 10), set(x, 30)];
      for (let y = 10; y <= 30; y++) set(30, y);
    };
    expect(bucketZone(raster(40, 40, open), { x: 10, y: 20 }, 0, 0.1)?.cut).toBe(true);
    expect(bucketZone(raster(40, 40, (set) => open((x, y) => set(39 - x, y))), { x: 30, y: 20 }, 0, 0.1)?.cut).toBe(true);
    expect(bucketZone(raster(40, 40, (set) => open((x, y) => set(y, x))), { x: 20, y: 10 }, 0, 0.1)?.cut).toBe(true);
    expect(bucketZone(raster(40, 40, (set) => open((x, y) => set(y, 39 - x))), { x: 20, y: 30 }, 0, 0.1)?.cut).toBe(true);
  });

  it("does not close gaps around a click too close to a border", () => {
    const picture = raster(60, 60, squareOutline(10, 10, 49, 49, 2, (x, y) => y < 12 && x >= 28 && x <= 32));
    // a pixel from the outline, inside: with gaps of 8 pixels it is too close to be away from them
    const zone = bucketZone(picture, { x: 12.5, y: 30.5 }, 8, 0.1) as NonNullable<ReturnType<typeof bucketZone>>;
    expect(zone.cut).toBe(true);
  });

  it("finds the same zone, at half the size on the screen, from a raster twice as fine", () => {
    const fine = bucketZone(raster(60, 60, squareOutline(10, 10, 49, 49), 0.5), { x: 15, y: 15 }, 0, 0.1) as NonNullable<ReturnType<typeof bucketZone>>;
    expect(count(fine.mask)).toBe(36 * 36);
    expect(areaOf(fine.contours)).toBeCloseTo((36 * 36 - 0.5) / 4, 5);
    expect(inZone(fine, { x: 6.1, y: 6.1 })).toBe(true);
    expect(inZone(fine, { x: 5.9, y: 15 })).toBe(false);
    // the gaps are in screen pixels: 2 screen pixels are 4 of this raster
    const gapped = raster(60, 60, squareOutline(10, 10, 49, 49, 2, (x, y) => y < 12 && x >= 28 && x <= 31), 0.5);
    expect(bucketZone(gapped, { x: 15, y: 15 }, 1, 0.1)?.cut).toBe(true);
    expect(bucketZone(gapped, { x: 15, y: 15 }, 2, 0.1)?.cut).toBe(false);
  });

  it("takes in the colours close enough to the one clicked, by the tolerance", () => {
    // two greys side by side, 20 apart (8 % of the range), and black at the right
    const picture = raster(30, 10, (set) => {
      for (let y = 0; y < 10; y++) {
        for (let x = 0; x < 10; x++) set(x, y, [200, 200, 200, 255]);
        for (let x = 10; x < 20; x++) set(x, y, [220, 200, 200, 255]);
        for (let x = 20; x < 30; x++) set(x, y, BLACK);
      }
    });
    const at = { x: 5, y: 5 };
    expect(count((bucketZone(picture, at, 0, 0) as NonNullable<ReturnType<typeof bucketZone>>).mask)).toBe(100);
    expect(count((bucketZone(picture, at, 0, 0.05) as NonNullable<ReturnType<typeof bucketZone>>).mask)).toBe(100);
    expect(count((bucketZone(picture, at, 0, 0.1) as NonNullable<ReturnType<typeof bucketZone>>).mask)).toBe(200);
    expect(count((bucketZone(picture, at, 0, 1) as NonNullable<ReturnType<typeof bucketZone>>).mask)).toBe(300);
    // the alpha counts too
    const faded = raster(2, 1, (set) => set(1, 0, [255, 255, 255, 0]));
    expect(count((bucketZone(faded, { x: 0.5, y: 0.5 }, 0, 0.5) as NonNullable<ReturnType<typeof bucketZone>>).mask)).toBe(1);
  });
});

describe("the contours of a zone", () => {
  it("go clockwise around the zone along the middles of the pixel edges, anticlockwise around a hole", () => {
    // a 3 by 3 ring, its middle out
    const mask = new Uint8Array([1, 1, 1, 1, 0, 1, 1, 1, 1]);
    const loops = traceContours(3, 3, mask);
    expect(loops).toHaveLength(2);
    const sorted = [...loops].sort((a, b) => b.length - a.length);
    expect(areaOf([sorted[0] as ScreenPoint[]])).toBeCloseTo(9 - 0.5, 9);
    expect(areaOf([sorted[1] as ScreenPoint[]])).toBeCloseTo(-(1 - 0.5), 9);
    expect(sorted[1]).toEqual([
      { x: 1, y: 1.5 },
      { x: 1.5, y: 2 },
      { x: 2, y: 1.5 },
      { x: 1.5, y: 1 },
    ]);
  });

  it("keep apart two pixels that touch only by a corner", () => {
    const loops = traceContours(2, 2, new Uint8Array([1, 0, 0, 1]));
    expect(loops).toHaveLength(2);
    expect(loops.map((loop) => loop.length)).toEqual([4, 4]);
    // the same with the other diagonal, and inside a larger zone: a hole touching another by a corner
    expect(traceContours(2, 2, new Uint8Array([0, 1, 1, 0]))).toHaveLength(2);
    const holes = traceContours(4, 4, new Uint8Array([1, 1, 1, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1, 1, 1, 1]));
    // the two holes are one contour: the zone around them is apart where they touch, and the contour, passing from one
    // hole to the other, goes round a quarter of a pixel on each side of their corner
    expect(holes).toHaveLength(2);
    expect(areaOf(holes)).toBeCloseTo(16 - 0.5 - (0.5 + 0.5 + 0.5), 9);
  });

  it("are smoothed to the tolerance: a staircase becomes its slope, a bend stays", () => {
    // the middles of the edges of a staircase are on a line
    const stairs: ScreenPoint[] = [];
    for (let i = 0; i < 10; i++) stairs.push({ x: i + 0.5, y: i }, { x: i + 1, y: i + 0.5 });
    const loop = [...stairs, { x: 0, y: 10 }];
    expect(simplified(loop, 0.5)).toEqual([{ x: 0.5, y: 0 }, { x: 10, y: 9.5 }, { x: 0, y: 10 }]);
    // a point further than the tolerance stays
    const bent = [{ x: 0, y: 0 }, { x: 5, y: 0.6 }, { x: 10, y: 0 }, { x: 5, y: 5 }];
    expect(simplified(bent, 0.5)).toEqual(bent);
    expect(simplified(bent, 0.7)).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 5 }]);
    // exactly at the tolerance: left out
    expect(simplified([{ x: 0, y: 0 }, { x: 5, y: 0.5 }, { x: 10, y: 0 }, { x: 5, y: 5 }], 0.5)).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 5 }]);
    expect(simplified([{ x: 0, y: 0 }, { x: 1, y: 1 }], 0.5)).toHaveLength(2);
  });
});

describe("a part of a zone that goes on beyond it", () => {
  const whole = (picture: Raster) => ({ x0: 0, y0: 0, x1: picture.width, y1: picture.height });
  const at = (picture: Raster, x: number, y: number): number => y * picture.width + x;

  it("starts from several seeds, of the colour it is given", () => {
    // two rooms, a wall between them; a grey pixel in the left one
    const picture = raster(60, 40, (set) => {
      for (let y = 0; y < 40; y++) set(30, y);
      set(10, 10, [200, 200, 200, 255]);
    });
    const both = tileZone(picture, [at(picture, 10, 20), at(picture, 50, 20)], WHITE, 0, 0.1, whole(picture), null);
    expect(count(both.zone.mask)).toBe(60 * 40 - 40 - 1);
    // a seed of another colour than the zone is left out
    const one = tileZone(picture, [at(picture, 10, 10), at(picture, 50, 20)], WHITE, 0, 0.1, whole(picture), null);
    expect(count(one.zone.mask)).toBe(29 * 40);
    // of the colour of the wall: the wall
    expect(count(tileZone(picture, [at(picture, 30, 5)], BLACK, 0, 0.1, whole(picture), null).zone.mask)).toBe(40);
    // as the bucket finds it from one pixel
    const single = tileZone(picture, [at(picture, 50, 20)], WHITE, 4, 0.1, whole(picture), null).zone;
    expect(single).toEqual(bucketZone(picture, { x: 50.5, y: 20.5 }, 4, 0.1));
  });

  it("is cut to its core, and says where it goes on beyond it and where it reaches its edge", () => {
    const picture = raster(60, 40, (set) => {
      for (let y = 0; y < 40; y++) set(25, y);
    });
    const core = { x0: 10, y0: 10, x1: 50, y1: 30 };
    const found = tileZone(picture, [at(picture, 40, 20)], WHITE, 0, 0.1, core, null);
    const { zone } = found;
    expect([zone.width, zone.height]).toEqual([40, 20]);
    // right of the wall, in the core: x from 26 to 49
    expect(count(zone.mask)).toBe(24 * 20);
    expect(zone.mask[0 * 40 + 15]).toBe(0);
    expect(zone.mask[0 * 40 + 16]).toBe(1);
    expect(zone.cut).toBe(true);
    expect(zone.contours).toHaveLength(1);
    // its corners cut by a quarter of a pixel square each
    expect(areaOf(zone.contours)).toBe(24 * 20 - 4 / 8);
    // one pixel outside the core: above and below it (x from 26 to 50), and on its right (y from 10 to 29)
    const beyond = new Set(found.beyond);
    expect(beyond.size).toBe(25 * 2 + 20);
    expect(beyond.has(at(picture, 50, 9))).toBe(true);
    expect(beyond.has(at(picture, 9, 20))).toBe(false);
    expect(beyond.has(at(picture, 40, 20))).toBe(false);
    // on the edge of the core: top and bottom rows (x from 26 to 49) and the right column
    const rim = new Set(found.rim);
    expect(rim.size).toBe(24 * 2 + 20 - 2);
    expect(rim.has(at(picture, 49, 10))).toBe(true);
    expect(rim.has(at(picture, 40, 20))).toBe(false);
    // the zone found in the whole picture goes on nowhere
    expect(tileZone(picture, [at(picture, 40, 20)], WHITE, 0, 0.1, whole(picture), null).beyond).toEqual([]);
  });

  it("closes the gaps, or not, as it is told", () => {
    // a wall with a gap of 2 pixels
    const picture = raster(60, 40, (set) => {
      for (let y = 0; y < 40; y++) if (y !== 19 && y !== 20) set(30, y);
    });
    const seed = [at(picture, 10, 20)];
    const closing = tileZone(picture, seed, WHITE, 4, 0.1, whole(picture), null);
    expect(closing.closing).toBe(true);
    expect(closing.zone.mask[20 * 60 + 50]).toBe(0);
    const open = tileZone(picture, seed, WHITE, 4, 0.1, whole(picture), false);
    expect(open.closing).toBe(false);
    expect(open.zone.mask[20 * 60 + 50]).toBe(1);
    // what goes on beyond the core: what it reached, not what it took back towards the borders
    const walled = raster(60, 40, (set) => {
      for (let y = 0; y < 40; y++) set(52, y);
    });
    const core = { x0: 10, y0: 10, x1: 50, y1: 30 };
    const near = tileZone(walled, [at(walled, 20, 20)], WHITE, 4, 0.1, core, null);
    expect(near.zone.mask[5 * 40 + 39]).toBe(1);
    expect(near.beyond.filter((i) => i % 60 === 50)).toEqual([]);
    // told to close them, a seed too close to a border is left out
    expect(count(tileZone(picture, [at(picture, 29, 5)], WHITE, 4, 0.1, whole(picture), true).zone.mask)).toBe(0);
    // not told: it decides at its first seed, as the bucket does
    const first = tileZone(picture, [at(picture, 29, 5)], WHITE, 4, 0.1, whole(picture), null);
    expect(first.closing).toBe(false);
    expect(first.zone.mask[20 * 60 + 50]).toBe(1);
  });
});

