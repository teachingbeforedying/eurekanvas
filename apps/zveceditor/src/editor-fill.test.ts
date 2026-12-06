import { describe, expect, it } from "vitest";
import { type Group, type Item, type PlacedStroke, type ScreenPoint, type Viewport, isGroup } from "@eurekanvas/engine";
import { DEFAULT_BRUSH_WIDTH, Editor, FILL_CLOSING_PIXELS } from "./editor";

// With the starting view, world point (x, y) is at screen (640 + x, 360 + y).
const viewport: Viewport = { width: 1280, height: 720 };
const yellow = { color: "#ffcc00", opacity: 0.7 };
const blue = { color: "#0000ff", opacity: 1 };

/** A stroke through `points`, drawn with the drawing key already held. */
function trace(editor: Editor, points: readonly (readonly [number, number])[]): void {
  const [first, ...rest] = points.map(([x, y]) => ({ x, y }));
  editor.pointerDown(first as ScreenPoint, "primary");
  for (const p of rest) editor.pointerMove(p);
  editor.pointerUp();
}

/** A stroke through `points`, as one object. */
function draw(editor: Editor, points: readonly (readonly [number, number])[]): Item {
  editor.setDrawKeyHeld(true);
  trace(editor, points);
  editor.setDrawKeyHeld(false);
  return editor.items[editor.items.length - 1] as Item;
}

/** A closed square, its top left corner at (x, y) on the screen. */
function square(x: number, y: number, side: number): (readonly [number, number])[] {
  return [[x, y], [x + side, y], [x + side, y + side], [x, y + side], [x, y]];
}

/** `².F.lmb` at `p`, the keys released afterwards. */
function fillAt(editor: Editor, p: ScreenPoint): ReturnType<Editor["takeFillReport"]> {
  editor.setDrawKeyHeld(true);
  editor.setMirrorKeyHeld(true);
  editor.pointerMove(p);
  editor.pointerDown(p, "primary");
  editor.pointerUp();
  editor.setMirrorKeyHeld(false);
  editor.setDrawKeyHeld(false);
  return editor.takeFillReport();
}

function fillOf(item: Item | undefined): PlacedStroke["fill"] {
  return (item as PlacedStroke).fill;
}

describe("the fill of a stroke (².F)", () => {
  it("fills the closed stroke around the pointer with the ink of the brush, as one action", () => {
    const editor = new Editor(viewport);
    draw(editor, square(100, 100, 200));
    editor.setInk(yellow);
    expect(fillAt(editor, { x: 200, y: 200 })).toEqual({ kind: "filled", ink: yellow });
    expect(editor.items).toHaveLength(1);
    expect(fillOf(editor.items[0])).toEqual(yellow);
    expect(editor.takeFillReport()).toBeNull(); // taken once
    editor.undo();
    expect(fillOf(editor.items[0])).toBeUndefined();
    expect(editor.items).toHaveLength(1);
  });

  it("does not draw a stroke, and the view does not zoom with the wheel", () => {
    const editor = new Editor(viewport);
    draw(editor, square(100, 100, 200));
    editor.setDrawKeyHeld(true);
    editor.setMirrorKeyHeld(true);
    expect(editor.isFilling).toBe(true);
    const camera = editor.camera;
    editor.wheel({ x: 200, y: 200 }, 100);
    editor.wheel({ x: 200, y: 200 }, -100);
    expect(editor.camera).toBe(camera);
    expect(editor.fillTool).toBe("stroke");
    editor.pointerDown({ x: 600, y: 600 }, "primary");
    editor.pointerMove({ x: 700, y: 650 });
    expect(editor.isDrawing).toBe(false);
    editor.pointerUp();
    expect(editor.items).toHaveLength(1);
    expect(editor.takeFillReport()).toEqual({ kind: "nothing" });
    // either key released: no longer the fill
    editor.setMirrorKeyHeld(false);
    expect(editor.isFilling).toBe(false);
    editor.setMirrorKeyHeld(true);
    editor.setDrawKeyHeld(false);
    expect(editor.isFilling).toBe(false);
    // F alone is not the fill: the wheel zooms
    editor.setMirrorKeyHeld(false);
    editor.setMirrorKeyHeld(true);
    expect(editor.isFilling).toBe(false);
    editor.wheel({ x: 200, y: 200 }, -100);
    expect(editor.camera).not.toBe(camera);
  });

  it("only fills a closed stroke, and says how far apart the ends of the others are", () => {
    const editor = new Editor(viewport);
    // a U: its ends 100 px apart, centre to centre
    draw(editor, [[100, 100], [100, 300], [200, 300], [200, 100]]);
    const report = fillAt(editor, { x: 150, y: 200 });
    expect(report?.kind).toBe("notClosed");
    expect(report?.kind === "notClosed" && report.gap).toBeCloseTo(100 - DEFAULT_BRUSH_WIDTH, 6);
    expect(fillOf(editor.items[0])).toBeUndefined();
    editor.undo(); // nothing was done: the stroke goes
    expect(editor.items).toHaveLength(0);
    // ends a little apart, within the tolerance
    draw(editor, [[100, 100], [300, 100], [300, 300], [100, 300], [100, 100 + FILL_CLOSING_PIXELS + DEFAULT_BRUSH_WIDTH - 0.5]]);
    expect(fillAt(editor, { x: 200, y: 200 })?.kind).toBe("filled");
    // and just past it
    draw(editor, [[400, 100], [600, 100], [600, 300], [400, 300], [400, 100 + FILL_CLOSING_PIXELS + DEFAULT_BRUSH_WIDTH + 0.5]]);
    expect(fillAt(editor, { x: 500, y: 200 })?.kind).toBe("notClosed");
  });

  it("does nothing out of every stroke", () => {
    const editor = new Editor(viewport);
    draw(editor, square(100, 100, 200));
    expect(fillAt(editor, { x: 500, y: 500 })).toEqual({ kind: "nothing" });
    expect(fillAt(new Editor(viewport), { x: 500, y: 500 })).toEqual({ kind: "nothing" });
  });

  it("fills the smallest stroke around the pointer, and the topmost of those as small", () => {
    const editor = new Editor(viewport);
    draw(editor, square(300, 300, 100)); // drawn first, smaller
    draw(editor, square(100, 100, 400).reverse()); // the other way round
    editor.setInk(yellow);
    fillAt(editor, { x: 350, y: 350 });
    expect(fillOf(editor.items[0])).toEqual(yellow);
    expect(fillOf(editor.items[1])).toBeUndefined();
    editor.setInk(blue);
    fillAt(editor, { x: 150, y: 150 });
    expect(fillOf(editor.items[1])).toEqual(blue);
    expect(fillOf(editor.items[0])).toEqual(yellow);
    // the same square twice: the one on top
    draw(editor, square(600, 100, 100));
    draw(editor, square(600, 100, 100));
    fillAt(editor, { x: 650, y: 150 });
    expect(fillOf(editor.items[2])).toBeUndefined();
    expect(fillOf(editor.items[3])).toEqual(blue);
  });

  it("fills a closed stroke drawn on several levels, all its sections together", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 100, y: 100 }, "primary");
    editor.pointerMove({ x: 300, y: 100 });
    editor.wheel({ x: 300, y: 100 }, -100); // a notch in and a notch out at the same place: the view comes back
    editor.wheel({ x: 300, y: 100 }, 100);
    for (const [x, y] of [[300, 300], [100, 300], [100, 100]] as const) editor.pointerMove({ x, y });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    expect((editor.items[0] as PlacedStroke).sections.length).toBeGreaterThan(1);
    expect(fillAt(editor, { x: 200, y: 250 })?.kind).toBe("filled");
  });

  it("measures each stroke with the segment that closes it", () => {
    const editor = new Editor(viewport);
    // an open triangle, its ends far apart: 40 000 px² closed, 30 000 without the closing segment
    draw(editor, [[100, 100], [500, 100], [500, 300]]);
    // a closed square of 36 100 px², in it at the pointer: the smaller
    draw(editor, square(300, 110, 190));
    expect(fillAt(editor, { x: 450, y: 150 })?.kind).toBe("filled");
    expect(fillOf(editor.items[1])).toBeDefined();
  });

  it("replaces the fill, empties it with a transparent brush, and makes no action when nothing changes", () => {
    const editor = new Editor(viewport);
    draw(editor, square(100, 100, 200));
    editor.setInk(yellow);
    fillAt(editor, { x: 200, y: 200 });
    editor.setInk(blue);
    fillAt(editor, { x: 200, y: 200 });
    expect(fillOf(editor.items[0])).toEqual(blue);
    expect(fillAt(editor, { x: 200, y: 200 })).toEqual({ kind: "filled", ink: blue });
    editor.undo(); // the second fill: the first one comes back
    expect(fillOf(editor.items[0])).toEqual(yellow);
    editor.setInk({ color: "#ff0000", opacity: 0 });
    expect(fillAt(editor, { x: 200, y: 200 })).toEqual({ kind: "emptied" });
    expect(editor.items[0]).not.toHaveProperty("fill");
    expect(fillAt(editor, { x: 200, y: 200 })).toEqual({ kind: "emptied" });
    editor.undo();
    expect(fillOf(editor.items[0])).toEqual(yellow);
  });

  it("fills a stroke inside a group without breaking it", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    // a first stroke on two levels: the wheel zooms while it is drawn, and back
    editor.pointerDown({ x: 100, y: 500 }, "primary");
    editor.pointerMove({ x: 150, y: 500 });
    editor.wheel({ x: 150, y: 500 }, -100);
    editor.pointerMove({ x: 200, y: 500 });
    editor.wheel({ x: 200, y: 500 }, 100);
    editor.pointerMove({ x: 250, y: 500 });
    editor.pointerUp();
    trace(editor, square(100, 100, 100));
    trace(editor, square(300, 100, 100));
    editor.setDrawKeyHeld(false);
    expect(editor.items).toHaveLength(1);
    const before = editor.items[0] as Group;
    editor.setInk(yellow);
    fillAt(editor, { x: 350, y: 150 });
    const group = editor.items[0] as Group;
    expect((before.items[0] as PlacedStroke).sections.length).toBeGreaterThan(1);
    expect(isGroup(group)).toBe(true);
    expect(group.items).toHaveLength(3);
    expect(group.items[0]).toBe(before.items[0]);
    expect(group.items[1]).toBe(before.items[1]);
    expect(fillOf(group.items[2])).toEqual(yellow);
    expect({ ...(group.items[2] as PlacedStroke), fill: undefined }).toEqual({ ...(before.items[2] as PlacedStroke), fill: undefined });
  });

  it("in the middle of a hold, makes an object of the strokes drawn so far, as any other action", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    trace(editor, square(100, 100, 100));
    trace(editor, square(300, 100, 100));
    editor.setInk(yellow);
    editor.setMirrorKeyHeld(true);
    editor.pointerMove({ x: 150, y: 150 });
    editor.pointerDown({ x: 150, y: 150 }, "primary");
    editor.pointerUp();
    editor.setMirrorKeyHeld(false);
    trace(editor, square(500, 100, 100));
    editor.setDrawKeyHeld(false);
    expect(editor.items).toHaveLength(2);
    const group = editor.items[0] as Group;
    expect(group.items).toHaveLength(2);
    expect(fillOf(group.items[0])).toEqual(yellow);
    expect(isGroup(editor.items[1] as Item)).toBe(false);
    editor.undo(); // the last stroke
    editor.undo(); // the fill
    expect(fillOf((editor.items[0] as Group).items[0])).toBeUndefined();
  });

  it("keeps what was selected selected", () => {
    const editor = new Editor(viewport);
    draw(editor, square(100, 100, 200));
    editor.selectAll();
    fillAt(editor, { x: 200, y: 200 });
    expect([...editor.selection]).toEqual([editor.items[0]]);
  });

  it("pauses the stroke being drawn when F comes during it (².lmb.F), as before", () => {
    const editor = new Editor(viewport);
    draw(editor, square(100, 100, 200));
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 200, y: 200 }, "primary");
    editor.setMirrorKeyHeld(true);
    expect(editor.isFilling).toBe(false);
    editor.pointerMove({ x: 250, y: 250 });
    editor.setMirrorKeyHeld(false);
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    expect(editor.items).toHaveLength(2);
    expect(fillOf(editor.items[0])).toBeUndefined();
  });

  it("is previewed while ².F is held: what would be filled, in the ink of the brush at half its opacity", () => {
    const editor = new Editor(viewport);
    draw(editor, square(100, 100, 200));
    draw(editor, [[400, 100], [400, 300], [500, 300], [500, 100]]); // not closed
    editor.setInk(yellow);
    editor.pointerMove({ x: 200, y: 200 });
    editor.setDrawKeyHeld(true);
    expect(editor.scene.fillPreview).toBeNull(); // not without F
    editor.setMirrorKeyHeld(true);
    const preview = editor.scene.fillPreview;
    expect(preview?.ink).toEqual({ color: yellow.color, opacity: yellow.opacity / 2 });
    const xs = (preview?.commands ?? []).flatMap((command) => ("x" in command ? [command.x] : []));
    expect(Math.min(...xs)).toBeCloseTo(100, 6);
    expect(Math.max(...xs)).toBeCloseTo(300, 6);
    editor.pointerMove({ x: 450, y: 200 });
    expect(editor.scene.fillPreview).toBeNull(); // not closed
    editor.pointerMove({ x: 700, y: 500 });
    expect(editor.scene.fillPreview).toBeNull(); // nothing around
    editor.pointerMove({ x: 200, y: 200 });
    editor.setInk({ color: "#ff0000", opacity: 0 });
    expect(editor.scene.fillPreview).toBeNull(); // a transparent brush empties: nothing to show
    editor.setInk(yellow);
    editor.pointerLeft();
    expect(editor.scene.fillPreview).toBeNull();
  });
});

describe("the inside of a filled stroke, in the editor", () => {
  it("is taken by a click, by the pipette, and by Space + Ctrl+A, as ink", () => {
    const editor = new Editor(viewport);
    draw(editor, square(100, 100, 200));
    // not filled: a click inside takes nothing
    editor.pointerMove({ x: 200, y: 200 });
    editor.pointerDown({ x: 200, y: 200 }, "primary");
    editor.pointerUp();
    expect(editor.selection.size).toBe(0);
    editor.setInk(yellow);
    fillAt(editor, { x: 200, y: 200 });
    editor.pointerMove({ x: 200, y: 200 });
    editor.pointerDown({ x: 200, y: 200 }, "primary");
    editor.pointerUp();
    expect([...editor.selection]).toEqual([editor.items[0]]);
    editor.cancel();
    editor.setGeneralInk(blue);
    expect(editor.pickInk()).toBe("general");
    expect(editor.generalInk).toEqual(yellow);
    expect(editor.selectOnScreen().count).toBe(1);
  });
});
