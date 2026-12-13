import { describe, expect, it } from "vitest";
import {
  type Area,
  type Group,
  type Ink,
  type Item,
  type PlacedStroke,
  type Scene,
  type ScreenPoint,
  type Viewport,
  createCamera,
  createTransform,
  fillOutline,
  fromNumber,
  insideDrawnFill,
  isArea,
  isGroup,
  localToScreen,
  placedSections,
  projectSection,
  selectDrawableFills,
  withPointInks,
} from "@eurekanvas/engine";
import type { Raster } from "./bucket";
import { Editor } from "./editor";

// With the starting view, world point (x, y) is at screen (100 + x, 60 + y).
const viewport: Viewport = { width: 200, height: 120 };
const yellow = { color: "#ffcc00", opacity: 0.7 };
const blue = { color: "#0000ff", opacity: 1 };

/** A stroke through screen points of the starting view, `width` thick. */
function stroke(points: readonly (readonly [number, number])[], ink: Ink = { color: "#000000", opacity: 1 }, width = 4): PlacedStroke {
  const [x0, y0] = points[0] as readonly [number, number];
  return {
    sections: [{ anchor: { x: fromNumber(x0 - 100), y: fromNumber(y0 - 60) }, zLevel: 0, points: points.map(([x, y]) => ({ x: x - x0, y: y - y0, width })) }],
    ink,
  };
}

/** An area: a rectangle of the screen of the starting view. */
function rectangle(x0: number, y0: number, x1: number, y1: number, fill: Ink = blue): Area {
  return { anchor: { x: fromNumber(0), y: fromNumber(0) }, zLevel: 0, contours: [[{ x: x0 - 100, y: y0 - 60 }, { x: x1 - 100, y: y0 - 60 }, { x: x1 - 100, y: y1 - 60 }, { x: x0 - 100, y: y1 - 60 }]], fill };
}

const square = (): PlacedStroke => stroke([[60, 30], [140, 30], [140, 90], [60, 90], [60, 30]]);

/** Whether `q` is within the polygons, even-odd. */
function inside(polygons: readonly (readonly ScreenPoint[])[], q: ScreenPoint): boolean {
  let found = false;
  for (const polygon of polygons) {
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const [a, b] = [polygon[i] as ScreenPoint, polygon[j] as ScreenPoint];
      if (a.y > q.y !== b.y > q.y && q.x < a.x + ((q.y - a.y) * (b.x - a.x)) / (b.y - a.y)) found = !found;
    }
  }
  return found;
}

/** Whether `q` is in the ink of a line through `points`, `radii` thick. */
function inLine(points: readonly ScreenPoint[], radii: readonly number[], q: ScreenPoint): boolean {
  return points.some((a, i) => {
    const b = points[i + 1] ?? a;
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = Math.min(1, Math.max(0, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(a.x + dx * t - q.x, a.y + dy * t - q.y) <= (radii[i] as number);
  });
}

/** The scene drawn on a white page, without smoothing, each ink over what is under it at its opacity. */
function rendered(scene: Scene): Raster {
  const { width, height } = scene.viewport;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const paint = (ink: Ink, covers: (q: ScreenPoint) => boolean): void => {
    const rgb = [1, 3, 5].map((k) => Number.parseInt(ink.color.slice(k, k + 2), 16));
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!covers({ x: x + 0.5, y: y + 0.5 })) continue;
        const at = (y * width + x) * 4;
        for (let c = 0; c < 3; c++) data[at + c] = Math.round((data[at + c] as number) * (1 - ink.opacity) + (rgb[c] as number) * ink.opacity);
      }
    }
  };
  for (const placed of scene.sections) {
    if (placed.fill !== undefined) {
      // the ink its copies take away too, as the renderer does
      const commands = fillOutline([placed], scene.camera, scene.viewport);
      paint(placed.fill, (q) => insideDrawnFill(commands, placed.copies, scene.camera, scene.viewport, q));
    }
    if (placed.area) continue;
    const projection = projectSection(placed, scene.camera, scene.viewport);
    if (projection === null) continue;
    const points = placed.section.points.map((point) => localToScreen(projection, point));
    const radii = placed.section.points.map((point) => (point.width / 2) * projection.scale);
    paint(placed.ink, (q) => inLine(points, radii, q));
  }
  return { width, height, data, scale: 1 };
}

/** An editor with these objects, the pixels drawn from them, the brush yellow, its bucket chosen. */
function bucketEditor(items: readonly Item[]): Editor {
  const editor = new Editor(viewport);
  editor.restore({ items, view: createCamera() });
  editor.setPixelSource(rendered);
  editor.setInk(yellow);
  editor.setDrawKeyHeld(true);
  editor.setMirrorKeyHeld(true);
  editor.wheel({ x: 0, y: 0 }, 100);
  return editor;
}

/** The primary button at `p`, in the fill. */
function click(editor: Editor, p: ScreenPoint): ReturnType<Editor["takeFillReport"]> {
  editor.pointerMove(p);
  editor.pointerDown(p, "primary");
  editor.pointerUp();
  return editor.takeFillReport();
}

/** The contours of the areas of an object, on the screen of the starting view, their points rounded to a millionth and sorted. */
function areaOnScreen(item: Item): string[][] {
  const camera = createCamera();
  return placedSections(item)
    .filter((placed) => placed.area)
    .map((placed) => {
      const projection = projectSection(placed, camera, viewport);
      if (projection === null) throw new Error("not on the screen");
      // a contour, placed, is closed by its first point again
      return placed.section.points.slice(0, -1).map((p) => localToScreen(projection, p)).map(({ x, y }) => `${x.toFixed(6)} ${y.toFixed(6)}`).sort();
    });
}

const corners = (points: readonly (readonly [number, number])[]): string[] => points.map(([x, y]) => `${x.toFixed(6)} ${y.toFixed(6)}`).sort();

describe("the exact bucket", () => {
  it("goes along the middle of the stroke around it, and takes its ink away", () => {
    const border = square();
    const editor = bucketEditor([border]);
    expect(click(editor, { x: 100, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: true });
    // nothing but the page gives it its colour: under everything
    expect(editor.items).toHaveLength(2);
    const area = editor.items[0] as Area;
    expect(isArea(area)).toBe(true);
    expect(areaOnScreen(area)).toEqual([corners([[60, 30], [140, 30], [140, 90], [60, 90]])]);
    // all of the square borders it: a copy of its whole section, the same numbers from the same anchor
    const section = border.sections[0] as NonNullable<PlacedStroke["sections"][number]>;
    expect(area.copies).toEqual([{ section: { anchor: section.anchor, zLevel: 0, points: section.points } }]);
    editor.undo();
    expect(editor.items).toHaveLength(1);
  });

  it("shows what it would make, exactly", () => {
    const editor = bucketEditor([square()]);
    editor.pointerMove({ x: 100, y: 60 });
    const commands = editor.fillPreview?.commands ?? [];
    expect(corners(commands.flatMap((c) => ("x" in c ? [[c.x, c.y] as const] : [])))).toEqual(corners([[60, 30], [140, 30], [140, 90], [60, 90]]));
    // with the ink it takes away, placed where the square is
    const copies = editor.fillPreview?.copies ?? [];
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ add: false, placed: { anchor: (square().sections[0] as { anchor: unknown }).anchor, angle: 0 } });
  });

  it("goes just above what gives it its colour, under the details in it", () => {
    const [ground, dot] = [rectangle(20, 10, 180, 110), stroke([[90, 50]], { color: "#000000", opacity: 1 }, 6)];
    const editor = bucketEditor([ground, square(), dot]);
    expect(click(editor, { x: 120, y: 70 })?.kind).toBe("bucket");
    const [first, area, ...rest] = editor.items as Item[];
    expect(first).toBe(ground);
    expect(isArea(area as Item)).toBe(true);
    expect(rest).toHaveLength(2);
    // the dot stands alone in the zone: no hole for it, the area goes under it
    expect(areaOnScreen(area as Item)).toEqual([corners([[60, 30], [140, 30], [140, 90], [60, 90]])]);
  });

  it("goes into the deepest group that holds what gives it its colour, where it is seen, its copy where its border is", () => {
    const turned = createTransform({ origin: { x: fromNumber(0), y: fromNumber(0) }, angle: 30, factor: 0.75 });
    const group: Group = { items: [rectangle(20, 10, 180, 110), square()], transform: turned };
    const other = stroke([[5, 5], [15, 5]]);
    const editor = bucketEditor([group, other]);
    // the middle of the group, turned around the middle of the screen: still in the square
    expect(click(editor, { x: 100, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: true });
    const [after, last] = editor.items as [Group, Item];
    expect(last).toBe(other);
    expect(isGroup(after)).toBe(true);
    expect(after.transform).toBe(turned);
    expect(after.items).toHaveLength(3);
    expect(isArea(after.items[1] as Item)).toBe(true);
    // its contour is the middle line of the square, as the square is seen
    const placed = placedSections(after);
    const line = placed[placed.length - 1];
    const projection = projectSection(line as NonNullable<typeof line>, createCamera(), viewport);
    const seen = (line?.section.points ?? []).slice(0, -1).map((p) => localToScreen(projection as NonNullable<typeof projection>, p));
    const shown = areaOnScreen(after)[1] as string[];
    expect(shown).toHaveLength(4);
    const close = (a: string, b: ScreenPoint): boolean => {
      const [x, y] = a.split(" ").map(Number) as [number, number];
      return Math.hypot(x - b.x, y - b.y) < 1e-6; // rounded to a millionth
    };
    for (const point of seen) expect(shown.some((each) => close(each, point))).toBe(true);
    // the copy of the square, placed by the group and by the area, where the square is placed by the group
    const copy = placedSections(after)[1]?.copies?.[0]?.placed;
    expect((after.items[1] as Area).copies?.[0]?.transform).toBe(turned);
    expect(copy?.angle).toBeCloseTo(line?.angle as number, 9);
    expect(copy?.zLevel).toBe(line?.zLevel);
    expect(copy?.factor).toBeCloseTo(line?.factor as number, 12);
    const [a, b] = [projectSection(copy as NonNullable<typeof copy>, createCamera(), viewport), projection];
    expect(Math.hypot((a?.origin.x ?? 0) - (b?.origin.x ?? 0), (a?.origin.y ?? 0) - (b?.origin.y ?? 0))).toBeLessThan(1e-9);
  });

  it("stays under the details in it, out of the group: above the group, over its border, taking its ink away", () => {
    // too small to be drawn, so no border, but in the zone, above what gives it its colour
    const detail = stroke([[100, 60], [100.1, 60]], { color: "#000000", opacity: 1 }, 0.1);
    const group: Group = { items: [rectangle(20, 10, 180, 110), square()] };
    const editor = bucketEditor([group, detail]);
    expect(click(editor, { x: 120, y: 70 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: true });
    expect(editor.items[0]).toBe(group);
    expect(isArea(editor.items[1] as Item)).toBe(true);
    expect((editor.items[1] as Area).copies).toHaveLength(1);
    expect(editor.items[2]).toBe(detail);
  });

  it("does not go under a translucent border: its ink is taken away", () => {
    const veiled = stroke([[60, 30], [140, 30], [140, 90], [60, 90], [60, 30]], { color: "#ff0000", opacity: 0.5 });
    const editor = bucketEditor([rectangle(20, 10, 180, 110), veiled]);
    expect(click(editor, { x: 100, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: true });
    const area = editor.items[1] as Area;
    const [fill] = selectDrawableFills(placedSections(area), createCamera(), viewport);
    const at = (p: ScreenPoint) => insideDrawnFill(fill?.commands ?? [], fill?.copies, createCamera(), viewport, p);
    expect(at({ x: 100, y: 60 })).toBe(true);
    expect(at({ x: 100, y: 31 })).toBe(false); // in the inner half of the ink of the border, which it goes to the middle of
    expect(at({ x: 100, y: 33 })).toBe(true);
  });

  it("copies where the ink of a border changes along it", () => {
    const inks = [blue, blue, { color: "#000000", opacity: 1 }, { color: "#000000", opacity: 1 }, blue];
    const border = withPointInks(square(), [inks]);
    const editor = bucketEditor([border]);
    expect(click(editor, { x: 100, y: 60 })).toMatchObject({ kind: "bucket", exact: true });
    expect((editor.items[0] as Area).copies?.[0]?.inks).toEqual(inks);
  });

  it("fills again an area it made, exactly, above it", () => {
    const editor = bucketEditor([square()]);
    expect(click(editor, { x: 100, y: 60 })).toMatchObject({ kind: "bucket", exact: true });
    const first = editor.items[0] as Area;
    editor.setInk(blue);
    expect(click(editor, { x: 100, y: 60 })).toMatchObject({ kind: "bucket", exact: true });
    expect(editor.items[0]).toBe(first);
    const second = editor.items[1] as Area;
    expect(second.fill).toEqual(blue);
    expect(areaOnScreen(second)).toEqual(areaOnScreen(first));
    expect(second.copies).toEqual(first.copies);
  });

  it("copies of a long border only the piece along it, and a point more on each side", () => {
    // the top of the zone is a piece of a long line, a point every 10 pixels; the rest a U
    const long = stroke(Array.from({ length: 19 }, (_, k) => [10 + 10 * k, 30] as const));
    const u = stroke([[60, 30], [60, 90], [140, 90], [140, 30]]);
    const editor = bucketEditor([long, u]);
    expect(click(editor, { x: 100, y: 60 })).toMatchObject({ kind: "bucket", exact: true });
    const copies = (editor.items[0] as Area).copies ?? [];
    expect(copies).toHaveLength(2);
    // its ink comes near the zone from x = 50 to 150 (the segments that end on its corners): copied from 40 to 160
    expect(copies[0]?.section.points.map((p) => p.x + 10)).toEqual(Array.from({ length: 13 }, (_, k) => 40 + 10 * k));
    expect(copies[0]?.section.anchor).toBe((long.sections[0] as { anchor: unknown }).anchor);
    expect(copies[1]?.section.points).toEqual((u.sections[0] as { points: unknown }).points);
  });

  it("sees the drawing again when the view changes", () => {
    const editor = bucketEditor([square()]);
    editor.pointerMove({ x: 100, y: 60 });
    expect(editor.fillPreview).not.toBeNull();
    editor.turnView(90);
    // turned around the middle of the screen
    expect(click(editor, { x: 100, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: true });
    expect(areaOnScreen(editor.items[0] as Item)).toEqual([corners([[60, 30], [140, 30], [140, 90], [60, 90]])]);
  });

  it("keeps the selection of the group it goes into", () => {
    const group: Group = { items: [rectangle(20, 10, 180, 110), square()] };
    const editor = new Editor(viewport);
    editor.restore({ items: [group], view: createCamera() });
    editor.pointerDown({ x: 60, y: 60 }, "primary");
    editor.pointerUp();
    expect([...editor.selection]).toEqual([group]);
    editor.setPixelSource(rendered);
    editor.setInk(yellow);
    editor.setDrawKeyHeld(true);
    editor.setMirrorKeyHeld(true);
    editor.wheel({ x: 0, y: 0 }, 100);
    expect(click(editor, { x: 100, y: 60 })?.kind).toBe("bucket");
    expect([...editor.selection]).toEqual([editor.items[0]]);
    expect((editor.items[0] as Group).items).toHaveLength(3);
  });

  it("goes along the contours of an area that the page is all around, just above it", () => {
    const editor = bucketEditor([rectangle(60, 30, 140, 90)]);
    expect(click(editor, { x: 100, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: true });
    expect(editor.items).toHaveLength(2);
    expect(isArea(editor.items[1] as Item)).toBe(true);
    expect(areaOnScreen(editor.items[1] as Item)).toEqual([corners([[60, 30], [140, 30], [140, 90], [60, 90]])]);
    expect((editor.items[1] as Area).copies).toBeUndefined();
  });

  it("goes along the middle line of a filled stroke that the page is all around, and takes its ink away", () => {
    const filled = { ...square(), fill: blue };
    const editor = bucketEditor([filled]);
    expect(click(editor, { x: 100, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: true });
    expect(editor.items).toHaveLength(2);
    const area = editor.items[1] as Area;
    expect(areaOnScreen(area)).toEqual([corners([[60, 30], [140, 30], [140, 90], [60, 90]])]);
    const section = filled.sections[0] as NonNullable<PlacedStroke["sections"][number]>;
    expect(area.copies).toEqual([{ section: { anchor: section.anchor, zLevel: 0, points: section.points } }]);
  });

  it("is all the ink of a thick stroke that turns tightly, and nothing else", () => {
    const points: [number, number][] = [[30, 30], [48, 90], [66, 30], [84, 90], [102, 30], [120, 90], [138, 30]];
    const zigzag = stroke(points, { color: "#000000", opacity: 1 }, 18);
    const editor = bucketEditor([zigzag]);
    expect(click(editor, { x: 39, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: true });
    const area = editor.items[1] as Area;
    const [fill] = selectDrawableFills(placedSections(area), createCamera(), viewport);
    const at = (p: ScreenPoint) => insideDrawnFill(fill?.commands ?? [], fill?.copies, createCamera(), viewport, p);
    const line = points.map(([x, y]) => ({ x, y }));
    const radii = points.map(() => 9);
    let wrong = 0;
    for (let y = 0; y < viewport.height; y += 0.5) {
      for (let x = 0; x < viewport.width; x += 0.5) if (at({ x, y }) !== inLine(line, radii, { x, y })) wrong += 1;
    }
    expect(wrong).toBe(0);
  });

  it("holds the ink that an area holds, filling it again", () => {
    const thick = stroke([[40, 60], [160, 60]], { color: "#000000", opacity: 1 }, 30);
    const turned = createTransform({ origin: { x: fromNumber(0), y: fromNumber(0) }, angle: 30, factor: 0.75 });
    const editor = bucketEditor([{ items: [thick], transform: turned }]);
    expect(click(editor, { x: 100, y: 60 })).toMatchObject({ kind: "bucket", exact: true });
    expect(click(editor, { x: 100, y: 60 })).toMatchObject({ kind: "bucket", exact: true });
    const group = editor.items[0] as Group;
    expect(group.items).toHaveLength(3);
    const [first, second] = [group.items[1] as Area, group.items[2] as Area];
    expect(second.copies?.map((copy) => copy.add)).toEqual([true]);
    // the same ink, placed where the first area places it
    const ink = (area: Area) => {
      const [fill] = selectDrawableFills(placedSections({ items: [area], transform: turned }), createCamera(), viewport);
      return (p: ScreenPoint) => insideDrawnFill(fill?.commands ?? [], fill?.copies, createCamera(), viewport, p);
    };
    const [a, b] = [ink(first), ink(second)];
    let differ = 0;
    for (let y = 0; y < viewport.height; y += 1) for (let x = 0; x < viewport.width; x += 1) if (a({ x, y }) !== b({ x, y })) differ += 1;
    expect(differ).toBe(0);
  });

  it("takes away the ink that an area takes away, filling it again above its border", () => {
    const made = bucketEditor([square()]);
    made.setInk(blue);
    expect(click(made, { x: 100, y: 60 })).toMatchObject({ kind: "bucket", exact: true });
    // the area put above its border: it still does not paint under its ink
    const [area, border] = made.items as [Area, Item];
    const editor = bucketEditor([border, area]);
    expect(click(editor, { x: 100, y: 60 })).toMatchObject({ kind: "bucket", exact: true });
    const second = editor.items[2] as Area;
    const [fill] = selectDrawableFills(placedSections(second), createCamera(), viewport);
    const at = (p: ScreenPoint) => insideDrawnFill(fill?.commands ?? [], fill?.copies, createCamera(), viewport, p);
    expect(at({ x: 100, y: 60 })).toBe(true);
    expect(at({ x: 100, y: 31 })).toBe(false);
    expect(at({ x: 100, y: 33 })).toBe(true);
  });

  it("holds the ink that an area holds where that area is placed, turned", () => {
    const thick = stroke([[40, 60], [160, 60]], { color: "#000000", opacity: 1 }, 30);
    const made = bucketEditor([thick]);
    made.setInk(blue); // opaque: the stroke is not seen through it
    expect(click(made, { x: 100, y: 60 })).toMatchObject({ kind: "bucket", exact: true });
    // the area turned a quarter round the middle of the screen: upright, above the stroke
    const quarter = createTransform({ origin: { x: fromNumber(0), y: fromNumber(0) }, angle: 90, factor: 1 });
    const turned: Area = { ...(made.items[1] as Area), transform: quarter };
    const editor = bucketEditor([thick, turned]);
    expect(click(editor, { x: 100, y: 20 })).toMatchObject({ kind: "bucket", exact: true });
    const second = editor.items[2] as Area;
    expect(second.copies?.[0]?.transform).toEqual(quarter);
    const ink = (item: Item) => {
      const [fill] = selectDrawableFills(placedSections(item), createCamera(), viewport);
      return (p: ScreenPoint) => insideDrawnFill(fill?.commands ?? [], fill?.copies, createCamera(), viewport, p);
    };
    const [a, b] = [ink(turned), ink(second)];
    let differ = 0;
    for (let y = 0; y < viewport.height; y += 1) for (let x = 0; x < viewport.width; x += 1) if (a({ x, y }) !== b({ x, y })) differ += 1;
    expect(differ).toBe(0);
    expect(b({ x: 100, y: 20 })).toBe(true);
    expect(b({ x: 60, y: 60 })).toBe(false);
  });

  it("is the ink of a thick stroke clicked in it, but the strokes across it, which it goes to the middle of", () => {
    const thick = stroke([[40, 60], [160, 60]], { color: "#000000", opacity: 1 }, 30);
    const across = stroke([[100, 20], [100, 100]], { color: "#ff0000", opacity: 1 }, 4);
    const editor = bucketEditor([thick, across]);
    expect(click(editor, { x: 70, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: true });
    expect(editor.items).toHaveLength(3);
    const area = editor.items[1] as Area;
    expect(isArea(area)).toBe(true);
    // the ink of the thick stroke, added: the area is there only; the stroke across, taken away
    expect(area.copies?.map((copy) => copy.add === true)).toEqual([true, false]);
    const [fill] = selectDrawableFills(placedSections(area), createCamera(), viewport);
    const at = (p: ScreenPoint) => insideDrawnFill(fill?.commands ?? [], fill?.copies, createCamera(), viewport, p);
    for (const p of [{ x: 70, y: 60 }, { x: 70, y: 46 }, { x: 70, y: 74 }, { x: 26, y: 60 }, { x: 97, y: 60 }]) expect(at(p)).toBe(true);
    for (const p of [{ x: 70, y: 44 }, { x: 70, y: 76 }, { x: 24, y: 60 }, { x: 99, y: 60 }, { x: 110, y: 60 }]) expect(at(p)).toBe(false);
  });

  it("goes along the pixels when a border is under what gives it its colour", () => {
    // the square seen through a veil: the zone is inside it, its colour from the veil, the square under the veil
    const veil = rectangle(20, 10, 180, 110, { color: "#0000ff", opacity: 0.5 });
    const editor = bucketEditor([square(), veil]);
    expect(click(editor, { x: 100, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: false });
    expect(editor.items).toHaveLength(3);
    expect(isArea(editor.items[2] as Item)).toBe(true);
    // the contour along the pixels: inside the ink of the square
    const [shown] = areaOnScreen(editor.items[2] as Item) as [string[]];
    const xs = shown.map((each) => Number(each.split(" ")[0]));
    expect(Math.min(...xs)).toBeGreaterThan(61.9);
    expect(Math.max(...xs)).toBeLessThan(138.1);
  });
});

describe("the bucket with holes", () => {
  // so close to the page that the bucket takes them in: details of the zone, not borders (a detail of another colour is
  // a border, and the bucket already goes round it and takes its ink away)
  const faint = { color: "#f0f0f0", opacity: 0.5 };
  /** An editor with these objects, its bucket with holes chosen. */
  const holesEditor = (items: readonly Item[]): Editor => {
    const editor = bucketEditor(items);
    editor.wheel({ x: 0, y: 0 }, 100);
    expect(editor.fillTool).toBe("holes");
    return editor;
  };
  /** Whether the area is painted at a screen point, seen by `camera`. */
  const painted = (area: Item, camera = createCamera()) => {
    const [fill] = selectDrawableFills(placedSections(area), camera, viewport);
    return (p: ScreenPoint) => insideDrawnFill(fill?.commands ?? [], fill?.copies, camera, viewport, p);
  };
  const details = (): Item[] => [
    stroke([[80, 50]], faint, 6),
    { ...stroke([[110, 45], [125, 45], [118, 58], [110, 45]], faint, 2), fill: faint },
    rectangle(85, 65, 100, 80, faint),
  ];

  it("is the third fill tool, and makes the same area as the bucket but for holes where its details are", () => {
    const editor = holesEditor([square(), ...details()]);
    expect(click(editor, { x: 70, y: 40 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: true, holes: { details: 3, points: 1 + 4 + 4 + 4 } });
    const area = editor.items[0] as Area;
    // its contour, and a hole at the inside of the filled stroke and of the area
    expect(area.contours).toHaveLength(3);
    // the ink of the square, then of the dot and of the filled stroke, all of it
    expect(area.copies?.map((copy) => copy.section.points.length)).toEqual([5, 1, 4]);
    const at = painted(area);
    for (const p of [{ x: 70, y: 40 }, { x: 135, y: 85 }, { x: 84, y: 50 }, { x: 118, y: 62 }, { x: 102, y: 72 }]) expect(at(p), `${p.x} ${p.y}`).toBe(true);
    // under the dot, in the filled stroke, under its line, in the small area: not painted
    for (const p of [{ x: 80, y: 50 }, { x: 118, y: 50 }, { x: 110.5, y: 45 }, { x: 90, y: 70 }]) expect(at(p), `${p.x} ${p.y}`).toBe(false);
    // the bucket alone goes under them
    const plain = bucketEditor([square(), ...details()]);
    expect(click(plain, { x: 70, y: 40 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: true });
    expect((plain.items[0] as Area).contours).toHaveLength(1);
    for (const p of [{ x: 80, y: 50 }, { x: 118, y: 50 }, { x: 90, y: 70 }]) expect(painted(plain.items[0] as Item)(p)).toBe(true);
  });

  it("shows its holes in its preview, and the bucket does not", () => {
    const editor = bucketEditor([square(), ...details()]);
    editor.pointerMove({ x: 70, y: 40 });
    const moves = () => (editor.fillPreview?.commands ?? []).filter((c) => c.type === "M");
    expect(moves()).toHaveLength(1);
    // the other tool, the pointer where it was
    editor.wheel({ x: 0, y: 0 }, 100);
    expect(moves()).toHaveLength(3);
    expect(editor.fillPreview?.copies).toHaveLength(3);
    editor.wheel({ x: 0, y: 0 }, -100);
    expect(moves()).toHaveLength(1);
  });

  it("makes no hole at the inside of a detail that goes out of the zone, but takes its ink away", () => {
    // a filled triangle across the right side of the square, under it
    const across: PlacedStroke = { ...stroke([[120, 50], [160, 50], [140, 75], [120, 50]], faint, 2), fill: faint };
    const editor = holesEditor([across, square()]);
    expect(click(editor, { x: 70, y: 40 })).toMatchObject({ exact: true, holes: { details: 1 } });
    const area = editor.items.find(isArea) as Area;
    expect(area.contours).toHaveLength(1);
    const at = painted(area);
    // inside the triangle, in the square: painted; out of the square: not
    expect(at({ x: 132, y: 58 })).toBe(true);
    expect(at({ x: 148, y: 58 })).toBe(false);
    expect(at({ x: 120, y: 50 })).toBe(false);
  });

  it("makes its holes where the details are, in a turned group", () => {
    const turned = createTransform({ origin: { x: fromNumber(0), y: fromNumber(0) }, angle: 30, factor: 0.75 });
    const group: Group = { items: [square(), ...details()], transform: turned };
    const editor = holesEditor([group]);
    expect(click(editor, { x: 100, y: 60 })).toMatchObject({ kind: "bucket", exact: true, holes: { details: 3 } });
    // the area, wherever it went: the fill in the ink of the brush
    const fills = selectDrawableFills(placedSections({ items: editor.items }), createCamera(), viewport);
    const fill = fills.find((each) => each.ink === yellow);
    expect(fill).toBeDefined();
    const at = (p: ScreenPoint) => insideDrawnFill(fill?.commands ?? [], fill?.copies, createCamera(), viewport, p);
    // the middle of each detail, seen where the group puts it
    const seen = (x: number, y: number): ScreenPoint => {
      const placed = placedSections({ items: [stroke([[x, y]])], transform: turned })[0] as NonNullable<ReturnType<typeof placedSections>[number]>;
      return localToScreen(projectSection(placed, createCamera(), viewport) as NonNullable<ReturnType<typeof projectSection>>, { x: 0, y: 0 });
    };
    for (const [x, y] of [[80, 50], [118, 50], [92, 72]] as const) expect(at(seen(x, y)), `${x} ${y}`).toBe(false);
    expect(at(seen(70, 40))).toBe(true);
  });

  it("makes one hole for a filled stroke drawn at two levels, exact at both", () => {
    // a triangle: two of its sides at level 0, the third drawn twice as small, at level 1
    const filled: PlacedStroke = {
      sections: [
        { anchor: { x: fromNumber(10), y: fromNumber(-15) }, zLevel: 0, points: [{ x: 0, y: 0, width: 2 }, { x: 15, y: 0, width: 2 }, { x: 8, y: 13, width: 2 }] },
        { anchor: { x: fromNumber(18), y: fromNumber(-2) }, zLevel: 1, points: [{ x: 0, y: 0, width: 4 }, { x: -16, y: -26, width: 4 }] },
      ],
      ink: faint,
      fill: faint,
    };
    const editor = holesEditor([square(), filled]);
    expect(click(editor, { x: 70, y: 40 })).toMatchObject({ exact: true, holes: { details: 1 } });
    const area = editor.items[0] as Area;
    const hole = area.contours[1] as { zLevel: number; points: readonly { x: number; y: number }[] };
    expect(hole.zLevel).toBe(1);
    expect(hole.points).toHaveLength(5);
    // the ink of both of its sections taken away
    expect(area.copies?.slice(-2).map((copy) => copy.section)).toEqual(filled.sections);
    const at = painted(area);
    expect(at({ x: 118, y: 50 })).toBe(false);
    expect(at({ x: 118, y: 40 })).toBe(true);
  });

  it("makes holes for a drawing hidden 2^30 times smaller, exact where it is", () => {
    const deep = 30;
    const unit = 2 ** -deep;
    // a filled triangle 12 units wide, at (80, 50) on the screen: far too small to be seen
    const hidden: PlacedStroke = {
      sections: [{ anchor: { x: fromNumber(-20), y: fromNumber(-10) }, zLevel: deep, points: [{ x: 0, y: 0, width: 1 }, { x: 12, y: 0, width: 1 }, { x: 6, y: 10, width: 1 }, { x: 0, y: 0, width: 1 }] }],
      ink: faint,
      fill: faint,
    };
    const editor = holesEditor([square(), hidden]);
    expect(click(editor, { x: 70, y: 40 })).toMatchObject({ exact: true, holes: { details: 1, points: 8 } });
    const area = editor.items[0] as Area;
    expect(area.copies?.[1]?.section.anchor).toBe(hidden.sections[0]?.anchor);
    // seen 2^30 times closer, around the triangle: the middle of the screen is its corner (0, 0)
    const close = createCamera({ center: { x: fromNumber(-20 + 6 * unit), y: fromNumber(-10 + 4 * unit) }, zLevel: deep });
    const at = painted(area, close);
    // its middle and its line: not painted; beside it: painted
    expect(at({ x: 100, y: 60 })).toBe(false);
    expect(at({ x: 100 - 6, y: 60 - 4 })).toBe(false);
    expect(at({ x: 100 + 20, y: 60 })).toBe(true);
    expect(at({ x: 100, y: 60 + 10 })).toBe(true);
  });

  it("makes a hole of the ink that a detail area holds", () => {
    const thick = stroke([[80, 60], [120, 60]], faint, 10);
    const made = bucketEditor([thick]);
    made.setBucketColour(0);
    made.setInk(faint);
    expect(click(made, { x: 100, y: 60 })).toMatchObject({ exact: true });
    const held = made.items[1] as Area;
    expect(held.copies?.[0]?.add).toBe(true);
    // the thick stroke and the area that holds its ink, details in a square
    const editor = holesEditor([square(), thick, held]);
    expect(click(editor, { x: 70, y: 40 })).toMatchObject({ exact: true, holes: { details: 2 } });
    const area = editor.items[0] as Area;
    // no hole at its contours, 2 pixels round the ink: its ink taken away, not added
    expect(area.contours).toHaveLength(1);
    expect(area.copies?.every((copy) => copy.add === undefined)).toBe(true);
    const at = painted(area);
    expect(at({ x: 100, y: 60 })).toBe(false);
    expect(at({ x: 100, y: 67 })).toBe(true);
  });
});

