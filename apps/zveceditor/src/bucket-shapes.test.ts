import { describe, expect, it } from "vitest";
import { type Area, type Item, type PlacedStroke, type Viewport, createCamera, fromNumber, placedSections } from "@eurekanvas/engine";
import { bucketPlace, polygonsOf, shapeOf } from "./bucket-shapes";

// With the starting view, world point (x, y) is at screen (100 + x, 60 + y); twice as close with `close`.
const viewport: Viewport = { width: 200, height: 120 };
const close = createCamera({ factor: 2 });

const stroke = (fill?: PlacedStroke["fill"]): PlacedStroke => ({
  sections: [{ anchor: { x: fromNumber(0), y: fromNumber(0) }, zLevel: 0, points: [{ x: 0, y: 0, width: 4 }, { x: 10, y: 0, width: 2 }, { x: 10, y: 10, width: 2 }] }],
  ...(fill && { fill }),
});

const square = (size: number, fill = { color: "#0000ff", opacity: 1 }): Area => ({
  anchor: { x: fromNumber(0), y: fromNumber(0) },
  zLevel: 0,
  contours: [[{ x: 0, y: 0 }, { x: size, y: 0 }, { x: size, y: size }, { x: 0, y: size }]],
  fill,
});

const shape = (item: Item, camera = close) => shapeOf(item, placedSections(item), camera, viewport);

describe("the drawing as the bucket sees it", () => {
  it("sees a stroke as its middle line on the screen, half as thick as its ink there", () => {
    const seen = shape(stroke());
    expect(seen.line).toEqual([{ x: 100, y: 60 }, { x: 120, y: 60 }, { x: 120, y: 80 }]);
    expect(seen.radii).toEqual([4, 2, 2]);
    expect(seen.fill).toEqual([]);
    expect(seen.drawn).toBe(true);
  });

  it("sees its inside only when it is filled with a visible ink", () => {
    expect(shape(stroke({ color: "#ff0000", opacity: 1 })).fill).toHaveLength(1);
    expect(shape(stroke({ color: "#ff0000", opacity: 0 })).fill).toEqual([]);
  });

  it("sees an area as its inside, without a line, drawn when it is half a pixel or more", () => {
    const seen = shape(square(10));
    expect(seen.line).toEqual([]);
    expect(seen.fill).toHaveLength(1);
    expect(seen.drawn).toBe(true);
    expect(shape(square(0.2)).drawn).toBe(false);
    expect(shape(square(0.25)).drawn).toBe(true);
    expect(shape(square(10, { color: "#0000ff", opacity: 0 })).drawn).toBe(false);
  });

  it("reads the polygons of path commands", () => {
    expect(polygonsOf([{ type: "M", x: 0, y: 0 }, { type: "L", x: 1, y: 0 }, { type: "L", x: 1, y: 1 }, { type: "Z" }, { type: "M", x: 5, y: 5 }, { type: "L", x: 6, y: 5 }])).toEqual([
      [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }],
      [{ x: 5, y: 5 }, { x: 6, y: 5 }],
    ]);
  });
});

describe("where the bucket puts its area", () => {
  // two top-level strokes, then a group of a stroke and a group of two strokes
  const places = [[0], [1], [2, 0], [2, 1, 0], [2, 1, 1]];

  it("under the whole drawing, when the page gives it its colour", () => {
    expect(bucketPlace(places, null, [1, 3], [])).toEqual({ root: null, path: [], at: 0, covered: false });
  });

  it("just above what gives it its colour, in the deepest group that holds it, its borders and its details", () => {
    expect(bucketPlace(places, 0, [1, 2], [])).toEqual({ root: null, path: [], at: 1, covered: false });
    expect(bucketPlace(places, 2, [3, 4], [])).toEqual({ root: 2, path: [], at: 1, covered: false });
    expect(bucketPlace(places, 3, [4], [])).toEqual({ root: 2, path: [1], at: 1, covered: false });
    // a detail out of the group: in the drawing itself
    expect(bucketPlace(places, 3, [4], [1])).toEqual({ root: null, path: [], at: 3, covered: true });
    // alone: in the group that holds it
    expect(bucketPlace(places, 3, [], [])).toEqual({ root: 2, path: [1], at: 1, covered: false });
  });

  it("says when a border would be under it: under its colour, or with it in a child of the group", () => {
    expect(bucketPlace(places, 1, [0], []).covered).toBe(true);
    // the border 4 is above the colour 3, but both are in the child of the drawing where the area goes above
    expect(bucketPlace(places, 3, [4, 1], [])).toEqual({ root: null, path: [], at: 3, covered: true });
  });
});
