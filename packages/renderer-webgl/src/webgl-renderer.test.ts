import {
  type Area,
  type Camera,
  type Ink,
  type Item,
  type PlacedStroke,
  type Scene,
  type Section,
  type Viewport,
  StrokeRecorder,
  applyTransform,
  createCamera,
  createTransform,
  fromNumber,
  mixInks,
  placedSections,
  projectSection,
  localToScreen,
  selectDrawableSections,
  toNumber,
  withFill,
  withInk,
  withPointInks,
  withTransform,
  zoomAt,
} from "@eurekanvas/engine";
import { afterEach, describe, expect, it } from "vitest";
import { WEBGL_MAX_REACH_PIXELS, WebGLRenderer, type WebGLRendererOptions } from "./webgl-renderer";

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

function renderer(ratio = 1, options: WebGLRendererOptions = {}): WebGLRenderer {
  const canvas = document.createElement("canvas");
  document.body.append(canvas);
  const each = new WebGLRenderer(canvas, viewport, { devicePixelRatio: ratio, ...options });
  made.push(each);
  return each;
}

/** What the canvas of a renderer shows, as 4 bytes a pixel, row after row from the top (read right after `render`). */
function screen(each: WebGLRenderer): Uint8ClampedArray {
  const canvas = (each as unknown as { canvas: HTMLCanvasElement }).canvas;
  const out = document.createElement("canvas");
  [out.width, out.height] = [canvas.width, canvas.height];
  const context = out.getContext("2d") as CanvasRenderingContext2D;
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, out.width, out.height).data;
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

describe("WebGLRenderer, keeping the ink on the graphics card", () => {
  it("fills the ink without a hole, however it turns, swells or thins", () => {
    // a zigzag, a turn back, and a point much wider than its neighbours
    const points: [number, number, number][] = [[-85, -35, 8], [-60, 30, 14], [-35, -30, 20], [-10, 25, 6], [20, -20, 12], [-5, -15, 12], [40, 0, 5], [45, 2, 40], [55, 4, 5], [85, 30, 10]];
    const recorder = new StrokeRecorder();
    for (const [x, y, width] of points) recorder.addPoint(pt(x, y), 0, width);
    const ink = withInk(recorder.stroke, BLACK);
    expect(ink.sections.map((section) => section.points.length)).toEqual([points.length]);
    const { image } = pixelsOf(sceneOf([ink]));
    // how far a point of the screen is outside the ink, negative inside: the least, over the capsules, of the distance
    // to the centre minus the radius of the discs in between, which is convex along each
    const outside = (x: number, y: number): number => {
      let best = Infinity;
      for (let i = 0; i + 1 < points.length; i++) {
        const [[ax, ay, aw], [bx, by, bw]] = [points[i] as [number, number, number], points[i + 1] as [number, number, number]];
        const at = (t: number) => Math.hypot(x - 100 - ax - (bx - ax) * t, y - 60 - ay - (by - ay) * t) - (aw + (bw - aw) * t) / 2;
        let [lo, hi] = [0, 1];
        for (let k = 0; k < 40; k++) {
          const [m1, m2] = [lo + (hi - lo) / 3, hi - (hi - lo) / 3];
          if (at(m1) < at(m2)) hi = m2;
          else lo = m1;
        }
        best = Math.min(best, at(0), at(1), at((lo + hi) / 2));
      }
      return best;
    };
    let [inside, around] = [0, 0];
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const d = outside(x + 0.5, y + 0.5);
        const i = (y * image.width + x) * 4;
        const colour = [image.data[i] as number, image.data[i + 1] as number, image.data[i + 2] as number];
        if (d < -1) {
          inside++;
          expect(colour, `${x}, ${y}`).toEqual([0, 0, 0]);
        } else if (d > 1) {
          around++;
          expect(colour, `${x}, ${y}`).toEqual([255, 255, 255]);
        }
      }
    }
    expect(inside).toBeGreaterThan(2000);
    expect(around).toBeGreaterThan(10000);
  });

  it("sends nothing to the graphics card for an image it has drawn before", () => {
    const each = renderer();
    const scene = sceneOf([stroke([[-50, 0], [50, 0]], 10), stroke([[-50, 20], [0, 30], [50, 20]], 6, RED)]);
    each.render(scene);
    expect(each.stats.uploaded).toBeGreaterThan(0);
    const before = screen(each);
    each.render(scene);
    expect(each.stats).toMatchObject({ uploaded: 0, draws: 2, meshes: 2 });
    expect(each.stats.triangles).toBeGreaterThan(0);
    expect(each.stats.cpu).toBeGreaterThan(0);
    expect(screen(each)).toEqual(before);
  });

  it("draws a zoomed section from the level it has while it makes its own, then as if it had always had it", () => {
    const items = [stroke([[-40, -20], [0, 25], [40, -20]], 14, RED), stroke([[-30, 10], [30, 10]], 4)];
    const zoomed = zoomAt(createCamera(), viewport, { x: 100, y: 60 }, 2);
    const each = renderer();
    each.render(sceneOf(items));
    expect(each.busy).toBe(false);
    each.render(sceneOf(items, {}, zoomed));
    // drawn at once from the meshes of the level before, the right ones made after the image
    expect(each.busy).toBe(true);
    expect(each.stats).toMatchObject({ uploaded: 0, draws: 2 });
    each.render(sceneOf(items, {}, zoomed));
    expect(each.busy).toBe(false);
    expect(each.stats.uploaded).toBeGreaterThan(0);
    const fresh = renderer();
    fresh.render(sceneOf(items, {}, zoomed));
    expect(fresh.busy).toBe(false);
    expect(screen(each)).toEqual(screen(fresh));
    // the pixels of the drawing are made at the right level at once
    const other = renderer();
    other.render(sceneOf(items));
    expect(other.pixels(sceneOf(items, {}, zoomed))?.data).toEqual(fresh.pixels(sceneOf(items, {}, zoomed))?.data);
  });

  it("takes off the graphics card the ink it has not drawn for a while, and puts it back when needed", () => {
    const each = renderer(1, { meshLifetime: 3 });
    const [kept, gone] = [stroke([[-50, 0], [50, 0]], 10), stroke([[-50, 30], [50, 30]], 10, RED)];
    each.render(sceneOf([kept, gone]));
    const before = screen(each);
    expect(each.stats.meshes).toBe(2);
    for (let k = 0; k < 6; k++) {
      each.render(sceneOf([kept]));
      expect(each.stats.uploaded).toBe(0); // the ink drawn every image stays
    }
    expect(each.stats.meshes).toBe(1);
    each.render(sceneOf([kept, gone]));
    expect(each.stats.meshes).toBe(2);
    expect(each.stats.uploaded).toBeGreaterThan(0);
    expect(screen(each)).toEqual(before);
  });

  it("does not keep on the graphics card the ink of a stroke being drawn, made again at each move", () => {
    const each = renderer();
    const still = stroke([[-50, 30], [50, 30]], 10, RED);
    const xs: (readonly [number, number])[] = [[-60, 0]];
    for (let k = 1; k <= 20; k++) {
      xs.push([-60 + 5 * k, 10 * Math.sin(k / 3)]);
      each.render(sceneOf([still, stroke(xs, 8)]));
      expect(each.stats.meshes).toBeLessThanOrEqual(3);
    }
    // a stroke that stays is kept
    each.render(sceneOf([still, stroke(xs, 8)]));
    const growing = stroke(xs, 8);
    each.render(sceneOf([still, growing]));
    each.render(sceneOf([still, growing]));
    each.render(sceneOf([still, growing]));
    expect(each.stats).toMatchObject({ meshes: 2, uploaded: 0 });
  });
});

describe("WebGLRenderer, an area that takes away the ink of its borders", () => {
  // a closed loop, its middle line the contour of the area
  const LOOP: [number, number][] = [[-40, -30], [0, -45], [40, -30], [45, 10], [10, 40], [-35, 30], [-40, -30]];
  const WIDTH = 6;
  const loop = (ink: Ink = BLACK) => stroke(LOOP, WIDTH, ink);
  /** The area inside the loop, with these copies (by default, of the whole loop; none with `null`). */
  const filled = (border: PlacedStroke, copies: Area["copies"] | null = [{ section: border.sections[0] as Section }]): Area => ({
    ...area([LOOP.slice(0, -1)], BLUE),
    ...(copies !== null && { copies }),
  });
  /** Whether a point of the screen (default camera) is inside the middle line of the loop, even-odd. */
  const insideLoop = (x: number, y: number): boolean => {
    let inside = false;
    for (let i = 0; i + 1 < LOOP.length; i++) {
      const [[ax, ay], [bx, by]] = [LOOP[i] as [number, number], LOOP[i + 1] as [number, number]];
      const [px, py] = [x - 100, y - 60];
      if (ay > py !== by > py && px < ax + ((py - ay) * (bx - ax)) / (by - ay)) inside = !inside;
    }
    return inside;
  };
  /** The colour of each pixel of an image passing `keep` (its centre, in CSS pixels at ratio 1). */
  const colours = (image: { width: number; height: number; data: Uint8Array | Uint8ClampedArray }, keep: (x: number, y: number) => boolean = () => true) => {
    const found: [number, number, number][] = [];
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        if (!keep(x + 0.5, y + 0.5)) continue;
        const i = (y * image.width + x) * 4;
        found.push([image.data[i] as number, image.data[i + 1] as number, image.data[i + 2] as number]);
      }
    }
    return found;
  };
  /** No page anywhere: black and blue only, mixed at their edge (any red or green is the white page). */
  const noPage = (found: readonly (readonly number[])[]): void => {
    expect(Math.max(...found.map(([r, g]) => Math.max(r as number, g as number)))).toBeLessThanOrEqual(1);
  };

  it("lets nothing of the page through, over its borders or under them, and does not cover them", () => {
    const border = loop();
    for (const items of [[border, filled(border)], [filled(border), border]]) {
      const { image, at } = pixelsOf(sceneOf(items));
      const inside = colours(image, insideLoop);
      expect(inside.length).toBeGreaterThan(5000);
      noPage(inside);
      expectColour(at(120, 22), [0, 0, 0]); // on the middle line of the loop: all black, over the area or under it
      expectColour(at(100, 60), [0, 0, 255]);
    }
    // exactly as if it were under its border: the copy covers what the ink covers, sample for sample
    expect(pixelsOf(sceneOf([border, filled(border)])).image.data).toEqual(pixelsOf(sceneOf([filled(border, null), border])).image.data);
    // without its copy, the area over its border covers half of its ink
    const { at } = pixelsOf(sceneOf([border, filled(border, null)]));
    expectColour(at(120, 23), [0, 0, 255], 40);
  });

  it("takes away the same ink with a copy in pieces as in one", () => {
    const border = loop();
    const section = border.sections[0] as Section;
    const pieces = [{ section: { ...section, points: section.points.slice(0, 4) } }, { section: { ...section, points: section.points.slice(2) } }];
    const whole = pixelsOf(sceneOf([border, filled(border)])).image.data;
    expect(pixelsOf(sceneOf([border, filled(border, pieces)])).image.data).toEqual(whole);
  });

  it("lets a translucent border show the page, not the area", () => {
    const ink: Ink = { color: "#000000", opacity: 0.5 };
    const border = loop(ink);
    const { image, at } = pixelsOf(sceneOf([filled(border), border]));
    expectColour(at(120, 22), overWhite(ink));
    // inside: between blue and the border over the page, nothing lighter (the page showing through)
    for (const [r, g, b] of colours(image, insideLoop)) {
      expect(Math.abs(r - g)).toBeLessThanOrEqual(1);
      expect(Math.abs(b - (255 - (127 * r) / 128))).toBeLessThanOrEqual(4);
    }
  });

  it("lets nothing of the page through however deep, however turned, with a copy put where its stroke is", () => {
    const turn = createTransform({ angle: 30 });
    const border = loop();
    const section = border.sections[0] as Section;
    // the inner edge of the ink, half way along the second side
    const [mx, my] = [20, -37.5];
    const length = Math.hypot(40, 15);
    const edge = pt(mx - (15 / length) * (WIDTH / 2), my + (40 / length) * (WIDTH / 2));
    const turned = (p: { x: number; y: number }) => {
      const q = applyTransform(turn, pt(p.x, p.y));
      return { x: toNumber(q.x), y: toNumber(q.y) };
    };
    const scenes: [string, Item[], { x: ReturnType<typeof fromNumber>; y: ReturnType<typeof fromNumber> }][] = [
      ["as drawn", [border, filled(border)], edge],
      ["in a turned group", [{ items: [border, filled(border)], transform: turn }], applyTransform(turn, edge)],
      [
        "its stroke in a turned group, the area not",
        [{ items: [border], transform: turn }, { anchor: pt(0, 0), zLevel: 0, contours: [LOOP.slice(0, -1).map(([x, y]) => turned({ x, y }))], fill: BLUE, copies: [{ section, transform: turn }] }],
        applyTransform(turn, edge),
      ],
    ];
    for (const [name, items, center] of scenes) {
      for (const zLevel of [0, 8, 20]) {
        const camera = createCamera({ center, zLevel });
        const found = colours(pixelsOf(sceneOf(items, {}, camera)).image, zLevel === 0 ? (x, y) => Math.hypot(x - 100, y - 60) < 3 : undefined);
        noPage(found);
        if (zLevel > 0) {
          expect(found.some(([, , b]) => b < 10), `${name} at ${zLevel}: some ink`).toBe(true);
          expect(found.some(([, , b]) => b > 245), `${name} at ${zLevel}: some area`).toBe(true);
        }
      }
    }
  });

  it("takes away the ink of a stroke whose ink changes along it, in the pieces it is drawn with", () => {
    // a zigzag swelling and thinning, its ink going from black to navy, over the area under it
    const points: [number, number, number][] = [[-80, -30, 20], [-50, 30, 30], [-20, -30, 16], [10, 30, 40], [40, -30, 12], [70, 30, 24]];
    const recorder = new StrokeRecorder();
    for (const [x, y, width] of points) recorder.addPoint(pt(x, y), 0, width);
    const inks = points.map((_, k) => mixInks(BLACK, { color: "#000080", opacity: 1 }, k / 5));
    const border = withPointInks(withInk(recorder.stroke, BLACK), [inks]);
    const contour = [...points.map(([x, y]) => [x, y] as [number, number]), [70, 60] as [number, number], [-80, 60] as [number, number]];
    const under = area([contour], BLUE);
    const over: Area = { ...under, copies: [{ section: border.sections[0] as Section, inks }] };
    const camera = createCamera({ center: pt(-50, 30) });
    const { image } = pixelsOf(sceneOf([border, over], {}, camera));
    expect(image.data).toEqual(pixelsOf(sceneOf([under, border], {}, camera)).image.data);
  });

  it("shows what the bucket would fill without covering the ink it would take away", () => {
    const border = loop();
    const commands = [...LOOP.slice(0, -1).map(([x, y], k) => ({ type: k === 0 ? ("M" as const) : ("L" as const), x: 100 + x, y: 60 + y })), { type: "Z" as const }];
    const copies = placedSections(filled(border))[0]?.copies;
    const each = renderer();
    each.render(sceneOf([border], { fillPreview: { commands, ink: BLUE, copies } }));
    const shown = screen(each);
    const at = (x: number, y: number) => Array.from(shown.slice((y * 200 + x) * 4, (y * 200 + x) * 4 + 3));
    expectColour(at(120, 22), [0, 0, 0]);
    expectColour(at(100, 60), [0, 0, 255]);
  });

  it("is only where a copy that adds is, inside its contours", () => {
    const band = stroke([[-80, 0], [80, 0]], 10).sections[0] as Section;
    const square = { ...area([[[-40, -30], [40, -30], [40, 30], [-40, 30]]], BLUE), copies: [{ section: band, add: true as const }] };
    const { at } = pixelsOf(sceneOf([square]));
    expectColour(at(100, 60), [0, 0, 255]);
    expectColour(at(100, 70), [255, 255, 255]); // in the contour, out of the copy
    expectColour(at(50, 60), [255, 255, 255]); // in the copy, out of the contour
    // and nothing painted twice where its copies overlap
    const ink: Ink = { color: "#0000ff", opacity: 0.5 };
    const twice = { ...square, fill: ink, copies: [{ section: band, add: true as const }, { section: band, add: true as const }] };
    expectColour(pixelsOf(sceneOf([twice])).at(100, 60), overWhite(ink));
    // nothing left of its even-odd rule for what comes after
    const after = pixelsOf(sceneOf([square, area([[[-60, -50], [60, -50], [60, 50], [-60, 50]]], RED)]));
    expectColour(after.at(100, 70), [255, 0, 0]);
  });
});
