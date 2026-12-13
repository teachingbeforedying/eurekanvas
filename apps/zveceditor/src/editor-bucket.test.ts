import { describe, expect, it } from "vitest";
import {
  type Area,
  type AreaPoint,
  type Camera,
  type Scene,
  type ScreenPoint,
  type Viewport,
  add,
  createCamera,
  fromNumber,
  isArea,
  shift,
  worldToScreen,
} from "@eurekanvas/engine";
import type { Raster } from "./bucket";
import { Editor } from "./editor";

const viewport: Viewport = { width: 200, height: 120 };
const yellow = { color: "#ffcc00", opacity: 0.7 };

/**
 * A pixel source that shows, whatever the drawing, a white screen with a black square outline from (40, 30) to (99, 89)
 * on it, 2 pixels thick, and keeps the scenes it was given. `gap`: a hole of that width in its top side.
 */
function source(gap = 0, shift: (scene: Scene) => number = () => 0): { readonly scenes: Scene[]; readonly pixels: (scene: Scene) => Raster } {
  const scenes: Scene[] = [];
  const pixels = (scene: Scene): Raster => {
    scenes.push(scene);
    const { width, height } = scene.viewport;
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    const by = shift(scene);
    for (let y = 30; y < 90; y++) {
      for (let x = 40; x < 100; x++) {
        const edge = x < 42 || x > 97 || y < 32 || y > 87;
        const hole = y < 32 && x >= 70 - gap / 2 && x < 70 + gap / 2;
        if (edge && !hole) data.set([0, 0, 0, 255], (y * width + x + by) * 4);
      }
    }
    return { width, height, data, scale: 1 };
  };
  return { scenes, pixels };
}

/** An editor with this pixel source, the brush yellow, its bucket chosen: `².F`, then the wheel. */
function bucketEditor(pixels: (scene: Scene) => Raster, camera?: Camera): Editor {
  const editor = new Editor(viewport);
  if (camera !== undefined) editor.restore({ items: [], view: camera });
  editor.setPixelSource(pixels);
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

/** Where a point of an area is on the screen. */
function onScreen(editor: Editor, area: Area, p: { x: number; y: number }): ScreenPoint {
  const world = { x: add(area.anchor.x, shift(fromNumber(p.x), -area.zLevel)), y: add(area.anchor.y, shift(fromNumber(p.y), -area.zLevel)) };
  return worldToScreen(editor.camera, editor.viewport, world);
}

describe("the bucket (².F, the second fill tool)", () => {
  it("is chosen by the wheel, after the stroke, before the bucket with holes, and back", () => {
    const editor = bucketEditor(source().pixels);
    expect(editor.fillTool).toBe("bucket");
    editor.wheel({ x: 0, y: 0 }, 100);
    expect(editor.fillTool).toBe("holes");
    editor.wheel({ x: 0, y: 0 }, 100);
    expect(editor.fillTool).toBe("stroke");
    editor.wheel({ x: 0, y: 0 }, -100);
    expect(editor.fillTool).toBe("holes");
    editor.wheel({ x: 0, y: 0 }, -100);
    expect(editor.fillTool).toBe("bucket");
  });

  it("makes an area of the zone around the pointer, in the ink of the brush, as one action", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 10, y: 10 }, "primary");
    editor.pointerMove({ x: 20, y: 15 });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    editor.setPixelSource(source().pixels);
    editor.setInk(yellow);
    editor.setDrawKeyHeld(true);
    editor.setMirrorKeyHeld(true);
    editor.wheel({ x: 0, y: 0 }, 100);
    // no stroke draws the square that the pixels show: its edge goes along the pixels
    expect(click(editor, { x: 70, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: false });
    expect(editor.items).toHaveLength(2);
    // nothing gives it its colour but the page: under the whole drawing
    const area = editor.items[0] as Area;
    expect(isArea(area)).toBe(true);
    expect(area.fill).toEqual(yellow);
    expect(area.contours).toHaveLength(1);
    // the inside of the outline, from 42 to 97 (56 pixels), its corners cut by half a pixel
    const xs = (area.contours[0] as readonly AreaPoint[]).map((p) => onScreen(editor, area, p).x);
    expect(Math.min(...xs)).toBeCloseTo(42, 9);
    expect(Math.max(...xs)).toBeCloseTo(98, 9);
    editor.undo();
    expect(editor.items).toHaveLength(1);
  });

  it("puts the area where the zone is seen, in a view zoomed, turned and mirrored, deep", () => {
    const deep = createCamera({ center: { x: shift(fromNumber(3), -200), y: fromNumber(-7) }, zLevel: 200, factor: 1.5, angle: 30, mirror: true });
    const editor = bucketEditor(source().pixels, deep);
    expect(click(editor, { x: 70, y: 60 })?.kind).toBe("bucket");
    const area = editor.items[0] as Area;
    expect(area.zLevel).toBe(200);
    for (const p of area.contours[0] as readonly AreaPoint[]) {
      const seen = onScreen(editor, area, p);
      // on the middles of the edges of the pixels inside the outline
      expect(seen.x).toBeGreaterThan(41.9);
      expect(seen.x).toBeLessThan(98.1);
      expect(seen.y).toBeGreaterThan(31.9);
      expect(seen.y).toBeLessThan(88.1);
      expect(Math.min(seen.x - 42, 98 - seen.x, seen.y - 32, 88 - seen.y)).toBeLessThan(0.5 + 1e-9);
    }
  });

  it("says when the zone reaches the edge of the screen", () => {
    const editor = bucketEditor(source().pixels);
    expect(click(editor, { x: 5, y: 5 })).toEqual({ kind: "bucket", ink: yellow, cut: true, exact: false });
    // the outside, with the outline and its inside as a hole
    expect((editor.items[0] as Area).contours).toHaveLength(2);
  });

  it("makes nothing with a transparent brush, or without pixels", () => {
    const editor = bucketEditor(source().pixels);
    editor.setInk({ color: "#ffcc00", opacity: 0 });
    expect(click(editor, { x: 70, y: 60 })).toEqual({ kind: "transparent" });
    expect(editor.fillPreview).toBeNull();
    editor.setInk(yellow);
    editor.setPixelSource(null);
    expect(click(editor, { x: 70, y: 60 })).toEqual({ kind: "nothing" });
    expect(editor.fillPreview).toBeNull();
    expect(editor.items).toHaveLength(0);
  });

  it("shows the zone as a preview, in the ink of the brush at half its opacity", () => {
    const editor = bucketEditor(source().pixels);
    editor.pointerMove({ x: 70, y: 60 });
    const preview = editor.scene.fillPreview;
    expect(preview?.ink).toEqual({ color: "#ffcc00", opacity: 0.35 });
    const commands = preview?.commands ?? [];
    expect(commands[0]?.type).toBe("M");
    expect(commands[commands.length - 1]?.type).toBe("Z");
    expect(commands.filter((c) => c.type === "M")).toHaveLength(1);
    // the stroke tool again: no zone
    editor.wheel({ x: 0, y: 0 }, -100);
    expect(editor.fillPreview).toBeNull();
  });

  it("asks for the pixels of the drawing alone, again only when they change", () => {
    const { scenes, pixels } = source();
    const editor = bucketEditor(pixels);
    editor.pointerMove({ x: 70, y: 60 });
    void editor.scene;
    editor.pointerMove({ x: 75, y: 62 });
    void editor.scene;
    editor.pointerMove({ x: 5, y: 5 });
    void editor.scene;
    expect(scenes).toHaveLength(1);
    const scene = scenes[0] as Scene;
    expect(scene.selectedSections).toBeUndefined();
    expect(scene.brush).toBeUndefined();
    expect(scene.fillPreview).toBeUndefined();
    expect(scene.camera).toBe(editor.camera);
    // the view moved: the pixels again
    editor.turnView(90);
    void editor.scene;
    expect(scenes).toHaveLength(2);
    // the drawing changed: again
    click(editor, { x: 70, y: 60 });
    void editor.scene;
    expect(scenes).toHaveLength(3);
  });

  it("finds the zone again when the pointer leaves it, the pixels change, or their source", () => {
    const left = (editor: Editor): number => Math.min(...(editor.fillPreview?.commands ?? []).map((c) => ("x" in c ? c.x : Infinity)));
    // shifted 10 pixels right when the view is turned
    const editor = bucketEditor(source(0, (scene) => (scene.camera.angle === 0 ? 0 : 10)).pixels);
    editor.pointerMove({ x: 70, y: 60 });
    expect(left(editor)).toBeCloseTo(42, 9);
    editor.pointerMove({ x: 5, y: 5 });
    expect(left(editor)).toBeCloseTo(0, 9);
    editor.pointerMove({ x: 70, y: 60 });
    expect(left(editor)).toBeCloseTo(42, 9);
    editor.turnView(90);
    expect(left(editor)).toBeCloseTo(52, 9);
    editor.setPixelSource(source(0, () => 20).pixels);
    expect(left(editor)).toBeCloseTo(62, 9);
  });

  it("makes the strokes drawn in the same hold their object first, as any action in the middle of a hold", () => {
    const editor = new Editor(viewport);
    editor.setPixelSource(source().pixels);
    editor.setInk(yellow);
    editor.setDrawKeyHeld(true);
    for (const y of [10, 20]) {
      editor.pointerDown({ x: 120, y }, "primary");
      editor.pointerMove({ x: 150, y });
      editor.pointerUp();
    }
    editor.setMirrorKeyHeld(true);
    editor.wheel({ x: 0, y: 0 }, 100);
    expect(click(editor, { x: 70, y: 60 })?.kind).toBe("bucket");
    editor.setMirrorKeyHeld(false);
    editor.setDrawKeyHeld(false);
    expect(editor.items).toHaveLength(2);
    expect(isArea(editor.items[0] as Area)).toBe(true);
    expect((editor.items[1] as { items: unknown[] }).items).toHaveLength(2);
  });

  it("closes the gaps about as wide as its width, set by ².F.B.scroll, between 0 and 32 pixels", () => {
    const editor = bucketEditor(source(6).pixels);
    expect(editor.bucketGap).toBe(4);
    const brush = editor.brushWidth;
    editor.setWidthKeyHeld(true);
    editor.wheel({ x: 0, y: 0 }, -100);
    expect(editor.bucketGap).toBe(3);
    for (let i = 0; i < 40; i++) editor.wheel({ x: 0, y: 0 }, 100);
    expect(editor.bucketGap).toBe(32);
    for (let i = 0; i < 26; i++) editor.wheel({ x: 0, y: 0 }, -100);
    expect(editor.bucketGap).toBe(6);
    editor.setWidthKeyHeld(false);
    expect(editor.brushWidth).toBe(brush);
    expect(editor.fillTool).toBe("bucket");
    expect(click(editor, { x: 70, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: false });
    // measured from the middles of the pixels, a width that is odd closes one more pixel: 5 closes 6, 4 does not (the
    // area undone each time: the pixels drawn here do not show it)
    editor.undo();
    editor.setBucketGap(5);
    expect(click(editor, { x: 70, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: false, exact: false });
    editor.undo();
    editor.setBucketGap(4);
    expect(click(editor, { x: 70, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: true, exact: false });
    editor.setBucketGap(-3);
    expect(editor.bucketGap).toBe(0);
    editor.setBucketGap(2.6);
    expect(editor.bucketGap).toBe(3);
  });

  it("takes in colours as far as its tolerance, set by ².F.C.scroll, by 5 % from 0 to 100 %", () => {
    const editor = bucketEditor(source().pixels);
    const ink = editor.ink;
    expect(editor.bucketColour).toBe(0.1);
    editor.setInkKeyHeld("color", true);
    editor.wheel({ x: 0, y: 0 }, 100);
    expect(editor.bucketColour).toBe(0.15);
    for (let i = 0; i < 30; i++) editor.wheel({ x: 0, y: 0 }, 100);
    expect(editor.bucketColour).toBe(1);
    for (let i = 0; i < 30; i++) editor.wheel({ x: 0, y: 0 }, -100);
    expect(editor.bucketColour).toBe(0);
    editor.setInkKeyHeld("color", false);
    expect(editor.ink).toBe(ink);
    editor.setBucketColour(0.33);
    expect(editor.bucketColour).toBe(0.35);
    // everything is close enough: the whole screen, with nothing in it to explain, so exact
    editor.setBucketColour(1);
    expect(click(editor, { x: 70, y: 60 })).toEqual({ kind: "bucket", ink: yellow, cut: true, exact: true });
    // the screen: around the middle of the view, in its units
    const contours = (editor.items[0] as Area).contours;
    expect(contours).toHaveLength(1);
    const corners = (contours[0] as readonly AreaPoint[]).map(({ x, y }) => `${x.toFixed(6)} ${y.toFixed(6)}`).sort();
    const expected = [[-100, -60], [100, -60], [100, 60], [-100, 60]];
    expect(corners).toEqual(expected.map(([x, y]) => `${(x as number).toFixed(6)} ${(y as number).toFixed(6)}`).sort());
  });
});
