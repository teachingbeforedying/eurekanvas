import {
  type Ink,
  type PathCommand,
  type Scene,
  type Viewport,
  StrokeRecorder,
  createCamera,
  fromNumber,
  placedSections,
  withInk,
} from "@eurekanvas/engine";
import { afterEach, describe, expect, it } from "vitest";
import { WebGL2Unavailable } from "./gl";
import { boxLine, frameLine, handleMarks, lineWidth } from "./marks";
import { WebGLRenderer } from "./webgl-renderer";

// With the default camera, world point (x, y) is at screen (100 + x, 60 + y).
const viewport: Viewport = { width: 200, height: 120 };
const BLUE = [0x1a, 0x66, 0xff];
const WHITE = [255, 255, 255];

const pt = (x: number, y: number) => ({ x: fromNumber(x), y: fromNumber(y) });

function sceneOf(extra: Partial<Scene> = {}, items: readonly ReturnType<typeof withInk>[] = []): Scene {
  return { camera: createCamera(), viewport, sections: items.flatMap((item) => [...placedSections(item)]), strokes: [], ...extra };
}

function stroke(points: readonly (readonly [number, number])[], width: number, ink: Ink): ReturnType<typeof withInk> {
  const recorder = new StrokeRecorder();
  for (const [x, y] of points) recorder.addPoint(pt(x, y), 0, width);
  return withInk(recorder.stroke, ink);
}

const made: WebGLRenderer[] = [];
afterEach(() => {
  for (const renderer of made.splice(0)) renderer.dispose();
});

function rendererOf(ratio = 1, onRestored?: () => void): { renderer: WebGLRenderer; canvas: HTMLCanvasElement } {
  const canvas = document.createElement("canvas");
  document.body.append(canvas);
  const renderer = new WebGLRenderer(canvas, viewport, { devicePixelRatio: ratio, ...(onRestored ? { onRestored } : {}) });
  made.push(renderer);
  return { renderer, canvas };
}

/** What the screen shows after `render`, and its colour at a pixel of the screen (not a CSS pixel). */
function screenOf(scene: Scene, ratio = 1) {
  const { renderer, canvas } = rendererOf(ratio);
  renderer.render(scene);
  return { renderer, at: copy(canvas) };
}

function copy(canvas: HTMLCanvasElement): (x: number, y: number) => number[] {
  const out = document.createElement("canvas");
  [out.width, out.height] = [canvas.width, canvas.height];
  const context = out.getContext("2d") as CanvasRenderingContext2D;
  context.drawImage(canvas, 0, 0);
  return (x, y) => Array.from(context.getImageData(x, y, 1, 1).data.slice(0, 3));
}

function expectColour(actual: readonly number[], expected: readonly number[], tolerance = 2): void {
  for (let k = 0; k < 3; k++) expect(Math.abs((actual[k] as number) - (expected[k] as number)), `${actual} against ${expected}`).toBeLessThanOrEqual(tolerance);
}

const corners = (polygons: readonly (readonly { x: number; y: number }[])[]) => polygons.flat();

/** A frame around the world box from (-40, -20) to (40, 20), drawn 4 pixels away: from (56, 36) to (144, 84) on the screen. */
const FRAME = { origin: pt(0, 0), angle: 0, bounds: { minX: fromNumber(-40), minY: fromNumber(-20), maxX: fromNumber(40), maxY: fromNumber(20) } };

describe("the marks, as shapes", () => {
  it("makes the lines of a straight frame whole pixels thick, on whole pixels", () => {
    for (const ratio of [1, 1.25, 1.5, 2, 3]) {
      const line = frameLine({ center: { x: 100.3, y: 60.7 }, width: 80.4, height: 40.2, angle: 0 }, viewport, ratio);
      expect(line.length).toBeGreaterThan(4);
      for (const p of corners(line)) expect(Number.isInteger(p.x) && Number.isInteger(p.y), `${p.x}, ${p.y} at ${ratio}`).toBe(true);
      const top = Math.min(...corners(line).map((p) => p.y));
      const first = line.find((polygon) => polygon.every((p) => p.y <= top + lineWidth(ratio))) as { x: number; y: number }[];
      expect(Math.max(...first.map((p) => p.y)) - top).toBe(lineWidth(ratio));
    }
  });

  it("keeps a frame at a quarter turn on whole pixels", () => {
    const line = frameLine({ center: { x: 100.3, y: 60.7 }, width: 80.4, height: 40.2, angle: 90 }, viewport, 1.5);
    for (const p of corners(line)) expect(Number.isInteger(p.x) && Number.isInteger(p.y)).toBe(true);
    // its sides swapped: taller than wide
    const xs = corners(line).map((p) => p.x);
    const ys = corners(line).map((p) => p.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(Math.max(...xs) - Math.min(...xs));
  });

  it("dashes a line by 6 and 4 lines' widths, on from one side to the next", () => {
    const dashes = boxLine(0, 0, 100, 50, 2, true);
    const top = dashes.filter((polygon) => polygon.every((p) => p.y <= 2));
    const xs = top.map((polygon) => [Math.min(...polygon.map((p) => p.x)), Math.max(...polygon.map((p) => p.x))]);
    expect(xs.slice(0, 3)).toEqual([[0, 12], [20, 32], [40, 52]]);
    expect(xs.at(-1)).toEqual([80, 92]);
    // 100 = 5 × 20: the right side starts with a dash
    const right = dashes.filter((polygon) => polygon.every((p) => p.x >= 98));
    expect(Math.min(...right[0]!.map((p) => p.y))).toBe(0);
    expect(boxLine(0, 0, 100, 50, 2, false)).toHaveLength(4);
  });

  it("draws a side far beyond the screen just outside it", () => {
    const line = frameLine({ center: { x: 100, y: 60 }, width: 1e9, height: 40, angle: 0 }, viewport, 2);
    for (const p of corners(line)) expect(Math.abs(p.x)).toBeLessThan(2 * (200 + 2 * 130));
    const turned = frameLine({ center: { x: 100, y: 60 }, width: 1e9, height: 1e9, angle: 30 }, viewport, 1);
    for (const p of corners(turned)) expect(Math.hypot(p.x - 100, p.y - 60)).toBeLessThan(400);
  });

  it("goes round a turned frame with quadrilaterals", () => {
    const line = frameLine({ center: { x: 100, y: 60 }, width: 80, height: 40, angle: 30 }, viewport, 1);
    expect(line.length).toBeGreaterThan(8);
    for (const polygon of line) expect(polygon).toHaveLength(4);
  });

  it("makes the marks of each held key", () => {
    const at = [{ x: 150, y: 20 }, { x: 150, y: 100 }, { x: 50, y: 100 }, { x: 50, y: 20 }];
    const turn = handleMarks({ kind: "turn", center: { x: 100, y: 60 }, angle: 0, at });
    expect([turn.lines.length, turn.squares.length]).toEqual([2 + 4 * 5, 0]);
    const scale = handleMarks({ kind: "scale", center: { x: 100, y: 60 }, angle: 0, at });
    expect([scale.lines.length, scale.squares.length]).toEqual([2, 4]);
    const mirror = handleMarks({ kind: "mirror", center: { x: 100, y: 60 }, angle: 0, at });
    expect([mirror.lines.length, mirror.squares.length]).toEqual([4 * 5, 0]);
  });
});

describe("the marks, on the screen", () => {
  it("draws the frame of the selection sharp, at 100 % and at 150 %", () => {
    for (const [ratio, left, top, width] of [[1, 56, 36, 1], [1.5, 84, 54, 2]] as const) {
      const { at } = screenOf(sceneOf({ selectionFrame: FRAME }), ratio);
      for (let k = 0; k < width; k++) expectColour(at(left + 2, top + k), BLUE, 0);
      expectColour(at(left + 2, top - 1), WHITE, 0);
      expectColour(at(left + 2, top + width), WHITE, 0);
      // the left side, dashed: blue or white, nothing between
      const column = Array.from({ length: 40 * ratio }, (_, y) => at(left, top + y).join(","));
      expect(new Set(column)).toEqual(new Set([BLUE.join(","), WHITE.join(",")]));
      expect(new Set(Array.from({ length: 40 * ratio }, (_, y) => at(left - 1, top + y).join(",")))).toEqual(new Set([WHITE.join(",")]));
    }
  });

  it("draws the rectangle being dragged: a light inside, a sharp line, solid or dashed", () => {
    const band = { from: { x: 20.3, y: 30.6 }, to: { x: 150.2, y: 100.4 }, mode: "inside" as const };
    for (const ratio of [1, 1.5]) {
      const { at } = screenOf(sceneOf({ band }), ratio);
      const [l, t] = [Math.round(20.3 * ratio), Math.round(30.6 * ratio)];
      const k = lineWidth(ratio);
      expectColour(at(l + 30, t), BLUE, 0);
      expectColour(at(l + 30, t + k - 1), BLUE, 0);
      expectColour(at(l + 30, t - 1), WHITE, 0);
      const inside = at(l + 30, t + k);
      const light = [0x1a, 0x66, 0xff].map((c) => Math.round(255 * 0.88 + c * 0.12));
      expectColour(inside, light);
      expectColour(at(l + 60, t + 40), inside, 0);
    }
    const { at } = screenOf(sceneOf({ band: { ...band, mode: "touching" } }));
    const row = Array.from({ length: 40 }, (_, x) => at(21 + x, 31)[1]);
    expect(row.filter((g) => g === 0x9d).length).toBeGreaterThan(10); // the green line
    expect(row.filter((g) => g !== 0x9d).length).toBeGreaterThan(10); // its gaps
  });

  it("puts the marks of a held key on a white line", () => {
    const black = stroke([[-100, 0], [100, 0]], 120, { color: "#000000", opacity: 1 });
    const handles = { kind: "mirror" as const, center: { x: 100, y: 60 }, angle: 0, at: [{ x: 160, y: 60 }] };
    const { at } = screenOf(sceneOf({ handles }, [black]));
    expectColour(at(160, 59), BLUE, 70); // on the arrow, 1.5 pixels wide around y = 60: three quarters of the pixel
    expectColour(at(160, 61), WHITE, 0); // the white line under it, 4 pixels wide
    expectColour(at(160, 64), [0, 0, 0], 0);
  });

  it("draws the brush and the swatch: a disc of their ink, edged in grey", () => {
    const red = { color: "#ff0000", opacity: 1 };
    // the edges, one pixel wide around the circles, on the pixels 40 and 52
    const { at } = screenOf(sceneOf({ brush: { center: { x: 60.5, y: 60.5 }, radius: 20, ink: red }, swatch: { center: { x: 150.5, y: 60.5 }, ink: { color: "transparent", opacity: 1 } } }));
    expectColour(at(60, 60), [255, 0, 0], 0);
    expectColour(at(60, 40), [0x88, 0x88, 0x88], 10);
    expectColour(at(60, 38), WHITE, 0);
    expectColour(at(150, 60), WHITE, 0); // a transparent ink: its edge only
    expectColour(at(150, 52), [0x88, 0x88, 0x88], 10);
  });

  it("shows what a fill would fill, by the even-odd rule", () => {
    const square = (l: number, t: number, r: number, b: number): PathCommand[] => [
      { type: "M", x: l, y: t },
      { type: "L", x: r, y: t },
      { type: "L", x: r, y: b },
      { type: "L", x: l, y: b },
      { type: "Z" },
    ];
    const { at } = screenOf(sceneOf({ fillPreview: { commands: [...square(20, 20, 180, 100), ...square(80, 40, 120, 80)], ink: { color: "#00ff00", opacity: 0.5 } } }));
    expectColour(at(40, 60), [128, 255, 128], 2);
    expectColour(at(100, 60), WHITE, 0);
  });

  it("marks a background along the edges of the screen, but not in the pixels of the drawing", () => {
    const wide = stroke([[-150, 0], [150, 0]], 400, { color: "#000000", opacity: 1 });
    const scene = sceneOf({}, [wide]);
    const { renderer, at } = screenOf(scene);
    expectColour(at(2, 1), [0x88, 0x88, 0x88], 0);
    expectColour(at(100, 60), [0, 0, 0], 0);
    const pixels = renderer.pixels(scene);
    expect(pixels?.data.slice(4 * (1 * 200 + 2), 4 * (1 * 200 + 2) + 3)).toEqual(new Uint8ClampedArray([0, 0, 0]));
  });

  it("leaves the marks out of the pixels of the drawing", () => {
    const scene = sceneOf({ band: { from: { x: 20, y: 30 }, to: { x: 150, y: 100 }, mode: "inside" }, selectionFrame: FRAME });
    const { renderer } = screenOf(scene);
    const pixels = renderer.pixels(scene);
    expect(pixels?.data.every((value) => value === 255)).toBe(true);
  });

  it("shows the page frame after frame when there is nothing on it", async () => {
    const { renderer, canvas } = rendererOf();
    for (let k = 0; k < 3; k++) {
      await new Promise((done) => requestAnimationFrame(() => done(null)));
      renderer.render(sceneOf({ background: "#ff8000" }));
      expectColour(copy(canvas)(100, 60), [255, 128, 0], 1);
    }
  });
});

describe("the graphics card", () => {
  it("draws again when it comes back", async () => {
    let restored = 0;
    const { renderer, canvas } = rendererOf(1, () => restored++);
    const scene = sceneOf({ selectionFrame: FRAME }, [stroke([[-50, 0], [50, 0]], 10, { color: "#ff0000", opacity: 0.5 })]);
    renderer.render(scene);
    const before = renderer.pixels(scene)?.data;
    const lose = (canvas.getContext("webgl2") as WebGL2RenderingContext).getExtension("WEBGL_lose_context") as WEBGL_lose_context;
    const event = (name: string) => new Promise((done) => canvas.addEventListener(name, done, { once: true }));
    const lost = event("webglcontextlost");
    lose.loseContext();
    await lost;
    await new Promise((done) => setTimeout(done, 0)); // the browser gives the context back only once the event is over
    expect(renderer.pixels(scene)).toBeNull();
    renderer.render(scene); // draws nothing, and does not fail
    const back = event("webglcontextrestored");
    lose.restoreContext();
    await back;
    expect(restored).toBe(1);
    expect(renderer.pixels(scene)?.data).toEqual(before);
    renderer.render(scene);
    expectColour(copy(canvas)(56 + 2, 36), BLUE, 0);
  });

  it("says when the browser cannot draw with WebGL 2", () => {
    const canvas = document.createElement("canvas");
    canvas.getContext = (() => null) as typeof canvas.getContext;
    expect(() => new WebGLRenderer(canvas, viewport)).toThrow(WebGL2Unavailable);
  });
});
