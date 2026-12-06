import { describe, expect, it } from "vitest";
import { type Camera, type Point, type Viewport, createCamera, screenToWorld } from "./camera";
import { type Area, type Item, DEFAULT_INK, drawingFromJSON, drawingToJSON, isArea, isGroup, itemStrokes, withTransform } from "./drawing";
import { add, fromNumber, shift } from "./dyadic";
import { coversScreen, fillOutline, insideFill, selectDrawableFills } from "./fill";
import { inkAt, isBackground, itemBounds, itemsAt, itemsInRectangle, orientedRectangle, screenRectangle } from "./hit";
import { pathAt } from "./part";
import { NO_LINE, placedSections } from "./placement";
import { drawableProjection, selectDrawableSections } from "./render";
import { StrokeRecorder } from "./stroke";
import { createTransform } from "./transform";

// The middle of the screen is at (640, 360); with the starting view, world point (x, y) is at (640 + x, 360 + y).
const viewport: Viewport = { width: 1280, height: 720 };
const yellow = { color: "#ffff00", opacity: 0.5 };
const DEPTHS = [20, 60, 300, 1000];

function pt(x: number, y: number): Point {
  return { x: fromNumber(x), y: fromNumber(y) };
}

const squareContour = (x: number, y: number, side: number) => [
  { x, y },
  { x: x + side, y },
  { x: x + side, y: y + side },
  { x, y: y + side },
];

/** A square from (0, 0) to (100, 100), with a square hole from (40, 40) to (60, 60): at level 0, its anchor at the origin. */
function framed(zLevel = 0, anchor: Point = pt(0, 0)): Area {
  return { anchor, zLevel, contours: [squareContour(0, 0, 100), squareContour(40, 40, 20)], fill: yellow };
}

/** A camera `zLevel` levels deep, its middle at `center` moved by (`dx`, `dy`) pixels of that depth. */
function deep(center: Point, zLevel: number, dx = 0, dy = 0): Camera {
  return createCamera({ center: { x: add(center.x, shift(fromNumber(dx), -zLevel)), y: add(center.y, shift(fromNumber(dy), -zLevel)) }, zLevel });
}

function line(points: readonly (readonly [number, number])[]): Item {
  const recorder = new StrokeRecorder();
  for (const [x, y] of points) recorder.addPoint(pt(x, y), 0, 2);
  return recorder.stroke;
}

const outlineOf = (item: Item, camera: Camera) => fillOutline(placedSections(item), camera, viewport);

describe("an area", () => {
  it("is an object of its own, with no stroke", () => {
    const area = framed();
    expect(isArea(area)).toBe(true);
    expect(isGroup(area)).toBe(false);
    expect(isArea(line([[0, 0], [1, 1]]))).toBe(false);
    expect(itemStrokes({ items: [area, line([[0, 0], [1, 1]])] })).toHaveLength(1);
  });

  it("keeps its anchor, its level, its contours, its fill and its transform in the file, exactly", () => {
    const deepAnchor = { x: shift(fromNumber(5), -900), y: fromNumber(-3) };
    const area = withTransform(framed(7, deepAnchor), createTransform({ origin: pt(1, 2), angle: 90, mirror: true }));
    const drawing = { items: [area, { items: [framed()] }], view: createCamera() };
    const json = JSON.parse(JSON.stringify(drawingToJSON(drawing)));
    expect(json.version).toBe(4);
    expect(json.items[0].area).toEqual({
      anchor: { x: "5/2^900", y: "-3/2^0" },
      zLevel: 7,
      contours: [[[0, 0], [100, 0], [100, 100], [0, 100]], [[40, 40], [60, 40], [60, 60], [40, 60]]],
    });
    expect(json.items[0].fill).toEqual(yellow);
    expect(drawingFromJSON(json)).toEqual(drawing);
  });

  it("is read strictly", () => {
    const json = JSON.parse(JSON.stringify(drawingToJSON({ items: [framed()], view: createCamera() })));
    const read = (change: (item: { area: Record<string, unknown>; fill?: unknown }) => void) => {
      const copy = JSON.parse(JSON.stringify(json));
      change(copy.items[0]);
      return () => drawingFromJSON(copy);
    };
    expect(read(() => undefined)).not.toThrow();
    expect(read((item) => void (item.fill = { color: "#FF0000", opacity: 1 }))()).toMatchObject({ items: [{ fill: { color: "#ff0000" } }] });
    const bad: ((item: { area: Record<string, unknown>; fill?: unknown }) => void)[] = [
      (item) => void (item.area = [] as unknown as Record<string, unknown>),
      (item) => void (item.area = null as unknown as Record<string, unknown>),
      (item) => void (item.area["contours"] = []),
      (item) => void (item.area["contours"] = "square"),
      (item) => void (item.area["contours"] = [[[0, 0], [1, 1]]]),
      (item) => void (item.area["contours"] = [[[0, 0], [1, 1], [2, "0"]]]),
      (item) => void (item.area["contours"] = [[[0, 0], [1, 1], [2, null]]]),
      (item) => void (item.area["contours"] = [[[0, 0], [1, 1], [2, 0, 3]]]),
      (item) => void (item.area["contours"] = [[[0, 0], [1, 1], 7]]),
      (item) => void (item.area["contours"] = ["square", [[0, 0], [1, 1], [2, 0]]]),
      (item) => void (item.area["zLevel"] = 1.5),
      (item) => void delete item.area["zLevel"],
      (item) => void (item.area["anchor"] = { x: 0, y: 0 }),
      (item) => void delete item.fill,
      (item) => void (item.fill = { color: "red", opacity: 1 }),
    ];
    bad.forEach((change, index) => expect(read(change), `change ${index}`).toThrow(SyntaxError));
    // not a number that JSON can hold: as a JavaScript value read directly
    const infinite = JSON.parse(JSON.stringify(json));
    infinite.items[0].area.contours[0][1][0] = Infinity;
    expect(() => drawingFromJSON(infinite)).toThrow(/finite/);
  });

  it("is placed as its contours, each closed, without thickness or line, with its fill", () => {
    const area = framed(3);
    const sections = placedSections(area);
    expect(sections).toHaveLength(2);
    for (const placed of sections) {
      expect(placed).toMatchObject({ area: true, fill: yellow, ink: NO_LINE, owner: area, zLevel: 3 });
      expect(placed.section.points[0]).toEqual(placed.section.points[placed.section.points.length - 1]);
      expect(placed.section.points.every((p) => p.width === 0)).toBe(true);
    }
    expect(sections[0]?.section.points).toHaveLength(5);
    // placed by a transform, inside a group
    const moved = placedSections({ items: [withTransform(area, createTransform({ position: pt(10, 10) }))] });
    expect(moved.map((placed) => placed.area)).toEqual([true, true]);
    expect(moved[0]?.anchor).toEqual(pt(10, 10));
    // and no line to draw
    const camera = createCamera();
    expect(selectDrawableSections(sections, camera, viewport)).toEqual([]);
    for (const level of DEPTHS) expect(selectDrawableSections(placedSections(framed()), deep(pt(0, 50), level), viewport)).toEqual([]);
    expect(sections.every((placed) => drawableProjection(placed, camera, viewport) === null)).toBe(true);
    expect(isBackground(area, { camera: deep(pt(50, 50), 40), viewport })).toBe(false);
  });

  it("fills its contours by the even-odd rule: a contour inside another is a hole", () => {
    const commands = outlineOf(framed(), createCamera());
    expect(commands.filter((c) => c.type === "M")).toHaveLength(2);
    expect(commands.filter((c) => c.type === "Z")).toHaveLength(2);
    expect(insideFill(commands, { x: 650, y: 370 })).toBe(true);
    expect(insideFill(commands, { x: 690, y: 410 })).toBe(false); // the hole
    expect(insideFill(commands, { x: 750, y: 410 })).toBe(false);
    // two islands, side by side
    const islands: Area = { anchor: pt(0, 0), zLevel: 0, contours: [squareContour(0, 0, 50), squareContour(100, 0, 50)], fill: yellow };
    const both = outlineOf(islands, createCamera());
    expect(insideFill(both, { x: 660, y: 380 })).toBe(true);
    expect(insideFill(both, { x: 760, y: 380 })).toBe(true);
    expect(insideFill(both, { x: 715, y: 380 })).toBe(false);
    // one island off the screen: only the other
    const far: Area = { anchor: pt(0, 0), zLevel: 0, contours: [squareContour(0, 0, 50), squareContour(5000, 0, 50)], fill: yellow };
    expect(outlineOf(far, createCamera()).filter((c) => c.type === "M")).toHaveLength(1);
    expect(outlineOf({ ...far, contours: [squareContour(5000, 0, 50)] }, createCamera())).toEqual([]);
  });

  it("is drawn with its contours placed by its level and its transform", () => {
    // level 2: a local unit is a quarter of a world unit
    expect(insideFill(outlineOf(framed(2), createCamera()), { x: 645, y: 365 })).toBe(true);
    expect(insideFill(outlineOf(framed(2), createCamera()), { x: 670, y: 365 })).toBe(false);
    // turned by a quarter, clockwise on the screen: the square is now on the left
    const turned = withTransform(framed(), createTransform({ angle: 90 }));
    expect(insideFill(outlineOf(turned, createCamera()), { x: 630, y: 370 })).toBe(true);
    expect(insideFill(outlineOf(turned, createCamera()), { x: 650, y: 370 })).toBe(false);
    // mirrored: above the axis
    const mirrored = withTransform(framed(), createTransform({ mirror: true }));
    expect(insideFill(outlineOf(mirrored, createCamera()), { x: 650, y: 350 })).toBe(true);
    expect(insideFill(outlineOf(mirrored, createCamera()), { x: 650, y: 370 })).toBe(false);
  });

  it("keeps its edge exact at any depth, and covers the screen seen from inside", () => {
    for (const level of DEPTHS) {
      // the left edge, at x = 0, in the middle of the screen
      const commands = outlineOf(framed(), deep(pt(0, 20), level));
      expect(insideFill(commands, { x: 641, y: 360 })).toBe(true);
      expect(insideFill(commands, { x: 639, y: 360 })).toBe(false);
      // the hole's edge, at x = 40
      const hole = outlineOf(framed(), deep(pt(40, 50), level));
      expect(insideFill(hole, { x: 639, y: 360 })).toBe(true);
      expect(insideFill(hole, { x: 641, y: 360 })).toBe(false);
      const inside = deep(pt(20, 20), level);
      expect(coversScreen(outlineOf(framed(), inside), viewport)).toBe(true);
      expect(selectDrawableFills(placedSections(framed()), inside, viewport)[0]?.background).toBe(true);
    }
    // an area made very deep, seen at its depth
    const tiny = framed(1000, { x: shift(fromNumber(1), -900), y: fromNumber(0) });
    const camera = createCamera({ center: { x: add(shift(fromNumber(1), -900), shift(fromNumber(50), -1000)), y: shift(fromNumber(10), -1000) }, zLevel: 1000 });
    const commands = outlineOf(tiny, camera);
    expect(insideFill(commands, { x: 640, y: 360 })).toBe(true); // (50, 10): in the frame
    expect(insideFill(commands, { x: 640, y: 400 })).toBe(false); // (50, 50): the hole
    // the hole on the screen: the screen is not covered
    expect(coversScreen(outlineOf(framed(), deep(pt(50, 50), 2)), viewport)).toBe(false);
  });

  it("is drawn as one fill, where its contours come among the sections", () => {
    const before = line([[0, 200], [10, 200]]);
    const fills = selectDrawableFills([...placedSections(before), ...placedSections(framed())], createCamera(), viewport);
    expect(fills).toHaveLength(1);
    expect(fills[0]).toMatchObject({ ink: yellow, first: 1, background: false });
  });

  it("is taken by a click inside, not in its hole, not near its edge, and not when it covers the screen", () => {
    const camera = createCamera();
    expect(itemsAt([framed()], camera, viewport, { x: 650, y: 370 }, 4)).toEqual([0]);
    expect(itemsAt([framed()], camera, viewport, { x: 690, y: 410 }, 4)).toEqual([]);
    expect(itemsAt([framed()], camera, viewport, { x: 638, y: 370 }, 4)).toEqual([]); // no line: no tolerance around it
    expect(itemsAt([framed()], deep(pt(20, 20), 30), viewport, { x: 640, y: 360 })).toEqual([]);
    expect(pathAt({ items: [line([[300, 300], [310, 300]]), framed()] }, camera, viewport, { x: 650, y: 370 })).toEqual([1]);
  });

  it("gives its ink to the pipette, over what was drawn before it", () => {
    const camera = createCamera();
    const across = line([[-50, 10], [150, 10]]);
    expect(inkAt([across, framed()], camera, viewport, { x: 680, y: 370 })).toEqual(yellow);
    expect(inkAt([framed(), across], camera, viewport, { x: 680, y: 370 })).toEqual(DEFAULT_INK);
    expect(inkAt([framed()], camera, viewport, { x: 690, y: 410 })).toBeNull();
    expect(inkAt([framed()], deep(pt(20, 20), 300), viewport, { x: 5, y: 5 })).toEqual(yellow);
  });

  it("is taken by a rectangle, exactly: touching its inside or its edge, or all inside it", () => {
    const r = (x0: number, y0: number, x1: number, y1: number) => orientedRectangle(pt(x0, y0), pt(x1, y1), pt(0, 0), 0);
    const items = [framed()];
    expect(itemsInRectangle(items, r(5, 5, 10, 10), "touching")).toEqual([0]);
    expect(itemsInRectangle(items, r(45, 45, 55, 55), "touching")).toEqual([]); // in the hole
    expect(itemsInRectangle(items, r(35, 45, 45, 55), "touching")).toEqual([0]); // across the edge of the hole
    expect(itemsInRectangle(items, r(-10, 45, -1, 55), "touching")).toEqual([]);
    expect(itemsInRectangle(items, r(-10, 45, 1, 55), "touching")).toEqual([0]);
    expect(itemsInRectangle(items, r(-1, -1, 101, 101), "inside")).toEqual([0]);
    expect(itemsInRectangle(items, r(-1, -1, 99, 101), "inside")).toEqual([]);
    // at depth, by its exact edge
    for (const level of DEPTHS) {
      const tiny = shift(fromNumber(1), -level);
      const touching = orientedRectangle({ x: tiny, y: fromNumber(50) }, { x: add(tiny, tiny), y: fromNumber(51) }, pt(0, 0), 0);
      const outside = orientedRectangle({ x: shift(fromNumber(-2), -level), y: fromNumber(50) }, { x: shift(fromNumber(-1), -level), y: fromNumber(51) }, pt(0, 0), 0);
      expect(itemsInRectangle(items, touching, "touching")).toEqual([0]);
      expect(itemsInRectangle(items, outside, "touching")).toEqual([]);
    }
    // two islands: nothing between their contours, though one follows the other (here, from (0, -100) back to (0, 100))
    const triangle = [{ x: 0, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 0 }];
    const islands: Area = { anchor: pt(0, 0), zLevel: 0, contours: [triangle, squareContour(0, -150, 50).slice(3).concat(squareContour(0, -150, 50).slice(0, 3))], fill: yellow };
    expect(islands.contours[1]?.[0]).toEqual({ x: 0, y: -100 });
    expect(itemsInRectangle([islands], r(-5, 20, 5, 40), "touching")).toEqual([]);
    expect(itemsInRectangle([islands], r(-5, 20, 85, 40), "touching")).toEqual([0]);
    // the screen, from inside: a background, not taken
    const camera = deep(pt(20, 20), 30);
    const screen = screenRectangle(camera, screenToWorld(camera, viewport, { x: 0, y: 0 }), screenToWorld(camera, viewport, { x: 1280, y: 720 }));
    expect(itemsInRectangle(items, screen, "touching", { camera, viewport })).toEqual([]);
  });

  it("has the box of its contours", () => {
    const bounds = itemBounds(framed());
    expect(bounds).toEqual({ minX: fromNumber(0), minY: fromNumber(0), maxX: fromNumber(100), maxY: fromNumber(100) });
  });
});
