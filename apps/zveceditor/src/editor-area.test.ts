import { describe, expect, it } from "vitest";
import { type Area, type Item, type Viewport, createCamera, drawingFromJSON, drawingToJSON, fromNumber, isArea } from "@eurekanvas/engine";
import { Editor } from "./editor";

// With the starting view, world point (x, y) is at screen (640 + x, 360 + y).
const viewport: Viewport = { width: 1280, height: 720 };
const yellow = { color: "#ffcc00", opacity: 0.7 };
const blue = { color: "#0000ff", opacity: 1 };

/** A square from (0, 0) to (100, 100) in the world, with a hole from (40, 40) to (60, 60). */
const framed = (): Area => ({
  anchor: { x: fromNumber(0), y: fromNumber(0) },
  zLevel: 0,
  contours: [
    [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
    [{ x: 40, y: 40 }, { x: 60, y: 40 }, { x: 60, y: 60 }, { x: 40, y: 60 }],
  ],
  fill: yellow,
});

function withArea(): Editor {
  const editor = new Editor(viewport);
  editor.addDrawing({ items: [framed()], view: createCamera() });
  editor.cancel();
  return editor;
}

function click(editor: Editor, x: number, y: number): void {
  editor.pointerMove({ x, y });
  editor.pointerDown({ x, y }, "primary");
  editor.pointerUp();
}

describe("an area in the editor", () => {
  it("is selected by a click inside, not in its hole", () => {
    const editor = withArea();
    click(editor, 690, 410);
    expect(editor.selection.size).toBe(0);
    click(editor, 650, 370);
    expect([...editor.selection]).toEqual([editor.items[0]]);
  });

  it("moves, and takes the general ink as its fill", () => {
    const editor = withArea();
    click(editor, 650, 370);
    editor.moveSelection(10, 0);
    const moved = editor.items[0] as Area;
    expect(isArea(moved)).toBe(true);
    editor.pointerMove({ x: 650, y: 370 });
    editor.cancel();
    expect(editor.pointsAtObject({ x: 655, y: 370 })).toBe(true);
    expect(editor.pointsAtObject({ x: 645, y: 370 })).toBe(false);
    click(editor, 655, 370);
    // C + wheel out of the drawing mode: the selection takes the general ink
    editor.setInkKeyHeld("color", true);
    editor.wheel({ x: 650, y: 370 }, 100);
    editor.setInkKeyHeld("color", false);
    // its colour, and its own opacity, as for a stroke
    expect((editor.items[0] as Area).fill).toEqual({ color: editor.generalInk.color, opacity: yellow.opacity });
    expect((editor.items[0] as Area).contours).toBe(moved.contours);
  });

  it("is filled again by ².F, and stays with a transparent brush", () => {
    const editor = withArea();
    editor.setInk(blue);
    const fillAt = (x: number, y: number) => {
      editor.setDrawKeyHeld(true);
      editor.setMirrorKeyHeld(true);
      click(editor, x, y);
      editor.setMirrorKeyHeld(false);
      editor.setDrawKeyHeld(false);
      return editor.takeFillReport();
    };
    expect(fillAt(650, 370)).toEqual({ kind: "filled", ink: blue });
    expect((editor.items[0] as Area).fill).toEqual(blue);
    expect(fillAt(690, 410)).toEqual({ kind: "nothing" }); // the hole
    editor.setInk({ color: "#ff0000", opacity: 0 });
    expect(fillAt(650, 370)).toEqual({ kind: "emptied" });
    expect(editor.items).toHaveLength(1);
    expect((editor.items[0] as Area).fill).toEqual({ color: "#ff0000", opacity: 0 });
    expect(fillAt(650, 370)).toEqual({ kind: "emptied" }); // again: nothing to do, no action
    editor.undo();
    expect((editor.items[0] as Area).fill).toEqual(blue);
  });

  it("keeps its tint through white, as a stroke does", () => {
    const editor = withArea();
    click(editor, 650, 370);
    const lightness = (notches: number) => {
      editor.setInkKeyHeld("lightness", true);
      for (let i = 0; i < Math.abs(notches); i++) editor.wheel({ x: 650, y: 370 }, 100 * Math.sign(notches));
      editor.setInkKeyHeld("lightness", false);
    };
    lightness(-10);
    expect((editor.items[0] as Area).fill.color).toBe("#ffffff");
    lightness(5);
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt((editor.items[0] as Area).fill.color.slice(i, i + 2), 16));
    expect(r === g && g === b).toBe(false); // a colour, not a grey
  });

  it("is copied and pasted, and kept in a file", () => {
    const editor = withArea();
    click(editor, 650, 370);
    const copy = editor.copySelection();
    expect(copy?.items).toEqual([framed()]);
    editor.pasteDrawing(drawingFromJSON(JSON.parse(JSON.stringify(drawingToJSON(copy as { items: readonly Item[]; view: ReturnType<typeof createCamera> })))));
    expect(editor.items).toHaveLength(2);
    expect(editor.items.every((item) => isArea(item))).toBe(true);
  });
});
