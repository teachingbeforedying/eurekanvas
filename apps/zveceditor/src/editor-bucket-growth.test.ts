import { describe, expect, it } from "vitest";
import {
  type Area,
  type Camera,
  type Scene,
  type Item,
  type PlacedStroke,
  type ScreenPoint,
  type Viewport,
  createCamera,
  fromNumber,
  insideDrawnFill,
  isArea,
  placedSections,
  selectDrawableFills,
} from "@eurekanvas/engine";
import { growTile } from "./bucket-tile";
import { inLine, rendered } from "./bucket-testing";
import { Editor, type FillReport } from "./editor";

// With the starting view, world point (x, y) is at screen (120 + x, 100 + y); a tile has a core of 144 × 104 pixels.
const viewport: Viewport = { width: 240, height: 200 };
const yellow = { color: "#ffcc00", opacity: 1 };
const black = { color: "#000000", opacity: 1 };

/** A stroke through world points, `width` thick. */
function stroke(points: readonly (readonly [number, number])[], ink = black, width = 4): PlacedStroke {
  const [x0, y0] = points[0] as readonly [number, number];
  return {
    sections: [{ anchor: { x: fromNumber(x0), y: fromNumber(y0) }, zLevel: 0, points: points.map(([x, y]) => ({ x: x - x0, y: y - y0, width })) }],
    ink,
  };
}

/** A frame of world points from (x0, y0) to (x1, y1), drawn as a closed stroke. */
const frame = (x0: number, y0: number, x1: number, y1: number, width = 4): PlacedStroke =>
  stroke(
    [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [x0, y0],
    ],
    black,
    width,
  );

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

function click(editor: Editor, p: ScreenPoint): FillReport | null {
  editor.pointerMove(p);
  editor.pointerDown(p, "primary");
  editor.pointerUp();
  return editor.takeFillReport();
}

/** Grows the zone of the bucket to its end, or for `tiles` tiles (at most 400); its last report. */
function grow(editor: Editor, tiles = 400): FillReport | null {
  let report: FillReport | null = null;
  for (let n = 0; n < tiles; n++) {
    const job = editor.growthJob();
    if (job === null) break;
    report = editor.growthResult(growTile(job)) ?? report;
  }
  return report;
}

/** The area of the bucket in a drawing. */
const areaIn = (items: readonly Item[]): Area => items.find(isArea) as Area;

/** Whether an area is painted at a screen point of the view `camera`. */
function painted(area: Item, camera: Camera = createCamera()): (p: ScreenPoint) => boolean {
  const [fill] = selectDrawableFills(placedSections(area), camera, viewport);
  return (p) => insideDrawnFill(fill?.commands ?? [], fill?.copies, camera, viewport, p);
}

/** The view of the world point (x, y) in the middle of the screen, `zLevel` levels closer. */
const lookingAt = (x: number, y: number, zLevel = 0): Camera => createCamera({ center: { x: fromNumber(x), y: fromNumber(y) }, zLevel });

describe("the bucket beyond the screen", () => {
  it("grows tile after tile to the whole zone, exactly, as one action", () => {
    const border = frame(-400, -300, 400, 300);
    const editor = bucketEditor([border]);
    const first = click(editor, { x: 120, y: 100 });
    expect(first).toMatchObject({ kind: "bucket", cut: true, exact: true });
    expect(editor.growing).toBe(true);
    const report = grow(editor);
    expect(editor.growing).toBe(false);
    expect(report).toMatchObject({ kind: "bucket", cut: false, exact: true, grown: { pixelTiles: 0, beyond: false, stopped: false } });
    expect((report as Extract<FillReport, { kind: "bucket" }>).grown?.tiles).toBeGreaterThan(30);
    const area = areaIn(editor.items);
    // one contour, along the middle of the frame, taking its ink away
    expect(area.contours).toHaveLength(1);
    expect(area.copies?.length).toBeGreaterThan(0);
    // everywhere along the frame, seen close: painted inside its ink, not in it, not outside
    for (const [x, y] of [[-400, -300], [400, 300], [0, -300], [-400, 17], [155, 300], [400, -123]] as const) {
      const at = painted(area, lookingAt(x, y));
      const line = [[-400, -300], [400, -300], [400, 300], [-400, 300], [-400, -300]].map(([u, v]) => ({ x: (u as number) - x + 120, y: (v as number) - y + 100 }));
      let wrong = 0;
      for (let v = 0; v < viewport.height; v += 1.5) {
        for (let u = 0; u < viewport.width; u += 1.5) {
          const [wx, wy] = [u - 120 + x, v - 100 + y];
          const inside = wx > -400 && wx < 400 && wy > -300 && wy < 300;
          const ink = inLine(line, line.map(() => 2), { x: u, y: v });
          if (at({ x: u, y: v }) !== (inside && !ink)) wrong += 1;
        }
      }
      expect(wrong, `${x} ${y}`).toBe(0);
    }
    // the seams of the tiles: nothing left out between them
    const middle = painted(area);
    for (let v = 0; v < viewport.height; v += 0.25) for (const u of [48, 192]) expect(middle({ x: u, y: v })).toBe(true);
    // one action: Ctrl+Z takes it all away
    editor.undo();
    expect(editor.items).toEqual([border]);
  });

  it("stops at Escape, keeping what it found", () => {
    const editor = bucketEditor([frame(-400, -300, 400, 300)]);
    click(editor, { x: 120, y: 100 });
    grow(editor, 12);
    expect(editor.growing).toBe(true);
    const tiles = editor.grownTiles;
    editor.cancel();
    expect(editor.growing).toBe(false);
    expect(editor.takeFillReport()).toMatchObject({ kind: "bucket", cut: true, grown: { tiles, stopped: true } });
    expect(editor.growthJob()).toBeNull();
    const area = areaIn(editor.items);
    expect(painted(area)({ x: 120, y: 100 })).toBe(true);
    // not as far as the frame yet
    expect(painted(area, lookingAt(390, 290))({ x: 120, y: 100 })).toBe(false);
  });

  it("keeps the area of the screen until the tiles around the click are found", () => {
    const editor = bucketEditor([frame(-400, -300, 400, 300)]);
    click(editor, { x: 120, y: 100 });
    // the tile of the click alone has its core: the margins of the screen not yet
    grow(editor, 1);
    expect(painted(areaIn(editor.items))({ x: 3, y: 3 })).toBe(true);
    grow(editor, 8);
    expect(painted(areaIn(editor.items))({ x: 3, y: 3 })).toBe(true);
  });

  it("forgets a tile of a zone that grew before", () => {
    const editor = bucketEditor([frame(-400, -300, 400, 300)]);
    click(editor, { x: 120, y: 100 });
    const old = editor.growthJob() as NonNullable<ReturnType<Editor["growthJob"]>>;
    editor.cancel();
    editor.takeFillReport();
    // another zone (the yellow one), while a tile of the first one is still being found
    expect(click(editor, { x: 60, y: 60 })).toMatchObject({ kind: "bucket", cut: true });
    expect(editor.growing).toBe(true);
    expect(editor.growthJob()).not.toBeNull();
    expect(editor.growthResult(growTile(old))).toBeNull();
    expect(editor.grownTiles).toBe(0);
  });

  it("stops at Ctrl+Z, the area taken away", () => {
    const border = frame(-400, -300, 400, 300);
    const editor = bucketEditor([border]);
    click(editor, { x: 120, y: 100 });
    const job = editor.growthJob();
    editor.undo();
    expect(editor.items).toEqual([border]);
    expect(editor.growthResult(growTile(job as NonNullable<typeof job>))).toBeNull();
    expect(editor.growing).toBe(false);
    expect(editor.items).toEqual([border]);
  });

  it("goes on while the view moves", () => {
    const editor = bucketEditor([frame(-400, -300, 400, 300)]);
    click(editor, { x: 120, y: 100 });
    grow(editor, 5);
    editor.setMirrorKeyHeld(false);
    editor.setDrawKeyHeld(false);
    editor.wheel({ x: 30, y: 40 }, -100);
    editor.pointerDown({ x: 100, y: 100 }, "secondary");
    editor.pointerMove({ x: 160, y: 130 });
    editor.pointerUp();
    const report = grow(editor);
    expect(report).toMatchObject({ exact: true, grown: { stopped: false, pixelTiles: 0 } });
    expect(painted(areaIn(editor.items), lookingAt(395, 295))({ x: 120, y: 100 })).toBe(true);
  });

  it("stops when the drawing changes, keeping the area as it is", () => {
    const border = frame(-400, -300, 400, 300);
    const editor = bucketEditor([border]);
    click(editor, { x: 120, y: 100 });
    grow(editor, 3);
    const items = editor.items;
    editor.setMirrorKeyHeld(false);
    editor.pointerDown({ x: 20, y: 20 }, "primary");
    editor.pointerMove({ x: 40, y: 30 });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    expect(editor.items.length).toBeGreaterThan(items.length);
    expect(editor.growthJob()).toBeNull();
    expect(editor.growing).toBe(false);
    expect(editor.items.find(isArea)).toBe(items.find(isArea));
  });

  it("goes round what is in the zone off the screen, and makes holes for it with holes", () => {
    const dot = stroke([[300, 200]], { color: "#ffb0c0", opacity: 1 }, 30);
    const items = [frame(-400, -300, 400, 300), dot];
    const editor = bucketEditor(items);
    editor.setBucketColour(0.6);
    editor.wheel({ x: 0, y: 0 }, 100);
    expect(editor.fillTool).toBe("holes");
    click(editor, { x: 120, y: 100 });
    expect(grow(editor)).toMatchObject({ exact: true, grown: { stopped: false } });
    const area = areaIn(editor.items);
    const at = painted(area, lookingAt(300, 200));
    expect(at({ x: 120, y: 100 })).toBe(false);
    expect(at({ x: 120 + 20, y: 100 })).toBe(true);
    // the bucket alone goes under it
    const plain = bucketEditor(items);
    plain.setBucketColour(0.6);
    click(plain, { x: 120, y: 100 });
    grow(plain);
    expect(painted(areaIn(plain.items), lookingAt(300, 200))({ x: 120, y: 100 })).toBe(true);
  });

  it("says how many tiles go along the pixels, where the shapes do not explain them", () => {
    const editor = bucketEditor([frame(-400, -300, 400, 300)]);
    // a black square that no object draws, off the screen
    editor.setPixelSource((scene: Scene) => {
      const raster = rendered(scene);
      const [dx, dy] = [Number(scene.camera.center.x.n) / 2 ** scene.camera.center.x.e, Number(scene.camera.center.y.n) / 2 ** scene.camera.center.y.e];
      for (let y = 0; y < raster.height; y++) {
        for (let x = 0; x < raster.width; x++) {
          const [wx, wy] = [x + 0.5 - 120 + dx, y + 0.5 - 100 + dy];
          if (wx > 250 && wx < 270 && wy > -20 && wy < 0) raster.data.set([0, 0, 0, 255], (y * raster.width + x) * 4);
        }
      }
      return raster;
    });
    click(editor, { x: 120, y: 100 });
    const report = grow(editor);
    expect(report).toMatchObject({ exact: false, grown: { stopped: false } });
    const { grown } = report as Extract<FillReport, { kind: "bucket" }>;
    expect(grown?.pixelTiles).toBeGreaterThanOrEqual(1);
    expect(grown?.pixelTiles).toBeLessThan(grown?.tiles ?? 0);
  });

  it("does not go out of the drawing: it says it would be infinite", () => {
    // a frame open on its right
    const open = stroke([[400, -300], [-400, -300], [-400, 300], [400, 300]]);
    const editor = bucketEditor([open]);
    click(editor, { x: 120, y: 100 });
    const report = grow(editor);
    expect(report).toMatchObject({ cut: true, grown: { beyond: true, stopped: false } });
  });
});
