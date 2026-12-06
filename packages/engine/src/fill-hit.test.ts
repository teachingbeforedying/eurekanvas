import { describe, expect, it } from "vitest";
import { type Camera, type Point, type Viewport, createCamera, screenToWorld } from "./camera";
import { DEFAULT_INK, type Item, type PlacedStroke, withFill, withTransform } from "./drawing";
import { createTransform } from "./transform";
import { add, fromNumber, shift } from "./dyadic";
import { inkAt, itemsAt, itemsInRectangle, orientedRectangle, screenRectangle } from "./hit";
import { pathAt } from "./part";
import { StrokeRecorder } from "./stroke";

// The middle of the screen is at (640, 360); with the starting view, world point (x, y) is at (640 + x, 360 + y).
const viewport: Viewport = { width: 1280, height: 720 };
const yellow = { color: "#ffff00", opacity: 0.5 };
const blue = { color: "#0000ff", opacity: 1 };

function pt(x: number, y: number): Point {
  return { x: fromNumber(x), y: fromNumber(y) };
}

/** A stroke through these points `[x, y]`, 2 thick. */
function stroke(points: readonly (readonly number[])[]): PlacedStroke {
  const recorder = new StrokeRecorder();
  for (const [x, y] of points) recorder.addPoint(pt(x as number, y as number), 0, 2);
  return recorder.stroke;
}

/** A square from (x, y), `side` wide, closed. */
const square = (x = 0, y = 0, side = 100): PlacedStroke => stroke([[x, y], [x + side, y], [x + side, y + side], [x, y + side], [x, y]]);

/** A ring: a square around a square hole, one stroke. */
const ring = (): PlacedStroke => stroke([[0, 0], [100, 0], [100, 100], [0, 100], [0, 0], [40, 40], [60, 40], [60, 60], [40, 60], [40, 40]]);

/** A camera `zLevel` levels deep, its middle at `center`. */
function deep(center: Point, zLevel: number): Camera {
  return createCamera({ center, zLevel });
}

/** The world rectangle from (x0, y0) to (x1, y1), along the axes. */
function rectangle(x0: Point["x"], y0: Point["y"], x1: Point["x"], y1: Point["y"]) {
  return orientedRectangle({ x: x0, y: y0 }, { x: x1, y: y1 }, pt(0, 0), 0);
}

/** The rectangle of the whole screen, for this camera. */
function screenOf(camera: Camera) {
  return screenRectangle(camera, screenToWorld(camera, viewport, { x: 0, y: 0 }), screenToWorld(camera, viewport, { x: viewport.width, y: viewport.height }));
}

describe("the inside of a filled stroke, as ink", () => {
  it("is taken by a click, except in a hole, and only when it is filled", () => {
    const camera = createCamera();
    expect(itemsAt([withFill(square(), yellow)], camera, viewport, { x: 690, y: 410 })).toEqual([0]);
    expect(itemsAt([square()], camera, viewport, { x: 690, y: 410 })).toEqual([]);
    expect(itemsAt([withFill(ring(), yellow)], camera, viewport, { x: 660, y: 380 })).toEqual([0]);
    expect(itemsAt([withFill(ring(), yellow)], camera, viewport, { x: 690, y: 410 })).toEqual([]);
    // under another object, it is still there: topmost first
    const items: Item[] = [withFill(square(), yellow), withFill(square(20, 20, 30), blue)];
    expect(itemsAt(items, camera, viewport, { x: 670, y: 390 })).toEqual([1, 0]);
    expect(itemsAt(items, camera, viewport, { x: 720, y: 440 })).toEqual([0]);
  });

  it("is not taken by a click when it covers the screen: a background", () => {
    for (const level of [10, 40, 300]) {
      const camera = deep(pt(50, 50), level);
      expect(itemsAt([withFill(square(), yellow)], camera, viewport, { x: 640, y: 360 })).toEqual([]);
    }
    // seen from close enough for its edge to be on the screen: taken
    expect(itemsAt([withFill(square(), yellow)], deep(pt(1, 50), 4), viewport, { x: 700, y: 360 })).toEqual([0]);
  });

  it("leads to the stroke of a group that is filled there", () => {
    const group: Item = { items: [square(200, 200), withFill(square(), yellow), square(300, 0)] };
    expect(pathAt(group, createCamera(), viewport, { x: 690, y: 410 })).toEqual([1]);
  });

  it("gives its ink to the pipette: under its line, over the strokes before it, even covering the screen", () => {
    const camera = createCamera();
    const line = stroke([[-50, 50], [150, 50]]);
    const filled = withFill(square(), yellow);
    // the fill, on the line drawn before it
    expect(inkAt([line, filled], camera, viewport, { x: 690, y: 410 })).toEqual(yellow);
    expect(inkAt([filled, line], camera, viewport, { x: 690, y: 410 })).toEqual(DEFAULT_INK);
    // in the same group too
    expect(inkAt([{ items: [line, filled] }], camera, viewport, { x: 690, y: 410 })).toEqual(yellow);
    expect(inkAt([{ items: [filled, line] }], camera, viewport, { x: 690, y: 410 })).toEqual(DEFAULT_INK);
    // its own line is over it
    expect(inkAt([filled], camera, viewport, { x: 640, y: 380 })).toEqual(DEFAULT_INK);
    expect(inkAt([filled], camera, viewport, { x: 680, y: 380 })).toEqual(yellow);
    expect(inkAt([withFill(ring(), yellow)], camera, viewport, { x: 690, y: 410 })).toBeNull();
    expect(inkAt([filled], deep(pt(50, 50), 300), viewport, { x: 10, y: 10 })).toEqual(yellow);
  });

  it("is touched by a rectangle, exactly, but does not make an object inside one", () => {
    const filled = [withFill(square(), yellow)];
    const middle = rectangle(fromNumber(40), fromNumber(40), fromNumber(60), fromNumber(60));
    expect(itemsInRectangle(filled, middle, "touching")).toEqual([0]);
    expect(itemsInRectangle([square()], middle, "touching")).toEqual([]);
    expect(itemsInRectangle(filled, middle, "inside")).toEqual([]);
    expect(itemsInRectangle([withFill(ring(), yellow)], rectangle(fromNumber(45), fromNumber(45), fromNumber(55), fromNumber(55)), "touching")).toEqual([]);
    expect(itemsInRectangle(filled, rectangle(fromNumber(200), fromNumber(40), fromNumber(260), fromNumber(60)), "touching")).toEqual([]);
  });

  it("is bounded by the segment that closes it, exactly, at any depth", () => {
    // a U, filled: its inside is closed by the segment from (100, 0) to (0, 0), without ink
    const u = [withFill(stroke([[0, 0], [0, 100], [100, 100], [100, 0]]), yellow)];
    for (const level of [0, 60, 1000]) {
      const [a, b] = [shift(fromNumber(1), -level - 1), shift(fromNumber(1), -level)];
      expect(itemsInRectangle(u, rectangle(fromNumber(40), a, fromNumber(60), b), "touching")).toEqual([0]);
      expect(itemsInRectangle(u, rectangle(fromNumber(40), add(fromNumber(0), shift(fromNumber(-1), -level)), fromNumber(60), shift(fromNumber(-1), -level - 1)), "touching")).toEqual([]);
    }
    // across that segment, its middle out of the inside
    expect(itemsInRectangle(u, rectangle(fromNumber(40), fromNumber(-10), fromNumber(60), fromNumber(2)), "touching")).toEqual([0]);
    expect(itemsInRectangle(u, rectangle(fromNumber(40), fromNumber(-10), fromNumber(60), fromNumber(-2)), "touching")).toEqual([]);
    // across it, no end inside, from one side to the other
    expect(itemsInRectangle(u, rectangle(fromNumber(40), fromNumber(-10), fromNumber(41), fromNumber(10)), "touching")).toEqual([0]);
  });

  it("follows a slanted edge, and a mirrored stroke", () => {
    const triangle = [withFill(stroke([[0, 0], [100, 0], [0, 100], [0, 0]]), yellow)];
    expect(itemsInRectangle(triangle, rectangle(fromNumber(50), fromNumber(40), fromNumber(53), fromNumber(43)), "touching")).toEqual([0]);
    expect(itemsInRectangle(triangle, rectangle(fromNumber(58), fromNumber(48), fromNumber(62), fromNumber(52)), "touching")).toEqual([]);
    // a U away from the origin
    const away = [withFill(stroke([[200, 0], [200, 100], [300, 100], [300, 0]]), yellow)];
    expect(itemsInRectangle(away, rectangle(fromNumber(240), fromNumber(2), fromNumber(260), fromNumber(10)), "touching")).toEqual([0]);
    // a U mirrored from top to bottom: its inside is above the axis
    const mirrored = withTransform(stroke([[0, 0], [0, 100], [100, 100], [100, 0]]), createTransform({ origin: pt(0, 0), mirror: true }));
    const u = [withFill(mirrored, yellow)];
    expect(itemsInRectangle(u, rectangle(fromNumber(40), fromNumber(-60), fromNumber(60), fromNumber(-40)), "touching")).toEqual([0]);
    expect(itemsInRectangle(u, rectangle(fromNumber(40), fromNumber(40), fromNumber(60), fromNumber(60)), "touching")).toEqual([]);
  });

  it("is not touched when its ends meet at a point on the line of a side of the rectangle, away from it", () => {
    // a closed triangle, the lower left half of a square: the rectangle is on the line y = 0, through its ends, far from its ink
    const triangle = [withFill(stroke([[0, 0], [100, 100], [0, 100], [0, 0]]), yellow)];
    expect(itemsInRectangle(triangle, rectangle(fromNumber(60), fromNumber(0), fromNumber(80), fromNumber(10)), "touching")).toEqual([]);
    expect(itemsInRectangle(triangle, rectangle(fromNumber(60), fromNumber(0), fromNumber(80), fromNumber(70)), "touching")).toEqual([0]);
  });

  it("is not touched by the screen when it covers it: a background in that view", () => {
    const filled = [withFill(square(), yellow)];
    const camera = deep(pt(50, 50), 30);
    expect(itemsInRectangle(filled, screenOf(camera), "touching", { camera, viewport })).toEqual([]);
    expect(itemsInRectangle(filled, screenOf(camera), "touching")).toEqual([0]);
    // its edge on the screen: touched
    const near = deep(pt(1, 50), 4);
    expect(itemsInRectangle(filled, screenOf(near), "touching", { camera: near, viewport })).toEqual([0]);
  });
});
