import { describe, expect, it } from "vitest";
import { type Item, type ScreenPoint, type Viewport, itemFrame, rectangleOnScreen } from "@eurekanvas/engine";
import { Editor, MIRROR_HANDLE_OFFSET, TURN_HANDLE_OFFSET } from "./editor";

// With the starting view, world point (x, y) is at screen (640 + x, 360 + y).
const viewport: Viewport = { width: 1280, height: 720 };

/** A straight stroke from (100, 100) to (300, 100) on the screen, 3 pixels thick, selected: its frame is 203 by 3 pixels around (200, 100). */
function selectedLine(): Editor {
  const editor = new Editor(viewport);
  editor.setDrawKeyHeld(true);
  editor.pointerDown({ x: 100, y: 100 }, "primary");
  editor.pointerMove({ x: 200, y: 100 });
  editor.pointerMove({ x: 300, y: 100 });
  editor.pointerUp();
  editor.setDrawKeyHeld(false);
  editor.selectAll();
  return editor;
}

function only(editor: Editor): Item {
  expect(editor.selection.size).toBe(1);
  return [...editor.selection][0] as Item;
}

/** The frame of an object as it is on the screen. */
function seen(editor: Editor, item: Item) {
  const frame = itemFrame(item);
  if (frame === null) throw new Error("a frame expected");
  return rectangleOnScreen(editor.camera, viewport, frame);
}

function expectPoints(actual: readonly ScreenPoint[] | undefined, expected: readonly (readonly [number, number])[]): void {
  expect(actual).toHaveLength(expected.length);
  expected.forEach(([x, y], i) => {
    expect(actual?.[i]?.x).toBeCloseTo(x, 6);
    expect(actual?.[i]?.y).toBeCloseTo(y, 6);
  });
}

// the frame is drawn 4 pixels away from the ink: its corners are 105.5 and 5.5 pixels from its center
const [W, H] = [101.5 + 4, 1.5 + 4];

describe("the marks of a held key around the selection", () => {
  it("are squares on the corners of the frame with S, as long as it is held", () => {
    const editor = selectedLine();
    expect(editor.scene.handles).toBeNull();
    editor.setCraneKeyHeld(true);
    const handles = editor.scene.handles;
    expect(handles?.kind).toBe("scale");
    expect(handles?.center.x).toBeCloseTo(200, 6);
    expect(handles?.center.y).toBeCloseTo(100, 6);
    expect(handles?.angle).toBe(0);
    expectPoints(handles?.at, [[200 + W, 100 - H], [200 + W, 100 + H], [200 - W, 100 + H], [200 - W, 100 - H]]);
    editor.setCraneKeyHeld(false);
    expect(editor.scene.handles).toBeNull();
  });

  it("are curved arrows past the corners with R, along the line from the center", () => {
    const editor = selectedLine();
    editor.setTurnKeyHeld(true);
    const handles = editor.scene.handles;
    expect(handles?.kind).toBe("turn");
    const corner = Math.hypot(W, H);
    const k = (corner + TURN_HANDLE_OFFSET) / corner;
    expectPoints(handles?.at, [[200 + W * k, 100 - H * k], [200 + W * k, 100 + H * k], [200 - W * k, 100 + H * k], [200 - W * k, 100 - H * k]]);
  });

  it("are double arrows past the middles of the sides with F: right, bottom, left, top", () => {
    const editor = selectedLine();
    editor.setMirrorKeyHeld(true);
    const handles = editor.scene.handles;
    expect(handles?.kind).toBe("mirror");
    const d = MIRROR_HANDLE_OFFSET;
    expectPoints(handles?.at, [[200 + W + d, 100], [200, 100 + H + d], [200 - W - d, 100], [200, 100 - H - d]]);
  });

  it("are those of R first, then of S, then of F, and none in the drawing mode or without a selection", () => {
    const editor = selectedLine();
    editor.setMirrorKeyHeld(true);
    editor.setCraneKeyHeld(true);
    expect(editor.scene.handles?.kind).toBe("scale");
    editor.setTurnKeyHeld(true);
    expect(editor.scene.handles?.kind).toBe("turn");
    editor.setDrawKeyHeld(true);
    expect(editor.scene.handles).toBeNull();
    editor.setDrawKeyHeld(false);
    editor.cancel(); // deselects
    expect(editor.scene.handles).toBeNull();
  });

  it("follow the frame of a turned object, and how it turns on the screen", () => {
    const editor = selectedLine();
    editor.turnSelection(90);
    editor.setCraneKeyHeld(true);
    const handles = editor.scene.handles;
    expect(handles?.angle).toBe(90);
    // the corners of a frame turned by a quarter turn: its width now goes down the screen
    expectPoints(handles?.at, [[200 + H, 100 + W], [200 - H, 100 + W], [200 - H, 100 - W], [200 + H, 100 - W]]);
  });
});

describe("scaling the selection with S and the primary button", () => {
  it("follows how far the pointer goes from the center of the frame, as one action", () => {
    const editor = selectedLine();
    const before = editor.items;
    const width = seen(editor, only(editor)).width;
    editor.setCraneKeyHeld(true);
    editor.pointerDown({ x: 300, y: 100 }, "primary"); // 100 pixels from the center
    expect(editor.selectionGesture).toBe("×1");
    editor.pointerMove({ x: 350, y: 100 });
    expect(only(editor).transform).toMatchObject({ zLevel: 0, factor: 1.5 });
    expect(editor.selectionGesture).toBe("×1.5");
    editor.pointerMove({ x: 200, y: 50 }); // 50 pixels away, the other way: the distance counts, not the direction
    expect(seen(editor, only(editor)).width).toBeCloseTo(width / 2, 6);
    expect(seen(editor, only(editor)).center.x).toBeCloseTo(200, 6);
    editor.pointerUp();
    expect(editor.selectionGesture).toBeNull();
    editor.setCraneKeyHeld(false);
    editor.undo();
    expect(editor.items).toBe(before);
  });

  it("goes by powers of 2 with Shift, the closest one", () => {
    const editor = selectedLine();
    editor.setCraneKeyHeld(true);
    editor.pointerDown({ x: 300, y: 100 }, "primary");
    editor.pointerMove({ x: 490, y: 100 }, 0, { shift: true }); // ×2.9: closer to 4 than to 2, as powers (2.83 between them)
    expect(only(editor).transform).toMatchObject({ zLevel: 2, factor: 1 });
    expect(editor.selectionGesture).toBe("×4");
    editor.pointerMove({ x: 270, y: 100 }, 0, { shift: true }); // ×0.7: closer to 0.5 than to 1
    expect(only(editor).transform).toMatchObject({ zLevel: -1, factor: 1 });
    const items = editor.items;
    editor.pointerMove({ x: 260, y: 100 }, 0, { shift: true }); // still ×0.5: nothing changes
    expect(editor.items).toBe(items);
    editor.pointerUp();
  });

  it("changes nothing with the pointer too close to the center", () => {
    const editor = selectedLine();
    const item = only(editor);
    editor.setCraneKeyHeld(true);
    editor.pointerDown({ x: 220, y: 100 }, "primary"); // 20 pixels from the center
    editor.pointerMove({ x: 260, y: 100 });
    expect(only(editor).transform).toMatchObject({ zLevel: 1, factor: 1.5 }); // ×3
    editor.pointerMove({ x: 203, y: 100 }); // too close: as it was
    expect(only(editor).transform).toMatchObject({ zLevel: 1, factor: 1.5 });
    editor.pointerUp();
    editor.undo();
    expect(editor.items[0]).toBe(item);
  });

  it("puts everything back with Escape, and is no action then", () => {
    const editor = selectedLine();
    const before = editor.items;
    const item = only(editor);
    editor.setCraneKeyHeld(true);
    editor.pointerDown({ x: 300, y: 100 }, "primary");
    editor.pointerMove({ x: 400, y: 100 });
    expect(editor.deleteSelection()).toBe(0); // nothing else changes the objects meanwhile
    editor.cancel();
    expect(editor.items).toBe(before);
    expect(only(editor)).toBe(item);
    editor.pointerMove({ x: 500, y: 100 }); // the gesture is over
    editor.pointerUp();
    expect(editor.items).toBe(before);
  });

  it("is no action when the scale did not change, and does nothing without a selection, not even select", () => {
    const editor = selectedLine();
    const before = editor.items;
    editor.setCraneKeyHeld(true);
    editor.pointerDown({ x: 300, y: 100 }, "primary");
    editor.pointerUp();
    expect(editor.items).toBe(before);
    editor.cancel();
    editor.pointerDown({ x: 200, y: 100 }, "primary"); // on the stroke
    editor.pointerMove({ x: 400, y: 100 });
    editor.pointerUp();
    expect(editor.selection.size).toBe(0);
    expect(editor.items).toBe(before);
    editor.undo(); // undoes the stroke: the gestures were no action
    expect(editor.items).toHaveLength(0);
  });

  it("scales the selection with the wheel too, and the wheel does not zoom", () => {
    const editor = selectedLine();
    const camera = editor.camera;
    editor.setCraneKeyHeld(true);
    editor.wheel({ x: 0, y: 0 }, -100);
    expect(editor.camera).toBe(camera);
    expect(only(editor).transform).toMatchObject({ zLevel: 0, factor: 1.2 });
  });
});

describe("the angle while R and the primary button turn the selection", () => {
  it("is said in degrees", () => {
    const editor = selectedLine();
    editor.setTurnKeyHeld(true);
    expect(editor.selectionGesture).toBeNull();
    editor.pointerDown({ x: 300, y: 100 }, "primary");
    editor.pointerMove({ x: 200, y: 200 }); // a quarter turn, clockwise on the screen
    expect(editor.selectionGesture).toBe("90°");
    editor.pointerMove({ x: 200 - 100 * Math.sin((10 * Math.PI) / 180), y: 100 + 100 * Math.cos((10 * Math.PI) / 180) }, 0, { shift: true });
    expect(editor.selectionGesture).toBe("105°"); // 100°, by steps of 15°
    editor.pointerUp();
    expect(editor.selectionGesture).toBeNull();
  });
});

describe("mirroring with F and the primary button on a double arrow", () => {
  /** Where a double arrow of F is: 0 right, 1 bottom, 2 left, 3 top. */
  function arrow(editor: Editor, index: number): ScreenPoint {
    const at = editor.scene.handles?.at[index];
    if (at === undefined) throw new Error("a double arrow expected");
    return at;
  }

  it("mirrors the selection as F+H or F+V does, as one action, and keeps it selected", () => {
    for (const [index, direction] of [[0, "leftRight"], [2, "leftRight"], [1, "topBottom"], [3, "topBottom"]] as const) {
      const editor = selectedLine();
      const before = editor.items;
      const expected = selectedLine();
      expected.mirrorSelection(direction);
      editor.setMirrorKeyHeld(true);
      const p = arrow(editor, index);
      editor.pointerDown({ x: p.x + 8, y: p.y - 8 }, "primary"); // close enough
      editor.pointerUp();
      expect(only(editor).transform).toEqual(only(expected).transform);
      editor.undo();
      expect(editor.items).toBe(before);
    }
  });

  it("mirrors a turned object across its own axes: its frame stays where it was", () => {
    const editor = selectedLine();
    editor.turnSelection(30);
    const frame = seen(editor, only(editor));
    editor.setMirrorKeyHeld(true);
    const p = arrow(editor, 0);
    editor.pointerDown(p, "primary");
    editor.pointerUp();
    const after = seen(editor, only(editor));
    expect(only(editor).transform?.mirror).toBe(true);
    expect(after.center.x).toBeCloseTo(frame.center.x, 6);
    expect(after.center.y).toBeCloseTo(frame.center.y, 6);
    expect(after.width).toBeCloseTo(frame.width, 6);
    expect(after.height).toBeCloseTo(frame.height, 6);
    expect(after.angle % 180).toBeCloseTo(frame.angle % 180, 6);
  });

  it("is a click as usual away from the double arrows", () => {
    const editor = selectedLine();
    const before = editor.items;
    editor.setMirrorKeyHeld(true);
    const p = arrow(editor, 0);
    editor.pointerDown({ x: p.x + 20, y: p.y }, "primary"); // too far: on the bare page
    editor.pointerUp();
    expect(editor.items).toBe(before);
    expect(editor.selection.size).toBe(0);
  });
});

describe("R held and the pointer moving", () => {
  /** The pointer going a quarter of a turn around the middle of the screen, at (640, 360). */
  function sweep(editor: Editor): void {
    for (let a = 5; a <= 90; a += 5) {
      const radians = (a * Math.PI) / 180;
      editor.pointerMove({ x: 640 + 200 * Math.cos(radians), y: 360 + 200 * Math.sin(radians) });
    }
  }

  it("turns the view when nothing is selected", () => {
    const editor = selectedLine();
    editor.cancel();
    editor.pointerMove({ x: 840, y: 360 }); // where the sweep starts
    editor.setTurnKeyHeld(true);
    expect(editor.isTurningView).toBe(true);
    sweep(editor);
    expect(editor.camera.angle).toBeCloseTo(90, 6);
  });

  it("leaves the view as it is with a selection: the marks show, and only the primary button turns it", () => {
    const editor = selectedLine();
    const camera = editor.camera;
    const before = editor.items;
    editor.pointerMove({ x: 840, y: 360 });
    editor.setTurnKeyHeld(true);
    expect(editor.isTurningView).toBe(false);
    sweep(editor);
    expect(editor.camera).toBe(camera);
    expect(editor.items).toBe(before);
    expect(editor.scene.handles?.kind).toBe("turn");
  });
});

describe("the mirror made on a double arrow of F", () => {
  it("is told once, for the page to say it", () => {
    const editor = selectedLine();
    editor.setMirrorKeyHeld(true);
    const at = editor.scene.handles?.at;
    if (at === undefined) throw new Error("double arrows expected");
    expect(editor.takeMirror()).toBeNull();
    editor.pointerDown(at[1] as ScreenPoint, "primary");
    editor.pointerUp();
    expect(editor.takeMirror()).toBe("topBottom");
    expect(editor.takeMirror()).toBeNull();
    editor.pointerDown(at[2] as ScreenPoint, "primary");
    editor.pointerUp();
    expect(editor.takeMirror()).toBe("leftRight");
  });
});

describe("Shift and the wheel, with nothing held", () => {
  it("zoom the view by exactly 2 a notch, and come back to exactly the same view", () => {
    const editor = new Editor(viewport);
    const start = editor.camera;
    const p = { x: 333.3, y: 123.7 };
    editor.wheel(p, -100, { shift: true });
    expect(editor.camera.zLevel - start.zLevel + Math.log2(editor.camera.factor / start.factor)).toBe(1);
    editor.wheel(p, -100, { shift: true });
    editor.wheel(p, 100, { shift: true });
    editor.wheel(p, 100, { shift: true });
    expect(editor.camera).toEqual(start);
    editor.wheel(p, 100, { shift: true });
    expect(editor.camera.zLevel - start.zLevel + Math.log2(editor.camera.factor / start.factor)).toBe(-1);
    const camera = editor.camera;
    editor.wheel(p, 0, { shift: true }); // a sideways scroll: nothing
    expect(editor.camera).toEqual(camera);
  });
});

describe("Shift and the primary button with a part of a group selected", () => {
  it("take the whole object again", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true); // two strokes in one hold of the drawing key: one group
    for (const y of [100, 200]) {
      editor.pointerDown({ x: 100, y }, "primary");
      editor.pointerMove({ x: 200, y });
      editor.pointerMove({ x: 300, y });
      editor.pointerUp();
    }
    editor.setDrawKeyHeld(false);
    editor.pointerDown({ x: 200, y: 200 }, "primary", 0, { alt: true });
    editor.pointerUp();
    expect(editor.selectedPart).not.toBeNull();
    editor.pointerDown({ x: 600, y: 500 }, "primary", 0, { shift: true }); // on the bare page
    editor.pointerUp();
    expect(editor.selectedPart).toBeNull();
    expect(editor.selection.size).toBe(1);
  });
});

describe("the pivot", () => {
  /** The scale key held, the cross of the middle (200, 100) moved to `to`. */
  function movePivot(editor: Editor, to: ScreenPoint, time = 0): void {
    editor.setCraneKeyHeld(true);
    editor.pointerDown({ x: 203, y: 102 }, "primary", time); // on the cross
    editor.pointerMove({ x: (203 + to.x) / 2, y: (102 + to.y) / 2 });
    editor.pointerMove(to);
    editor.pointerUp();
  }

  it("is the cross, moved with the primary button while a key of the gestures is held, as no action", () => {
    const editor = selectedLine();
    const before = editor.items;
    movePivot(editor, { x: 100, y: 300 });
    expect(editor.items).toBe(before); // nothing moved, nothing to undo
    expect(editor.scene.handles?.center).toEqual({ x: 100, y: 300 });
    editor.setCraneKeyHeld(false);
    editor.setTurnKeyHeld(true);
    expect(editor.scene.handles?.center).toEqual({ x: 100, y: 300 }); // the same cross for R
    editor.setTurnKeyHeld(false);
    editor.setMirrorKeyHeld(true);
    expect(editor.scene.handles?.center).toEqual({ x: 100, y: 300 }); // and for F
  });

  it("follows the pointer while it is moved, and stays where it was with Escape", () => {
    const editor = selectedLine();
    editor.setCraneKeyHeld(true);
    editor.pointerDown({ x: 200, y: 100 }, "primary");
    editor.pointerMove({ x: 150, y: 150 });
    expect(editor.scene.handles?.center).toEqual({ x: 150, y: 150 });
    editor.cancel();
    expect(editor.scene.handles?.center.x).toBeCloseTo(200, 6);
    editor.pointerUp();
    expect(editor.scene.handles?.center.x).toBeCloseTo(200, 6);
    expect(editor.selection.size).toBe(1); // Escape only dropped the cross
  });

  it("is what R.lmb turns around, S.lmb scales around, and R.H, S.scroll and the mirrors of F too", () => {
    const pivot = { x: 100, y: 300 };
    const centerOf = (editor: Editor) => editor.scene.selectionFrame && rectangleOnScreen(editor.camera, viewport, editor.scene.selectionFrame).center;
    // a quarter turn around (100, 300): the middle (200, 100) goes to (300, 400)
    const quarter = selectedLine();
    movePivot(quarter, pivot);
    quarter.setCraneKeyHeld(false);
    quarter.setTurnKeyHeld(true);
    quarter.pointerDown({ x: 300, y: 300 }, "primary");
    quarter.pointerMove({ x: 100, y: 500 });
    quarter.pointerUp();
    expect(centerOf(quarter)?.x).toBeCloseTo(300, 6);
    expect(centerOf(quarter)?.y).toBeCloseTo(400, 6);
    // the same with R.H
    const keys = selectedLine();
    movePivot(keys, pivot);
    keys.turnSelection(90);
    expect(centerOf(keys)?.x).toBeCloseTo(300, 6);
    expect(centerOf(keys)?.y).toBeCloseTo(400, 6);
    // twice as large around (100, 300): the middle goes to (300, -100)
    const scaled = selectedLine();
    movePivot(scaled, pivot);
    scaled.pointerDown({ x: 100, y: 400 }, "primary");
    scaled.pointerMove({ x: 100, y: 500 });
    scaled.pointerUp();
    expect(centerOf(scaled)?.x).toBeCloseTo(300, 6);
    expect(centerOf(scaled)?.y).toBeCloseTo(-100, 6);
    const wheel = selectedLine();
    movePivot(wheel, pivot);
    wheel.wheel({ x: 0, y: 0 }, -100, { shift: true });
    expect(centerOf(wheel)?.y).toBeCloseTo(-100, 6);
    // mirrored from top to bottom through (100, 300): the middle goes to (200, 500)
    for (const how of ["keys", "arrow"] as const) {
      const mirrored = selectedLine();
      movePivot(mirrored, pivot);
      mirrored.setCraneKeyHeld(false);
      if (how === "keys") mirrored.mirrorSelection("topBottom");
      else {
        mirrored.setMirrorKeyHeld(true);
        const below = mirrored.scene.handles?.at[1] as ScreenPoint;
        mirrored.pointerDown(below, "primary");
        mirrored.pointerUp();
      }
      expect(centerOf(mirrored)?.x).toBeCloseTo(200, 6);
      expect(centerOf(mirrored)?.y).toBeCloseTo(500, 6);
    }
  });

  it("stays at its place in the drawing while the same selection turns or moves, and goes with another selection", () => {
    const editor = selectedLine();
    movePivot(editor, { x: 100, y: 300 });
    editor.turnSelection(90);
    editor.moveSelection(30, 0);
    expect(editor.scene.handles?.center).toEqual({ x: 100, y: 300 });
    editor.setCraneKeyHeld(false);
    editor.cancel(); // deselects
    editor.selectAll();
    editor.setCraneKeyHeld(true);
    expect(editor.scene.handles?.center.x).not.toBeCloseTo(100, 0); // the middle of the frame again
  });

  it("goes back to the middle of the frame with a double click on it", () => {
    const editor = selectedLine();
    movePivot(editor, { x: 100, y: 300 }, 1000);
    editor.pointerDown({ x: 100, y: 300 }, "primary", 1500); // more than 400 ms later: a first click
    editor.pointerUp();
    editor.pointerDown({ x: 100, y: 300 }, "primary", 1800); // the second one
    editor.pointerUp();
    expect(editor.scene.handles?.center.x).toBeCloseTo(200, 6);
    expect(editor.scene.handles?.center.y).toBeCloseTo(100, 6);
  });

  it("keeps everything else from changing the objects while it is moved", () => {
    const editor = selectedLine();
    editor.setCraneKeyHeld(true);
    editor.pointerDown({ x: 200, y: 100 }, "primary");
    expect(editor.deleteSelection()).toBe(0);
    editor.pointerUp();
  });

  it("stays when Escape puts back the selection being turned or carried", () => {
    const editor = selectedLine();
    movePivot(editor, { x: 100, y: 300 });
    editor.setCraneKeyHeld(false);
    editor.setTurnKeyHeld(true);
    editor.pointerDown({ x: 300, y: 300 }, "primary");
    editor.pointerMove({ x: 100, y: 500 });
    editor.cancel();
    editor.pointerUp();
    expect(editor.scene.handles?.center).toEqual({ x: 100, y: 300 });
    editor.setTurnKeyHeld(false);
    editor.pointerDown({ x: 250, y: 100 }, "primary"); // on the stroke: it is carried
    editor.pointerMove({ x: 250, y: 200 });
    editor.cancel();
    editor.pointerUp();
    editor.setTurnKeyHeld(true);
    expect(editor.scene.handles?.center).toEqual({ x: 100, y: 300 });
  });
});
