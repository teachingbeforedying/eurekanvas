import { describe, expect, it } from "vitest";
import { type Camera, type Point, type Viewport, createCamera } from "./camera";
import { type PlacedStroke, drawingFromJSON, drawingToJSON, withFill, withTransform } from "./drawing";
import { createTransform } from "./transform";
import { add, fromNumber, shift } from "./dyadic";
import { coversScreen, endGap, fillOutline, insideFill, selectDrawableFills } from "./fill";
import { placedSections } from "./placement";
import { StrokeRecorder } from "./stroke";

// The middle of the screen is at (640, 360); with the starting view, world point (x, y) is at (640 + x, 360 + y).
const viewport: Viewport = { width: 1280, height: 720 };
const yellow = { color: "#ffff00", opacity: 0.5 };
const DEPTHS = [20, 60, 300, 1000];

function pt(x: number, y: number): Point {
  return { x: fromNumber(x), y: fromNumber(y) };
}

/** A stroke through these points `[x, y, zLevel?]`, `width` thick (in the units of its level). */
function stroke(points: readonly (readonly number[])[], width = 2): PlacedStroke {
  const recorder = new StrokeRecorder();
  for (const [x, y, zLevel] of points) recorder.addPoint(pt(x as number, y as number), zLevel ?? 0, width);
  return recorder.stroke;
}

/** A square from (0, 0) to (100, 100), closed: it ends where it starts. */
const square = (): PlacedStroke => stroke([[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]]);

/** A camera `zLevel` levels deep, its middle at `center` moved by (`dx`, `dy`) pixels of that depth. */
function deep(center: Point, zLevel: number, dx = 0, dy = 0): Camera {
  return createCamera({ center: { x: add(center.x, shift(fromNumber(dx), -zLevel)), y: add(center.y, shift(fromNumber(dy), -zLevel)) }, zLevel });
}

const fillOf = (item: PlacedStroke, camera: Camera) => fillOutline(placedSections(item), camera, viewport);

describe("a filled stroke", () => {
  it("keeps its fill in the file, and only when it has one", () => {
    const filled = withFill(square(), yellow);
    const json = drawingToJSON({ items: [filled, square()], view: createCamera() });
    expect(json.items[0]).toMatchObject({ fill: { color: "#ffff00", opacity: 0.5 } });
    expect("fill" in (json.items[1] as object)).toBe(false);
    const back = drawingFromJSON(JSON.parse(JSON.stringify(json)));
    expect((back.items[0] as PlacedStroke).fill).toEqual(yellow);
    expect((back.items[1] as PlacedStroke).fill).toBeUndefined();
    expect(withFill(filled, undefined).fill).toBeUndefined();
    expect("fill" in withFill(filled, undefined)).toBe(false);
  });

  it("is read strictly", () => {
    const json = JSON.parse(JSON.stringify(drawingToJSON({ items: [withFill(square(), yellow)], view: createCamera() })));
    const read = (fill: unknown) => drawingFromJSON({ ...json, items: [{ ...json.items[0], fill }] });
    expect((read({ color: "#FF0000", opacity: 1 }).items[0] as PlacedStroke).fill).toEqual({ color: "#ff0000", opacity: 1 });
    expect((read({ color: "transparent", opacity: 0 }).items[0] as PlacedStroke).fill).toEqual({ color: "transparent", opacity: 0 });
    for (const bad of [null, "#ff0000", [1], { color: "red", opacity: 1 }, { color: "#ff0000", opacity: 2 }, { color: "#ff0000" }, { opacity: 1 }]) {
      expect(() => read(bad)).toThrow(/fill/);
    }
  });

  it("gives its fill to its placed sections", () => {
    const sections = placedSections(withFill(stroke([[0, 0], [10, 0], [20, 0, 1], [30, 10, 1]]), yellow));
    expect(sections.length).toBe(2);
    for (const section of sections) expect(section.fill).toEqual(yellow);
    expect(placedSections(square()).every((section) => section.fill === undefined)).toBe(true);
    // placed by a transform, inside a group
    const moved = withTransform(withFill(square(), yellow), createTransform({ origin: pt(0, 0), position: pt(10, 10) }));
    expect(placedSections({ items: [moved] }).map((section) => section.fill)).toEqual([yellow]);
  });
});

describe("the inside of a stroke on the screen", () => {
  it("is its line closed from its last point to its first, inside by the even-odd rule", () => {
    const commands = fillOf(square(), createCamera());
    expect(commands.filter((c) => c.type === "M")).toEqual([{ type: "M", x: 640, y: 360 }]);
    expect(commands[commands.length - 1]).toEqual({ type: "Z" });
    expect(insideFill(commands, { x: 690, y: 410 })).toBe(true);
    expect(insideFill(commands, { x: 750, y: 410 })).toBe(false);
    // an open stroke: closed by the segment from its last point to its first
    const arc = fillOf(stroke([[0, 0], [100, 0], [100, 100]]), createCamera());
    expect(insideFill(arc, { x: 730, y: 380 })).toBe(true);
    expect(insideFill(arc, { x: 660, y: 440 })).toBe(false);
    // a figure 8 crossing itself, and a ring of two loops: the even-odd rule
    const ring = fillOf(stroke([[0, 0], [100, 0], [100, 100], [0, 100], [0, 0], [25, 25], [75, 25], [75, 75], [25, 75], [25, 25]]), createCamera());
    expect(insideFill(ring, { x: 650, y: 370 })).toBe(true);
    expect(insideFill(ring, { x: 690, y: 410 })).toBe(false); // in the inner loop: twice around
  });

  it("keeps a section so deep that its scale is 0 as a float, and a stroke placed astronomically far", () => {
    // a closed square whose end dives 1 100 levels down at its last point: 2^-1100 is 0 as a float (a line that thin,
    // so that a level that deep can say its thickness)
    const recorder = new StrokeRecorder();
    for (const [x, y] of [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]] as const) recorder.addPoint(pt(x, y), 0, 1e-24);
    recorder.addPoint({ x: fromNumber(0), y: shift(fromNumber(5), -1100) }, 1100, 1e-24);
    const withDot: PlacedStroke = recorder.stroke;
    expect(placedSections(withDot).length).toBe(2);
    const commands = fillOf(withDot, createCamera());
    expect(insideFill(commands, { x: 690, y: 410 })).toBe(true);
    expect(insideFill(commands, { x: 790, y: 410 })).toBe(false);
    const far = withTransform(square(), createTransform({ origin: pt(0, 0), position: { x: shift(fromNumber(1), 1100), y: fromNumber(0) } }));
    expect(fillOutline(placedSections({ items: [far] }), createCamera(), viewport)).toEqual([]);
  });

  it("goes through all the levels of a stroke drawn while zooming", () => {
    // from (0, 0) to (100, 0) at level 0, then down to (100, 100) and back to (0, 100) at level 3
    const across = stroke([[0, 0], [100, 0], [100, 100, 3], [0, 100, 3], [0, 0, 3]]);
    expect(placedSections(across).length).toBe(2);
    const commands = fillOf(across, createCamera());
    expect(insideFill(commands, { x: 690, y: 410 })).toBe(true);
    expect(insideFill(commands, { x: 600, y: 410 })).toBe(false);
  });

  it("is empty when it is off the screen, or has fewer than three points, and follows a turned or mirrored view", () => {
    expect(fillOf(square(), deep(pt(5000, 0), 0))).toEqual([]);
    expect(fillOf(square(), deep(pt(0, 5000), 0))).toEqual([]);
    expect(fillOf(square(), deep(pt(0, -5000), 0))).toEqual([]);
    expect(fillOf(stroke([[0, 0], [100, 0]]), createCamera())).toEqual([]);
    const turned = fillOf(square(), createCamera({ angle: 90 }));
    expect(insideFill(turned, { x: 590, y: 410 })).toBe(true); // a quarter turn clockwise: x goes down, y goes left
    expect(insideFill(turned, { x: 690, y: 410 })).toBe(false);
    const mirrored = fillOf(square(), createCamera({ mirror: true }));
    expect(insideFill(mirrored, { x: 690, y: 310 })).toBe(true);
    expect(insideFill(mirrored, { x: 690, y: 410 })).toBe(false);
  });

  it("has its edge exactly where it is, seen from very deep, and covers the screen from inside", () => {
    for (const level of DEPTHS) {
      // the middle of the screen on the right side of the square, 50 units down
      const onEdge = fillOf(square(), deep(pt(100, 50), level));
      expect(onEdge.length).toBeGreaterThan(0);
      expect(insideFill(onEdge, { x: 630, y: 360 })).toBe(true);
      expect(insideFill(onEdge, { x: 650, y: 360 })).toBe(false);
      expect(coversScreen(onEdge, viewport)).toBe(false);
      // 300 pixels of that depth inside the edge: it is on the left of the screen's middle, cut where it must be
      const near = fillOf(square(), deep(pt(100, 50), level, 300, 0));
      expect(insideFill(near, { x: 335, y: 360 })).toBe(true);
      expect(insideFill(near, { x: 345, y: 360 })).toBe(false);
      // from inside, far from any edge: the whole screen, a background
      const inside = fillOf(square(), deep(pt(50, 50), level));
      expect(coversScreen(inside, viewport)).toBe(true);
      // the screen in a ring whose hole is on it: not covered
      const ring = stroke([[0, 0], [100, 0], [100, 100], [0, 100], [0, 0], [50, 50], [50, 50.000001], [50.000001, 50.000001], [50, 50]]);
      expect(coversScreen(fillOf(ring, deep(pt(50, 50), 21, -100, -100)), viewport)).toBe(false);
      expect(fillOf(square(), deep(pt(150, 50), level))).toEqual([]);
    }
    // the screen in the hole of a ring, its edges all off the screen: not covered either
    const hole = stroke([[-2000, -2000], [2000, -2000], [2000, 2000], [-2000, 2000], [-2000, -2000], [-700, -700], [700, -700], [700, 700], [-700, 700], [-700, -700]]);
    const commands = fillOf(hole, createCamera());
    expect(commands.length).toBeGreaterThan(0);
    expect(coversScreen(commands, viewport)).toBe(false);
  });

  it("is chosen to draw for the filled strokes only, with where each one starts", () => {
    const filled = withFill(square(), yellow);
    const sections = [...placedSections(square()), ...placedSections(filled)];
    const fills = selectDrawableFills(sections, createCamera(), viewport);
    expect(fills).toHaveLength(1);
    expect(fills[0]).toMatchObject({ owner: filled, ink: yellow, first: 1, background: false });
    // all the sections of a stroke make one inside
    const across = withFill(stroke([[0, 0], [100, 0], [100, 100, 3], [0, 100, 3], [10, 10, 3]]), yellow);
    const both = selectDrawableFills(placedSections(across), createCamera(), viewport);
    expect(both).toHaveLength(1);
    expect(both[0]?.first).toBe(0);
    expect(insideFill(both[0]?.commands ?? [], { x: 690, y: 362 })).toBe(true);
    expect(selectDrawableFills(placedSections(filled), deep(pt(50, 50), 30), viewport)[0]?.background).toBe(true);
    expect(selectDrawableFills(placedSections(filled), deep(pt(5000, 50), 0), viewport)).toEqual([]);
  });
});

describe("how far apart the ends of a stroke are on the screen", () => {
  it("is 0 when their ink touches, the distance between the edges of their ink otherwise", () => {
    expect(endGap(placedSections(square()), createCamera())).toBe(0);
    // 2 thick: its ends, 10 apart, are 8 apart from edge to edge
    expect(endGap(placedSections(stroke([[0, 0], [100, 0], [100, 100], [10, 0]])), createCamera())).toBeCloseTo(8, 9);
    expect(endGap(placedSections(stroke([[0, 0], [100, 0], [100, 100], [10, 0]])), createCamera({ zLevel: 1 }))).toBeCloseTo(16, 9);
    expect(endGap(placedSections(stroke([[0, 0], [100, 0]])), createCamera())).toBe(Infinity);
    // ends of different thickness: 10 apart, 2 and 6 thick
    const recorder = new StrokeRecorder();
    for (const [x, y, width] of [[0, 0, 2], [100, 0, 2], [100, 100, 2], [10, 0, 6]] as const) recorder.addPoint(pt(x, y), 0, width);
    expect(endGap(placedSections(recorder.stroke), createCamera())).toBeCloseTo(6, 9);
  });

  it("is exact at any depth, across levels", () => {
    const across = stroke([[0, 0], [100, 0], [100, 100, 3], [0, 100, 3], [0, 0, 3]]);
    for (const level of DEPTHS) expect(endGap(placedSections(across), deep(pt(0, 0), level))).toBe(0);
    const apart = stroke([[0, 0], [100, 0], [100, 100], [0, 100], [0, 3]]);
    expect(endGap(placedSections(apart), deep(pt(0, 0), 20))).toBeCloseTo((3 - 2) * 2 ** 20, 0);
  });
});
