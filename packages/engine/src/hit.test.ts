import { describe, expect, it } from "vitest";
import { ORIGIN, type Point, type Viewport, createCamera, screenToWorld } from "./camera";
import { DEFAULT_INK, type Item, withInk, withPointInks, withTransform } from "./drawing";
import { type Dyadic, add, fromNumber, shift } from "./dyadic";
import {
  boundsFromCorners,
  boundsOf,
  inkAt,
  isBackground,
  itemBounds,
  itemsAt,
  itemsInRectangle,
  orientedRectangle,
  rectangleOnScreen,
  screenRectangle,
  worldRectangle,
} from "./hit";
import { placedSections } from "./placement";
import { selectDrawableSections } from "./render";
import { type Stroke, StrokeRecorder } from "./stroke";
import { createTransform } from "./transform";

// With the default camera (level 0, centre at the world origin), world point (x, y) is at screen (640 + x, 360 + y).
const viewport: Viewport = { width: 1280, height: 720 };
const camera = createCamera();

function pt(x: number, y: number): Point {
  return { x: fromNumber(x), y: fromNumber(y) };
}

function stroke(points: readonly (readonly [number, number])[], zLevel = 0, width = 1): Stroke {
  const recorder = new StrokeRecorder();
  for (const [x, y] of points) recorder.addPoint(pt(x, y), zLevel, width);
  return recorder.stroke;
}

/** The exact rectangle from (x1, y1) to (x2, y2). */
function rect(x1: number, y1: number, x2: number, y2: number) {
  return boundsFromCorners(pt(x1, y1), pt(x2, y2));
}

/** The same, as a rectangle to select with, not turned. */
function area(x1: number, y1: number, x2: number, y2: number) {
  return worldRectangle(rect(x1, y1, x2, y2));
}

/** `whole + fraction * 2^-k`, exactly. */
function exact(whole: number, fraction: number, k: number): Dyadic {
  return add(fromNumber(whole), shift(fromNumber(fraction), -k));
}

describe("itemsAt", () => {
  it("takes a stroke under the pointer, or at most `tolerance` pixels from the edge of its ink", () => {
    const line = stroke([[0, 0], [100, 0]], 0, 2); // 1 pixel on each side of y = 0
    expect(itemsAt([line], camera, viewport, { x: 690, y: 360 })).toEqual([0]);
    expect(itemsAt([line], camera, viewport, { x: 690, y: 365 }, 4)).toEqual([0]); // 4 pixels from the edge
    expect(itemsAt([line], camera, viewport, { x: 690, y: 365 }, 3.9)).toEqual([]);
    expect(itemsAt([line], camera, viewport, { x: 743, y: 360 }, 2)).toEqual([0]); // beyond the round end
    expect(itemsAt([line], camera, viewport, { x: 743, y: 360 }, 1.9)).toEqual([]);
  });

  it("counts the thickness of the stroke, point by point", () => {
    const thick = stroke([[0, 0], [100, 0]], 0, 20);
    expect(itemsAt([thick], camera, viewport, { x: 690, y: 369 })).toEqual([0]);
    expect(itemsAt([thick], camera, viewport, { x: 690, y: 371 })).toEqual([]);

    // from 2 to 20 units thick: 11 in the middle
    const recorder = new StrokeRecorder();
    recorder.addPoint(pt(0, 0), 0, 2);
    recorder.addPoint(pt(100, 0), 0, 20);
    const tapered = recorder.stroke;
    expect(itemsAt([tapered], camera, viewport, { x: 690, y: 365.4 })).toEqual([0]);
    expect(itemsAt([tapered], camera, viewport, { x: 690, y: 365.6 })).toEqual([]);

    const dot = stroke([[0, 0]], 0, 10);
    expect(itemsAt([dot], camera, viewport, { x: 645, y: 360 })).toEqual([0]);
    expect(itemsAt([dot], camera, viewport, { x: 646, y: 360 })).toEqual([]);
  });

  it("measures the tolerance in pixels of the screen, whatever the zoom", () => {
    const line = stroke([[0, 0], [100, 0]], 0, 1);
    const zoomed = createCamera({ zLevel: 2 }); // 4 pixels per unit: the stroke is 4 pixels thick
    expect(itemsAt([line], zoomed, viewport, { x: 800, y: 365 }, 3)).toEqual([0]);
    expect(itemsAt([line], zoomed, viewport, { x: 800, y: 365 }, 2.9)).toEqual([]);
  });

  it("gives the objects topmost first, and takes a group by any of its strokes", () => {
    const below = stroke([[0, 0], [100, 0]]);
    const crossing = stroke([[50, -50], [50, 50]]);
    const elsewhere = stroke([[300, 100], [400, 100]]);
    const group: Item = { items: [elsewhere, crossing] };
    const above = stroke([[40, 0], [60, 0]]);
    const items = [below, group, above];
    expect(itemsAt(items, camera, viewport, { x: 690, y: 360 })).toEqual([2, 1, 0]);
    expect(itemsAt(items, camera, viewport, { x: 990, y: 460 })).toEqual([1]);
    expect(itemsAt(items, camera, viewport, { x: 600, y: 600 }, 4)).toEqual([]);
    expect(itemsAt([], camera, viewport, { x: 690, y: 360 })).toEqual([]);
  });

  it("finds the ink where a turned view shows it", () => {
    const line = stroke([[0, 0], [100, 0]], 0, 2);
    const quarter = createCamera({ angle: 90 }); // the line goes down the screen from the middle
    expect(itemsAt([line], quarter, viewport, { x: 640, y: 410 })).toEqual([0]);
    expect(itemsAt([line], quarter, viewport, { x: 645, y: 410 }, 4)).toEqual([0]);
    expect(itemsAt([line], quarter, viewport, { x: 645, y: 410 }, 3.9)).toEqual([]);
    expect(itemsAt([line], quarter, viewport, { x: 690, y: 360 }, 4)).toEqual([]); // where it is in a straight view
    const thirty = createCamera({ angle: 30 });
    const along = { x: 640 + 50 * Math.cos(Math.PI / 6), y: 360 + 50 * Math.sin(Math.PI / 6) };
    expect(itemsAt([line], thirty, viewport, along)).toEqual([0]);
    expect(itemsAt([line], thirty, viewport, { x: along.x + 3, y: along.y - 5 }, 4)).toEqual([]);
  });

  it("finds the ink where a mirrored view shows it, mirrored and turned objects included", () => {
    const leftRight = createCamera({ angle: 180, mirror: true });
    const line = stroke([[0, 0], [100, 0]], 0, 2);
    expect(itemsAt([line], leftRight, viewport, { x: 590, y: 360 })).toEqual([0]);
    expect(itemsAt([line], leftRight, viewport, { x: 690, y: 360 }, 4)).toEqual([]);
    // a quarter turn of a mirrored view sends a vertical line to the right, not to the left
    const down = stroke([[0, 0], [0, 100]], 0, 2);
    const mirroredQuarter = createCamera({ angle: 90, mirror: true });
    expect(itemsAt([down], mirroredQuarter, viewport, { x: 690, y: 360 })).toEqual([0]);
    expect(itemsAt([down], mirroredQuarter, viewport, { x: 590, y: 360 }, 4)).toEqual([]);
    // two mirrors: a line going down, mirrored by its object, goes down again in a view mirrored from top to bottom
    const up = withTransform(stroke([[0, 0], [0, 50]], 0, 2), createTransform({ origin: pt(0, 0), mirror: true }));
    const topBottom = createCamera({ mirror: true });
    expect(itemsAt([up], topBottom, viewport, { x: 640, y: 385 })).toEqual([0]);
    expect(itemsAt([up], topBottom, viewport, { x: 640, y: 335 }, 4)).toEqual([]);
    // a turned object in a mirrored, turned view: R(30) · M · R(90) = R(-60) · M
    const turned = withTransform(line, createTransform({ origin: pt(0, 0), angle: 90 }));
    const thirty = createCamera({ angle: 30, mirror: true });
    const along = { x: 640 + 50 * Math.cos(-Math.PI / 3), y: 360 + 50 * Math.sin(-Math.PI / 3) };
    expect(itemsAt([turned], thirty, viewport, along)).toEqual([0]);
    const wrongWay = { x: 640 + 50 * Math.cos((2 * Math.PI) / 3), y: 360 + 50 * Math.sin((2 * Math.PI) / 3) }; // R(30 + 90) · M
    expect(itemsAt([turned], thirty, viewport, wrongWay, 4)).toEqual([]);
  });

  it("draws what a mirrored view brings onto the screen, and only that", () => {
    // R(30) · (300, 300) is below the screen; R(30) · M · (300, 300) is on it, to the right
    const short = stroke([[300, 300], [305, 300]]);
    const thirty = createCamera({ angle: 30 });
    expect(selectDrawableSections(placedSections(short), thirty, viewport)).toEqual([]);
    expect(selectDrawableSections(placedSections(short), { ...thirty, mirror: true }, viewport)).toHaveLength(1);
  });

  it("does not take what is not drawn: a section too small to see cannot be hit", () => {
    const tiny = stroke([[0, 0], [0.25, 0]], 10); // a quarter of a pixel
    expect(itemsAt([tiny], camera, viewport, { x: 640, y: 360 }, 4)).toEqual([]);
    expect(itemsAt([tiny], camera, viewport, { x: 640, y: 360 }, 4, { minPixels: 0 })).toEqual([0]);
  });
});

describe("itemsInRectangle", () => {
  it("takes what is entirely inside (`inside`) or what it touches (`touching`), in drawing order", () => {
    const within = stroke([[0, 0], [50, 0]]);
    const across = stroke([[40, 0], [100, 0]]);
    const away = stroke([[200, 0], [300, 0]]);
    const items = [across, away, within];
    expect(itemsInRectangle(items, area(-10, -10, 60, 10), "inside")).toEqual([2]);
    expect(itemsInRectangle(items, area(-10, -10, 60, 10), "touching")).toEqual([0, 2]);
    expect(itemsInRectangle(items, area(60, 10, -10, -10), "touching")).toEqual([0, 2]); // corners in any order
    expect(itemsInRectangle([], area(-10, -10, 60, 10), "touching")).toEqual([]);
  });

  it("counts the ink, thickness included, not the box of the stroke", () => {
    const diagonal = stroke([[0, 0], [100, 100]]);
    expect(itemsInRectangle([diagonal], area(80, 0, 100, 20), "touching")).toEqual([]); // in its box, off its ink
    expect(itemsInRectangle([diagonal], area(40, 40, 60, 45), "touching")).toEqual([0]);

    const thick = stroke([[0, 0], [50, 0]], 0, 10); // 5 units on each side
    expect(itemsInRectangle([thick], area(0, 4, 10, 20), "touching")).toEqual([0]);
    expect(itemsInRectangle([thick], area(0, 6, 10, 20), "touching")).toEqual([]);
    expect(itemsInRectangle([thick], area(-1, -1, 51, 1), "inside")).toEqual([]); // its points are inside, its ink is not
    expect(itemsInRectangle([thick], area(-6, -6, 56, 6), "inside")).toEqual([0]);

    // thin along y = 0, thick (20 units) far away: the box of the ink reaches 10 units above the thin part
    const recorder = new StrokeRecorder();
    for (const [x, y, width] of [[0, 0, 1], [50, 0, 1], [50, 100, 1], [300, 100, 20]] as const) recorder.addPoint(pt(x, y), 0, width);
    const thinThenThick = recorder.stroke;
    expect(itemsInRectangle([thinThenThick], area(0, -8, 40, -2), "touching")).toEqual([]);
    expect(itemsInRectangle([thinThenThick], area(0, -8, 40, -0.4), "touching")).toEqual([0]);

    const dot = stroke([[0, 0]], 0, 10);
    expect(itemsInRectangle([dot], area(3, -1, 10, 1), "touching")).toEqual([0]);
    expect(itemsInRectangle([dot], area(6, -1, 10, 1), "touching")).toEqual([]);
  });

  it("takes a group whole: touched by one of its strokes, or inside with all of them", () => {
    const group: Item = { items: [stroke([[0, 0], [10, 0]]), stroke([[100, 0], [110, 0]])] };
    expect(itemsInRectangle([group], area(-5, -5, 20, 5), "touching")).toEqual([0]);
    expect(itemsInRectangle([group], area(-5, -5, 20, 5), "inside")).toEqual([]);
    expect(itemsInRectangle([group], area(-5, -5, 120, 5), "inside")).toEqual([0]);
  });

  it("is exact far deeper than a number could tell apart", () => {
    // 100 units of level 60 long, starting at (1, 1): about 10^-16 world units, invisible from level 0
    const recorder = new StrokeRecorder();
    recorder.addPoint(pt(1, 1), 60);
    recorder.addPoint({ x: exact(1, 100, 60), y: fromNumber(1) }, 60);
    const tiny = recorder.stroke;
    expect(itemsInRectangle([tiny], area(0, 0, 2, 2), "inside")).toEqual([0]);
    const fromMiddle = { minX: exact(1, 50, 60), minY: fromNumber(0), maxX: fromNumber(2), maxY: fromNumber(2) };
    expect(itemsInRectangle([tiny], worldRectangle(fromMiddle), "inside")).toEqual([]);
    expect(itemsInRectangle([tiny], worldRectangle(fromMiddle), "touching")).toEqual([0]);
    const beyond = { ...fromMiddle, minX: exact(1, 102, 60) };
    expect(itemsInRectangle([tiny], worldRectangle(beyond), "touching")).toEqual([]);
  });

  it("is exact for a huge stroke seen through a small rectangle", () => {
    // 100 units of level -60 long: 100 * 2^60 world units, and 2^59 on each side of y = 0
    const huge = stroke([[0, 0], [100 * 2 ** 60, 0]], -60);
    const middle = 50 * 2 ** 60;
    expect(itemsInRectangle([huge], area(middle, 2 ** 58, middle + 1, 2 ** 58 + 1), "touching")).toEqual([0]);
    expect(itemsInRectangle([huge], area(middle, 2 ** 60, middle + 1, 2 ** 60 + 1), "touching")).toEqual([]);
  });

  it("follows the sides of a turned view", () => {
    // turned by -45°, the diagonal from (0, 0) to (100, 100) is horizontal: from 0 to 141.4 along the first axis
    const diagonal = stroke([[0, 0], [100, 100]]);
    const aside = stroke([[100, 0], [110, 0]]);
    const thin = { origin: ORIGIN, angle: 315, bounds: rect(-5, -3, 150, 3) };
    expect(itemsInRectangle([diagonal, aside], thin, "inside")).toEqual([0]);
    expect(itemsInRectangle([diagonal, aside], thin, "touching")).toEqual([0]);
    // a thin rectangle across the middle of the diagonal, which its straight box would not tell apart
    const across = { origin: ORIGIN, angle: 315, bounds: rect(60, -20, 80, 20) };
    expect(itemsInRectangle([diagonal, aside], across, "touching")).toEqual([0]);
    expect(itemsInRectangle([diagonal, aside], { ...across, bounds: rect(60, 1, 80, 20) }, "touching")).toEqual([]);
  });

  it("is exact on the sides of a quarter turn", () => {
    // turned by 90°, the view coordinates of (x, y) are (-y, x): the line is 2 units thick around the second axis
    const line = stroke([[0, 0], [50, 0]], 0, 2);
    const turned = (x1: number, y1: number, x2: number, y2: number) => ({ origin: ORIGIN, angle: 90, bounds: rect(x1, y1, x2, y2) });
    expect(itemsInRectangle([line], turned(-1, -1, 1, 51), "inside")).toEqual([0]);
    expect(itemsInRectangle([line], turned(-0.99, -1, 1, 51), "inside")).toEqual([]);
    expect(itemsInRectangle([line], turned(1, 10, 5, 20), "touching")).toEqual([0]);
    expect(itemsInRectangle([line], turned(1.01, 10, 5, 20), "touching")).toEqual([]);
  });

  it("is made from two world corners, in the view's coordinates", () => {
    expect(orientedRectangle(pt(0, 0), pt(-10, 10), ORIGIN, 90).bounds).toEqual(rect(-10, -10, 0, 0));
    expect(orientedRectangle(pt(3, 4), pt(5, 1), pt(1, 1), 0).bounds).toEqual(rect(2, 0, 4, 3));
  });

  it("follows the sides of the screen in a mirrored, turned view", () => {
    const mirrored = createCamera({ angle: 30, mirror: true });
    const world = (x: number, y: number) => screenToWorld(mirrored, viewport, { x, y });
    const lineOnScreen = (y: number): Stroke => {
      const recorder = new StrokeRecorder();
      for (const x of [520, 760]) recorder.addPoint(world(x, y), 0);
      return recorder.stroke;
    };
    // a long, thin rectangle on the screen, from (500, 340) to (780, 380)
    const band = screenRectangle(mirrored, world(500, 340), world(780, 380));
    expect(itemsInRectangle([lineOnScreen(360), lineOnScreen(390)], band, "inside")).toEqual([0]);
    expect(itemsInRectangle([lineOnScreen(360), lineOnScreen(390)], band, "touching")).toEqual([0]);
    expect(screenRectangle(createCamera({ angle: 30 }), pt(0, 0), pt(1, 1)).angle).toBe(30);
  });
});

describe("itemBounds", () => {
  it("is the exact box of the ink, at the level of each section", () => {
    const recorder = new StrokeRecorder();
    recorder.addPoint(pt(1, 2), 3, 2); // 2 units of level 3 thick: 1/4 of a world unit
    recorder.addPoint(pt(3, 2), 3, 2);
    const line = recorder.stroke;
    expect(itemBounds(line)).toEqual(rect(0.875, 1.875, 3.125, 2.125));
    const other = stroke([[-5, 10], [0, 10]], 0, 2);
    expect(itemBounds({ items: [line, other] })).toEqual(rect(-6, 1.875, 3.125, 11));
    expect(boundsOf([line, other])).toEqual(itemBounds({ items: [line, other] }));
    expect(boundsOf([])).toBeNull();
    expect(itemBounds({ sections: [] })).toBeNull();
  });

  it("appears on the screen with its center, its size and the angle of its sides", () => {
    expect(rectangleOnScreen(camera, viewport, area(0, 0, 10, 20))).toEqual({ center: { x: 645, y: 370 }, width: 10, height: 20, angle: 0 });
    const zoomed = createCamera({ center: pt(5, 10), zLevel: 1, angle: 90 });
    expect(rectangleOnScreen(zoomed, viewport, area(0, 0, 10, 20))).toEqual({ center: { x: 640, y: 360 }, width: 20, height: 40, angle: 90 });
    // the sides of a rectangle turned by -30° in the world, in a view turned by 90° and mirrored: R(90) · M · R(-30) = R(120) · M
    const mirrored = createCamera({ angle: 90, mirror: true });
    const frame = { origin: ORIGIN, angle: 30, bounds: rect(0, 0, 10, 20) };
    expect(rectangleOnScreen(mirrored, viewport, frame)).toMatchObject({ width: 10, height: 20, angle: 120 });
  });
});

describe("backgrounds", () => {
  // 2 units thick. On a screen 720 pixels high, a scale of 256 shows it 512 pixels thick; 512 shows it 1024 pixels thick.
  const line = stroke([[-100, 0], [100, 0]], 0, 2);
  const at = (level: number, x = 0, factor = 1) => createCamera({ center: pt(x, 0), zLevel: level, factor });
  const middle = { x: 640, y: 360 };

  /** Thin from -100 to 0, then getting much thicker up to 100. */
  const recorder = new StrokeRecorder();
  for (const [x, width] of [[-100, 2], [0, 2], [100, 2000]] as const) recorder.addPoint(pt(x, 0), 0, width);
  const mixed = recorder.stroke;

  it("are not found under a point, from the thickness of the shorter side of the screen on", () => {
    expect(itemsAt([line], at(8), viewport, middle)).toEqual([0]);
    expect(itemsAt([line], at(9), viewport, middle)).toEqual([]);
    expect(itemsAt([line], at(8, 0, 1.4), viewport, middle)).toEqual([0]); // 716.8 pixels
    expect(itemsAt([line], at(8, 0, 1.40625), viewport, middle)).toEqual([]); // 720 pixels
    const narrow: Viewport = { width: 500, height: 2000 };
    expect(itemsAt([line], at(8), narrow, { x: 250, y: 1000 })).toEqual([]); // 512 is more than its width
    const dot = stroke([[0, 0]], 0, 2);
    expect(itemsAt([dot], at(8), viewport, middle)).toEqual([0]);
    expect(itemsAt([dot], at(9), viewport, middle)).toEqual([]);
  });

  it("are judged where the pointer is: the thin part of a stroke is an object, its huge part is a background", () => {
    expect(itemsAt([mixed], at(8, -50), viewport, middle)).toEqual([0]);
    expect(itemsAt([mixed], at(8, 90), viewport, middle)).toEqual([]);
  });

  it("are not taken by a rectangle given the view", () => {
    const area10 = area(-10, -10, 10, 10);
    const view = { camera: at(9), viewport };
    expect(itemsInRectangle([line], area10, "touching")).toEqual([0]);
    expect(itemsInRectangle([line], area10, "touching", view)).toEqual([]);
    expect(itemsInRectangle([line], area(-200, -200, 200, 200), "inside", view)).toEqual([]);
    expect(itemsInRectangle([line], area(-200, -200, 200, 200), "touching", view)).toEqual([]);
    expect(itemsInRectangle([line], area10, "touching", { camera: at(8), viewport })).toEqual([0]);
  });

  it("do not count in a rectangle, but the thin part of the same stroke does", () => {
    const view = { camera: at(8), viewport };
    expect(itemsInRectangle([mixed], area(-60, -10, -40, 10), "touching", view)).toEqual([0]);
    expect(itemsInRectangle([mixed], area(80, -10, 95, 10), "touching", view)).toEqual([]);
    expect(itemsInRectangle([mixed], area(-105, -5, 5, 5), "inside", view)).toEqual([0]); // the fat end does not count
    expect(itemsInRectangle([mixed], area(-500, -3000, 500, 3000), "touching", view)).toEqual([0]); // whole, by its thin part
    expect(itemsInRectangle([mixed], area(-105, -5, -90, 5), "inside", view)).toEqual([]); // its thin part is not all inside
  });

  it("count the scale of the object", () => {
    const larger = withTransform(line, createTransform({ origin: pt(0, 0), factor: 1.5 }));
    expect(itemsAt([larger], at(7), viewport, middle)).toEqual([0]); // 384 pixels
    expect(itemsAt([larger], at(8), viewport, middle)).toEqual([]); // 768 pixels, and 512 without its scale
    expect(isBackground(larger, { camera: at(8), viewport })).toBe(true);
  });

  it("tell whether all the ink of an object is one", () => {
    const view = (level: number) => ({ camera: at(level), viewport });
    expect(isBackground(line, view(8))).toBe(false);
    expect(isBackground(line, view(9))).toBe(true);
    expect(isBackground(mixed, view(8))).toBe(false);
    expect(isBackground({ sections: [] }, view(9))).toBe(false);
    expect(isBackground({ items: [line, stroke([[0, 0], [1, 0]], 0, 0.01)] }, view(9))).toBe(false); // the thin stroke is an object
    expect(isBackground({ items: [line, line] }, view(9))).toBe(true);
  });
});

describe("inkAt", () => {
  const red = { color: "#ff0000", opacity: 1 };
  const blue = { color: "#0000ff", opacity: 0.5 };

  it("gives the ink of the topmost stroke under the point, inside groups too", () => {
    const below = withInk(stroke([[0, 0], [100, 0]], 0, 10), red); // 5 pixels on each side of y = 0
    const above = withInk(stroke([[50, -50], [50, 50]], 0, 10), blue);
    expect(inkAt([below, above], camera, viewport, { x: 690, y: 360 })).toEqual(blue);
    expect(inkAt([below, above], camera, viewport, { x: 660, y: 360 })).toEqual(red);
    expect(inkAt([{ items: [above, below] }], camera, viewport, { x: 690, y: 360 })).toEqual(red); // the last of a group is on top
    expect(inkAt([below], camera, viewport, { x: 660, y: 365 })).toEqual(red);
    expect(inkAt([below], camera, viewport, { x: 660, y: 366 })).toBeNull();
    expect(inkAt([stroke([[0, 0], [100, 0]], 0, 10)], camera, viewport, { x: 660, y: 360 })).toEqual(DEFAULT_INK);
    expect(inkAt([], camera, viewport, { x: 660, y: 360 })).toBeNull();
  });

  it("finds a stroke where its object places it", () => {
    // turned by 90°: (x, y) is at (-y, x), so the line goes down from the origin
    const turned = withTransform(withInk(stroke([[0, 0], [100, 0]], 0, 10), red), createTransform({ origin: pt(0, 0), angle: 90 }));
    expect(inkAt([turned], camera, viewport, { x: 640, y: 410 })).toEqual(red);
    expect(inkAt([turned], camera, viewport, { x: 690, y: 360 })).toBeNull();
    const mirrored = withTransform(withInk(stroke([[0, 20], [100, 20]], 0, 10), red), createTransform({ origin: pt(0, 0), mirror: true, factor: 1.5 }));
    expect(inkAt([mirrored], camera, viewport, { x: 690, y: 330 })).toEqual(red); // y = -30
    expect(inkAt([mirrored], camera, viewport, { x: 690, y: 390 })).toBeNull();
  });

  it("takes a background too, its edge exactly where it is at any depth", () => {
    const line = withInk(stroke([[-100, 0], [100, 0]], 0, 2), red); // its edge is at y = 1
    for (const zLevel of [20, 300, 1000]) {
      const deep = createCamera({ center: pt(0, 1), zLevel });
      expect(itemsAt([line], deep, viewport, { x: 640, y: 350 })).toEqual([]);
      expect(inkAt([line], deep, viewport, { x: 640, y: 350 })).toEqual(red);
      expect(inkAt([line], deep, viewport, { x: 640, y: 359 })).toEqual(red);
      expect(inkAt([line], deep, viewport, { x: 640, y: 361 })).toBeNull();
      expect(inkAt([line], deep, viewport, { x: 640, y: 360 })).toEqual(red); // on the edge itself
    }
    // a background close enough to be drawn as it is: 1024 pixels thick
    const near = createCamera({ zLevel: 9 });
    expect(itemsAt([line], near, viewport, { x: 640, y: 360 })).toEqual([]);
    expect(inkAt([line], near, viewport, { x: 640, y: 360 })).toEqual(red);
    expect(inkAt([line], near, viewport, { x: 640, y: 359 + 512 })).toEqual(red);
  });
});

describe("inkAt on a stroke whose ink changes along it", () => {
  it("mixes the inks of the capsule hit, where the point is along it, near and far", () => {
    const [black, white] = [{ color: "#000000", opacity: 1 }, { color: "#ffffff", opacity: 0.5 }];
    const line = stroke([[0, 0], [100, 0], [200, 0]], 0, 10);
    const graded = withPointInks(line, [[black, white, white]]);
    expect(inkAt([graded], camera, viewport, { x: 640, y: 360 })).toEqual(black);
    expect(inkAt([graded], camera, viewport, { x: 690, y: 362 })).toEqual({ color: "#808080", opacity: 0.75 });
    expect(inkAt([graded], camera, viewport, { x: 790, y: 360 })).toEqual(white);
    // seen from very deep, at x = 25: a quarter of the way
    const deep = createCamera({ center: pt(25, 0), zLevel: 300 });
    expect(inkAt([graded], deep, viewport, { x: 640, y: 360 })).toEqual({ color: "#404040", opacity: 0.875 });
  });
});

describe("inkAt between a thick capsule and a thin one", () => {
  it("takes the capsule whose ink covers the point the most, not the one whose axis is the closest", () => {
    const recorder = new StrokeRecorder();
    for (const [x, y, width] of [[0, 0, 200], [100, 0, 200], [102, 0, 2], [102, 100, 2]] as const) recorder.addPoint(pt(x, y), 0, width);
    const [black, red] = [{ color: "#000000", opacity: 1 }, { color: "#ff0000", opacity: 1 }];
    const graded = withPointInks(recorder.stroke, [[black, black, black, red]]);
    // (90, 80): inside the thick capsule, 12 units from the axis of the thin one, which does not reach it
    expect(inkAt([graded], camera, viewport, { x: 730, y: 440 })).toEqual(black);
  });
});
