import {
  type Area,
  type Camera,
  type Ink,
  type Item,
  type PlacedStroke,
  type Scene,
  type Viewport,
  StrokeRecorder,
  createCamera,
  createTransform,
  fromNumber,
  mixInks,
  placedSections,
  projectSection,
  localToScreen,
  selectDrawableSections,
  withFill,
  withInk,
  withPointInks,
  withTransform,
} from "@eurekanvas/engine";
import { afterEach, describe, expect, it } from "vitest";
import { WEBGL_MAX_REACH_PIXELS, WebGLRenderer } from "./webgl-renderer";

// With the default camera, world point (x, y) is at screen (100 + x, 60 + y).
const viewport: Viewport = { width: 200, height: 120 };
const RED: Ink = { color: "#ff0000", opacity: 1 };
const BLUE: Ink = { color: "#0000ff", opacity: 1 };
const BLACK: Ink = { color: "#000000", opacity: 1 };

const pt = (x: number, y: number) => ({ x: fromNumber(x), y: fromNumber(y) });

function stroke(points: readonly (readonly [number, number])[], width: number, ink: Ink = BLACK, zLevel = 0): PlacedStroke {
  const recorder = new StrokeRecorder();
  for (const [x, y] of points) recorder.addPoint(pt(x, y), zLevel, width);
  return withInk(recorder.stroke, ink);
}

function area(contours: readonly (readonly (readonly [number, number])[])[], fill: Ink): Area {
  return { anchor: pt(0, 0), zLevel: 0, contours: contours.map((contour) => contour.map(([x, y]) => ({ x, y }))), fill };
}

function sceneOf(items: readonly Item[], extra: Partial<Scene> = {}, camera: Camera = createCamera()): Scene {
  const sections = items.flatMap((item) => [...placedSections(item)]);
  return { camera, viewport, sections, strokes: [], ...extra };
}

const made: WebGLRenderer[] = [];
afterEach(() => {
  for (const renderer of made.splice(0)) renderer.dispose();
});

function renderer(ratio = 1): WebGLRenderer {
  const canvas = document.createElement("canvas");
  document.body.append(canvas);
  const each = new WebGLRenderer(canvas, viewport, { devicePixelRatio: ratio });
  made.push(each);
  return each;
}

/** The pixels of a scene, and the colour at a point of the screen (in CSS pixels, the pixel whose corner it is). */
function pixelsOf(scene: Scene, ratio = 1) {
  const image = renderer(ratio).pixels(scene);
  if (image === null) throw new Error("no pixels");
  const at = (x: number, y: number): [number, number, number] => {
    const i = (Math.floor(y * ratio) * image.width + Math.floor(x * ratio)) * 4;
    return [image.data[i] as number, image.data[i + 1] as number, image.data[i + 2] as number];
  };
  return { image, at };
}

function expectColour(actual: readonly number[], expected: readonly number[], tolerance = 2): void {
  for (let k = 0; k < 3; k++) expect(Math.abs((actual[k] as number) - (expected[k] as number)), `${actual} against ${expected}`).toBeLessThanOrEqual(tolerance);
}

/** An ink over white, as 0–255 channels. */
function overWhite(ink: Ink): [number, number, number] {
  const value = Number.parseInt(ink.color.slice(1), 16);
  const channel = (c: number) => Math.round(255 * (1 - ink.opacity) + c * ink.opacity);
  return [channel((value >> 16) & 255), channel((value >> 8) & 255), channel(value & 255)];
}

describe("WebGLRenderer", () => {
  it("draws the page and an opaque stroke, smoothed at its edge", () => {
    const { at } = pixelsOf(sceneOf([stroke([[-50, 0], [50, 0]], 10)], { background: "#336699" }));
    expectColour(at(5, 5), [0x33, 0x66, 0x99]);
    expectColour(at(100, 60), [0, 0, 0]);
    expectColour(at(100, 64), [0, 0, 0]);
    expectColour(at(100, 66), [0x33, 0x66, 0x99]);
    // the pixel from y = 64.5 to 65.5 straddles the edge at 65: half ink, half page
    const edge = pixelsOf(sceneOf([stroke([[-50, 0], [50, 0.5]], 10)])).at(100, 65);
    expect(edge[0]).toBeGreaterThan(40);
    expect(edge[0]).toBeLessThan(215);
  });

  it("paints a translucent stroke once where it crosses itself", () => {
    const ink: Ink = { color: "#ff0000", opacity: 0.5 };
    const { at } = pixelsOf(sceneOf([stroke([[-40, -40], [40, 40], [40, -40], [-40, 40]], 10, ink)]));
    expectColour(at(100, 60), overWhite(ink));
    expectColour(at(80, 40), overWhite(ink));
    expectColour(at(140, 50), overWhite(ink));
  });

  it("lets nothing of the page through where two areas meet", () => {
    const left = area([[[-40, -30], [40, -30], [-40, 30]]], RED);
    const right = area([[[40, -30], [40, 30], [-40, 30]]], BLUE);
    const { at } = pixelsOf(sceneOf([left, right]));
    // red and blue have no green: any green would be the white page showing through along their diagonal
    let [most, mixed] = [0, 0];
    for (let y = 31; y < 89; y++) {
      for (let x = 61; x < 139; x++) {
        const [r, g, b] = at(x, y);
        most = Math.max(most, g);
        // the diagonal is smoothed: pixels between red and blue
        if (r > 20 && b > 20) mixed += 1;
      }
    }
    expect(most).toBeLessThanOrEqual(1);
    expect(mixed).toBeGreaterThan(50);
  });

  it("fills an area by the even-odd rule, and the inside of a stroke under its line", () => {
    const holed = area([[[-50, -40], [-10, -40], [-10, 40], [-50, 40]], [[-40, -10], [-20, -10], [-20, 10], [-40, 10]]], RED);
    const ring = withFill(stroke([[20, -30], [60, -30], [60, 30], [20, 30], [20, -30]], 4, BLACK), BLUE);
    const { at } = pixelsOf(sceneOf([holed, ring]));
    expectColour(at(70, 60), [255, 255, 255]); // the hole
    expectColour(at(55, 30), [255, 0, 0]);
    expectColour(at(140, 60), [0, 0, 255]); // inside the stroke
    expectColour(at(120, 60), [0, 0, 0]); // its line, over its inside
  });

  it("follows the inks along a stroke, without darkening where its pieces overlap", () => {
    const xs = Array.from({ length: 17 }, (_, k) => -80 + 10 * k);
    const base = stroke(xs.map((x) => [x, 0] as const), 12);
    const sections = base.sections.map((section) => section.points.length);
    expect(sections).toEqual([17]);
    const ramp = (t: number) => mixInks(RED, BLUE, t);
    const colours = withPointInks(base, [xs.map((_, k) => ramp(k / 16))]);
    const { at } = pixelsOf(sceneOf([colours]));
    for (const x of [-75, -42, 0, 33, 70]) {
      const expected = ramp((x + 80) / 160);
      const value = Number.parseInt(expected.color.slice(1), 16);
      expectColour(at(100 + x, 60), [(value >> 16) & 255, (value >> 8) & 255, value & 255], 4);
    }
    // one colour, its opacity changing: each point covers the capsules on either side, nothing adds up
    const fading = withPointInks(base, [xs.map((_, k) => ({ color: "#000000", opacity: 0.2 + (0.6 * k) / 16 }))]);
    const faded = pixelsOf(sceneOf([fading]));
    for (const k of [2, 5, 8, 11, 14]) {
      const expected = overWhite({ color: "#000000", opacity: 0.2 + (0.6 * k) / 16 });
      expectColour(faded.at(100 + xs[k]!, 60), expected, 4);
      expectColour(faded.at(100 + xs[k]!, 64), expected, 4);
    }
  });

  it("draws a ring around the selected ink, under it", () => {
    const line = stroke([[-50, 0], [50, 0]], 10);
    const scene = sceneOf([line]);
    const selected = sceneOf([line], { selectedSections: new Set(scene.sections) });
    const each = renderer();
    each.render(selected);
    const copy = document.createElement("canvas");
    [copy.width, copy.height] = [200, 120];
    const context = copy.getContext("2d") as CanvasRenderingContext2D;
    context.drawImage((each as unknown as { canvas: HTMLCanvasElement }).canvas, 0, 0);
    const at = (x: number, y: number) => Array.from(context.getImageData(x, y, 1, 1).data.slice(0, 3));
    expectColour(at(100, 66), [0x1a, 0x66, 0xff]);
    expectColour(at(100, 60), [0, 0, 0]);
    expectColour(at(100, 70), [255, 255, 255]);
    // the pixels for the bucket are the drawing alone
    expectColour(pixelsOf(selected).at(100, 66), [255, 255, 255]);
  });

  it("places a turned and mirrored object where its projection says", () => {
    const item = withTransform(stroke([[0, 0], [40, 0], [40, 20]], 6), createTransform({ angle: 30, mirror: true, factor: 1.5 }));
    const scene = sceneOf([item]);
    const { at } = pixelsOf(scene);
    const [drawable] = selectDrawableSections(scene.sections, scene.camera, viewport);
    const projection = projectSection(drawable!.placed, scene.camera, viewport)!;
    for (const point of drawable!.placed.section.points) {
      const p = localToScreen(projection, point);
      expectColour(at(p.x, p.y), [0, 0, 0]);
    }
    expectColour(at(100, 40), [255, 255, 255]);
  });

  it("draws at the resolution of the screen", () => {
    const { image, at } = pixelsOf(sceneOf([stroke([[-50, 0], [50, 0]], 1)]), 2);
    expect([image.width, image.height, image.scale]).toEqual([400, 240, 0.5]);
    expectColour(at(100, 60), [0, 0, 0]);
    expectColour(at(100, 59.5), [0, 0, 0]);
    expectColour(at(100, 61), [255, 255, 255]);
  });

  it("cuts to the screen a stroke that reaches too far, and draws it in the same place", () => {
    const far = 4 * WEBGL_MAX_REACH_PIXELS;
    const long = stroke([[-far, 3], [far, -3]], 8);
    const scene = sceneOf([long]);
    expect(selectDrawableSections(scene.sections, scene.camera, viewport, { maxReachPixels: WEBGL_MAX_REACH_PIXELS })[0]!.projection).toBeNull();
    const { at } = pixelsOf(scene);
    for (const x of [0, 50, 100, 150, 199]) {
      expectColour(at(x, 60), [0, 0, 0]);
      expectColour(at(x, 65), [255, 255, 255]);
      expectColour(at(x, 55), [255, 255, 255]);
    }
  });

  it("gives the pixels row after row from the top", () => {
    const { at } = pixelsOf(sceneOf([stroke([[-50, -50], [50, -50]], 6, RED)]));
    expectColour(at(100, 10), [255, 0, 0]);
    expectColour(at(100, 110), [255, 255, 255]);
  });
});
