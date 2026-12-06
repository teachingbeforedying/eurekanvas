import { describe, expect, it } from "vitest";
import {
  DEFAULT_BACKGROUND,
  DEFAULT_INK,
  type Ink,
  type Item,
  type ScreenPoint,
  type PlacedStroke,
  type Stroke,
  type Viewport,
  createCamera,
  inkOf,
  itemStrokes,
  pointWorld,
} from "@eurekanvas/engine";
import { COLOR_GLIDE_STRETCH, Editor, type InkKey, SWATCH_OFFSET } from "./editor";
import { inkGap } from "./ink";

// With the starting view, world point (x, y) is at screen (640 + x, 360 + y).
const viewport: Viewport = { width: 1280, height: 720 };
const somewhere: ScreenPoint = { x: 640, y: 600 };
const red = { color: "#ff0000", opacity: 0.5 };
const blue = { color: "#0000ff", opacity: 1 };
const orange = { color: "#ffa500", opacity: 1 };
const red1 = { color: "#ff0000", opacity: 1 };

function drawLine(editor: Editor, from: ScreenPoint, to: ScreenPoint): Item {
  editor.setDrawKeyHeld(true);
  editor.pointerDown(from, "primary");
  editor.pointerMove({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
  editor.pointerMove(to);
  editor.pointerUp();
  editor.setDrawKeyHeld(false);
  return editor.items[editor.items.length - 1] as Item;
}

/** Notches of the wheel with a key of the ink held: positive towards the user. */
function turn(editor: Editor, key: InkKey, notches: number): void {
  editor.setInkKeyHeld(key, true);
  for (let i = 0; i < Math.abs(notches); i++) editor.wheel(somewhere, 100 * Math.sign(notches));
  editor.setInkKeyHeld(key, false);
}

/** The same, in the drawing mode: `².C.scroll`. */
function turnBrush(editor: Editor, key: InkKey, notches: number): void {
  editor.setDrawKeyHeld(true);
  turn(editor, key, notches);
  editor.setDrawKeyHeld(false);
}

function strokesOf(editor: Editor): Stroke[] {
  return editor.items.flatMap(itemStrokes);
}

describe("the ink of the brush", () => {
  it("is black at first, and a stroke drawn with it keeps no ink", () => {
    const editor = new Editor(viewport);
    expect(editor.ink).toEqual(DEFAULT_INK);
    expect(editor.generalInk).toEqual(DEFAULT_INK);
    const line = drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    expect("ink" in line).toBe(false);
  });

  it("goes through the colours of the list with ².C.scroll, without zooming, and the next stroke has it", () => {
    const editor = new Editor(viewport);
    const camera = editor.camera;
    turnBrush(editor, "color", 1);
    expect(editor.ink).toEqual(orange); // after black
    turnBrush(editor, "color", -2);
    expect(editor.ink).toEqual({ color: "#ffffff", opacity: 1 }); // before black
    turnBrush(editor, "color", -5);
    expect(editor.ink.color).toBe("transparent"); // round from lime
    turnBrush(editor, "color", 2);
    expect(editor.ink.color).toBe("#ff0000");
    expect(editor.camera).toBe(camera);
    expect(editor.generalInk).toEqual(DEFAULT_INK);
    expect(inkOf(drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 }) as PlacedStroke)).toEqual({ color: "#ff0000", opacity: 1 });
  });

  it("turns its hue with X, changes its lightness with W and its opacity with V, towards the user darker and fainter", () => {
    const editor = new Editor(viewport);
    turnBrush(editor, "hue", 1);
    expect(editor.ink).toEqual({ color: "#ff0000", opacity: 1 }); // from black: the pure red
    turnBrush(editor, "hue", 1);
    expect(editor.ink.color).toBe("#ff4000");
    turnBrush(editor, "lightness", 1);
    expect(editor.ink.color).toBe("#cc3300");
    turnBrush(editor, "lightness", -2);
    expect(editor.ink.color).toBe("#ff6633");
    turnBrush(editor, "opacity", 3);
    expect(editor.ink.opacity).toBe(0.7);
    turnBrush(editor, "opacity", -5);
    expect(editor.ink.opacity).toBe(1);
  });

  it("keeps its opacity in a black stroke, which only black and fully opaque does not need", () => {
    const editor = new Editor(viewport);
    editor.setInk({ color: "#000000", opacity: 0.5 });
    expect(inkOf(drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 }) as PlacedStroke)).toEqual({ color: "#000000", opacity: 0.5 });
  });

  it("and the general ink go through the list each from its own place", () => {
    const editor = new Editor(viewport);
    turn(editor, "color", 1);
    expect(editor.generalInk).toEqual(orange);
    turnBrush(editor, "color", 1);
    expect(editor.ink).toEqual(orange);
    turn(editor, "color", 1);
    expect(editor.generalInk.color).toBe("#cc00cc");
    turnBrush(editor, "color", 2);
    expect(editor.ink.color).toBe("#ffff00");
    expect(editor.generalInk.color).toBe("#cc00cc");
  });

  it("changed during a stroke without the keys, is for the next stroke", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 100, y: 100 }, "primary");
    editor.setInk(red); // before the first move as after it
    editor.pointerMove({ x: 200, y: 100 });
    editor.setInk(blue);
    editor.pointerMove({ x: 300, y: 100 });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    expect("ink" in (editor.items[0] as Item)).toBe(false);
    expect("inks" in (editor.items[0] as Item)).toBe(false);
    // the next stroke has it, all along, and nothing of the stroke before
    const next = drawLine(editor, { x: 100, y: 300 }, { x: 300, y: 300 }) as PlacedStroke;
    expect(next.inks).toBeUndefined();
    expect(inkOf(next)).toEqual(blue);
  });
});

describe("the preview", () => {
  const beside = (p: ScreenPoint): ScreenPoint => ({ x: p.x + SWATCH_OFFSET, y: p.y + SWATCH_OFFSET });

  it("shows, in the drawing mode, the brush around the pointer and a swatch of its ink beside it, and nothing during a stroke", () => {
    const editor = new Editor(viewport);
    editor.setInk(red);
    editor.setBrushWidth(10);
    editor.pointerMove({ x: 200, y: 200 });
    expect(editor.scene.brush).toBeNull();
    expect(editor.scene.swatch).toBeNull();
    editor.setDrawKeyHeld(true);
    expect(editor.scene.brush).toEqual({ center: { x: 200, y: 200 }, radius: 5, ink: red });
    expect(editor.scene.swatch).toEqual({ center: beside({ x: 200, y: 200 }), ink: red });
    editor.setInkKeyHeld("color", true);
    editor.wheel(somewhere, 100);
    editor.setInkKeyHeld("color", false);
    expect(editor.scene.swatch?.ink).toEqual(editor.ink); // after C^, the same ink
    editor.pointerDown({ x: 200, y: 200 }, "primary");
    expect(editor.scene.brush).toBeNull();
    expect(editor.scene.swatch).toBeNull();
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    expect(editor.scene.brush).toBeNull();
    expect(editor.scene.swatch).toBeNull();
  });

  it("shows, out of the drawing mode, only a swatch of the general ink while a key of the ink is held, the page when B came first", () => {
    const editor = new Editor(viewport);
    editor.setGeneralInk(blue);
    editor.pointerMove({ x: 200, y: 200 });
    editor.setInkKeyHeld("opacity", true);
    expect(editor.scene.brush).toBeNull();
    expect(editor.scene.swatch).toEqual({ center: beside({ x: 200, y: 200 }), ink: blue });
    editor.setInkKeyHeld("opacity", false);
    expect(editor.scene.swatch).toBeNull();
    editor.setWidthKeyHeld(true);
    editor.setInkKeyHeld("color", true);
    expect(editor.scene.swatch?.ink).toEqual({ color: DEFAULT_BACKGROUND, opacity: 1 });
    editor.setInkKeyHeld("color", false);
    editor.setWidthKeyHeld(false);
    editor.pointerLeft();
    editor.setInkKeyHeld("color", true);
    expect(editor.scene.swatch).toBeNull();
  });
});

describe("changing the ink while drawing", () => {
  /** The ink of every point of a stroke, in order, the junctions of sections counted once. */
  const pointInks = (stroke: PlacedStroke): Ink[] =>
    (stroke.inks ?? stroke.sections.map((section) => section.points.map(() => inkOf(stroke)))).flatMap((section, s) => (s === 0 ? section : section.slice(1)));

  it("glides from the ink of the stroke to the new one over 30 pixels with X and V, in a single stroke", () => {
    const editor = new Editor(viewport); // a brush of 3 pixels: the ink glides over max(30, 3 x 3) pixels
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 100, y: 100 }, "primary");
    editor.pointerMove({ x: 200, y: 100 });
    turn(editor, "hue", 1); // from black: the pure red, however far it is
    expect(editor.isDrawing).toBe(true);
    for (const x of [210, 220, 230, 300]) editor.pointerMove({ x, y: 100 });
    turn(editor, "opacity", 1);
    for (const x of [315, 330, 400]) editor.pointerMove({ x, y: 100 });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);

    expect(editor.items).toHaveLength(1);
    const stroke = editor.items[0] as PlacedStroke;
    expect(inkOf(stroke)).toEqual(DEFAULT_INK);
    expect(pointInks(stroke)).toEqual([
      DEFAULT_INK,
      DEFAULT_INK,
      { color: "#550000", opacity: 1 }, // a third of the way to red
      { color: "#aa0000", opacity: 1 }, // half of the rest
      red1,
      red1,
      { color: "#ff0000", opacity: 0.95 }, // half of the way to 90 %
      { color: "#ff0000", opacity: 0.9 },
      { color: "#ff0000", opacity: 0.9 },
    ]);
    editor.undo();
    expect(editor.items).toHaveLength(0); // one action
  });

  it("goes on from where it is when another notch comes during a glide, and keeps one ink per point across a new section", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 100, y: 100 }, "primary");
    editor.pointerMove({ x: 200, y: 100 });
    turn(editor, "hue", 1); // towards red
    editor.pointerMove({ x: 215, y: 100 }); // halfway
    turn(editor, "hue", 1); // towards a red turned by 15 degrees, from there
    editor.wheel({ x: 215, y: 100 }, -500);
    editor.wheel({ x: 215, y: 100 }, -500); // two notches of zoom, a level further: the next points are in a new section
    editor.pointerMove({ x: 215, y: 100 }); // still on the end of the stroke: nothing added, not even a section
    for (const x of [230, 245, 300]) editor.pointerMove({ x, y: 100 });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);

    const stroke = editor.items[0] as PlacedStroke;
    expect(stroke.sections).toHaveLength(2);
    stroke.sections.forEach((section, s) => expect(stroke.inks?.[s]).toHaveLength(section.points.length));
    const inks = pointInks(stroke);
    expect(inks[2]).toEqual({ color: "#800000", opacity: 1 }); // halfway to red
    expect(inks[3]).toEqual({ color: "#c02000", opacity: 1 }); // then halfway from there to the next one
    expect(inks[inks.length - 1]).toEqual({ color: "#ff4000", opacity: 1 });
    // the junction has the ink of the end of the first section
    expect(stroke.inks?.[1]?.[0]).toEqual(stroke.inks?.[0]?.[(stroke.inks?.[0]?.length ?? 0) - 1]);
  });

  it("glides over 3 times the brush beyond 10 pixels, and keeps one ink per point when a point repeats", () => {
    const editor = new Editor(viewport);
    editor.setBrushWidth(20); // max(30, 3 x 20): 60 pixels
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 100, y: 100 }, "primary");
    editor.pointerMove({ x: 200, y: 100 });
    turn(editor, "hue", 1);
    editor.pointerMove({ x: 230, y: 100 }); // halfway
    editor.pointerMove({ x: 230, y: 100 }); // the same point again: nothing added
    editor.pointerMove({ x: 260, y: 100 });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    const stroke = editor.items[0] as PlacedStroke;
    expect(stroke.inks?.[0]).toEqual([DEFAULT_INK, DEFAULT_INK, { color: "#800000", opacity: 1 }, red1]);
    expect(stroke.sections[0]?.points).toHaveLength(4);
  });

  it("glides longer after C, the further apart the two inks: 8 times for black and white", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 100, y: 100 }, "primary");
    editor.pointerMove({ x: 200, y: 100 });
    turn(editor, "color", -1); // white, before black: over 8 x 30 pixels
    for (const x of [260, 380, 440, 500]) editor.pointerMove({ x, y: 100 });
    turn(editor, "color", 1); // black again, from white: as far
    editor.pointerMove({ x: 560, y: 100 });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    const white = { color: "#ffffff", opacity: 1 };
    expect(COLOR_GLIDE_STRETCH).toBe(8);
    expect((editor.items[0] as PlacedStroke).inks?.[0]).toEqual([
      DEFAULT_INK,
      DEFAULT_INK,
      { color: "#404040", opacity: 1 }, // a quarter of the way
      { color: "#bfbfbf", opacity: 1 }, // two thirds of the rest
      white,
      white,
      { color: "#bfbfbf", opacity: 1 }, // a quarter of the way back
    ]);
  });

  it("glides after C over a length between once and 8 times the thickness, as far as the inks are apart", () => {
    const editor = new Editor(viewport);
    editor.setBrushWidth(20); // 60 pixels at least
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 100, y: 100 }, "primary");
    editor.pointerMove({ x: 200, y: 100 });
    turn(editor, "color", 1); // orange
    const glide = 60 * (1 + 7 * inkGap(DEFAULT_INK, orange));
    editor.pointerMove({ x: 200 + glide / 2, y: 100 });
    editor.pointerMove({ x: 200 + glide, y: 100 });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    expect(glide).toBeCloseTo(349, 0);
    expect((editor.items[0] as PlacedStroke).inks?.[0]).toEqual([DEFAULT_INK, DEFAULT_INK, { color: "#805300", opacity: 1 }, orange]);
  });

  it("keeps one ink per point when a point is too close to the one before to be told apart", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 100, y: 100 }, "primary");
    editor.moveCamera(1e6, 0); // the stroke goes on a million pixels from its start
    editor.pointerMove({ x: 100 + 1e-11, y: 100 });
    turn(editor, "color", 1);
    editor.pointerMove({ x: 100 + 2e-11, y: 100 }); // the same local point as the one before, as a float: nothing added
    editor.pointerMove({ x: 200, y: 100 });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    const stroke = editor.items[0] as PlacedStroke;
    expect(stroke.sections).toHaveLength(1);
    expect(stroke.inks?.[0]).toHaveLength(stroke.sections[0]?.points.length ?? 0);
    expect(stroke.sections[0]?.points).toHaveLength(3);
  });

  it("keeps a single ink when it does not change, after a stroke whose ink changed too", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 100, y: 300 }, "primary");
    editor.pointerMove({ x: 200, y: 300 });
    turn(editor, "color", 1);
    editor.pointerMove({ x: 300, y: 300 });
    editor.pointerUp();
    editor.pointerDown({ x: 100, y: 500 }, "primary");
    editor.pointerMove({ x: 200, y: 500 });
    expect(editor.scene.sections[editor.scene.sections.length - 1]?.inks).toBeUndefined();
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    editor.setInk(red);
    const line = drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 }) as PlacedStroke;
    expect(line.inks).toBeUndefined();
    expect(inkOf(line)).toEqual(red);
  });

  it("shows the stroke being drawn with its inks", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 100, y: 100 }, "primary");
    editor.pointerMove({ x: 200, y: 100 });
    expect(editor.scene.sections[0]?.inks).toBeUndefined();
    turn(editor, "hue", 1);
    editor.pointerMove({ x: 210, y: 100 });
    expect(editor.scene.sections[0]?.inks).toEqual([DEFAULT_INK, DEFAULT_INK, { color: "#550000", opacity: 1 }]);
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
  });

  it("changes the brush, not the selection, in the drawing mode", () => {
    const editor = new Editor(viewport);
    drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    editor.selectAll();
    turnBrush(editor, "color", 1);
    expect(editor.ink).toEqual(orange);
    expect(editor.generalInk).toEqual(DEFAULT_INK);
    expect("ink" in (editor.items[0] as Item)).toBe(false);
  });
});

describe("the general ink, out of the drawing mode", () => {
  function twoStrokes(): Editor {
    const editor = new Editor(viewport);
    editor.setInk(red);
    drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    editor.setInk(blue);
    drawLine(editor, { x: 100, y: 300 }, { x: 300, y: 300 });
    editor.setInk(DEFAULT_INK);
    editor.selectAll();
    return editor;
  }

  it("turns the hue, the opacity and the lightness of the selection from the ink of each stroke, and leaves the brush", () => {
    const editor = twoStrokes();
    turn(editor, "hue", 1);
    expect(strokesOf(editor).map(inkOf)).toEqual([
      { color: "#ff4000", opacity: 0.5 },
      { color: "#4000ff", opacity: 1 },
    ]);
    turn(editor, "opacity", 2);
    expect(strokesOf(editor).map((stroke) => inkOf(stroke).opacity)).toEqual([0.3, 0.8]);
    turn(editor, "lightness", -1);
    expect(strokesOf(editor).map((stroke) => inkOf(stroke).color)).toEqual(["#ff6633", "#6633ff"]);
    expect(editor.selection.size).toBe(2);
    expect(editor.ink).toEqual(DEFAULT_INK);
    expect(editor.generalInk).toEqual({ color: "#ff3333", opacity: 0.8 }); // from black: the pure red, then the same notches
  });

  it("gives all of the selection its colour with C, each stroke keeping its opacity", () => {
    const editor = twoStrokes();
    turn(editor, "color", 1);
    expect(strokesOf(editor).map(inkOf)).toEqual([
      { color: "#ffa500", opacity: 0.5 },
      { color: "#ffa500", opacity: 1 },
    ]);
    expect(editor.generalInk).toEqual(orange);
    expect(editor.ink).toEqual(DEFAULT_INK);
  });

  it("is one action for a run of notches while a key is held, and another one for the next run", () => {
    const editor = twoStrokes();
    const before = editor.items;
    turn(editor, "opacity", 3);
    const afterOpacity = editor.items;
    turn(editor, "hue", 2);
    editor.undo();
    expect(editor.items).toBe(afterOpacity);
    editor.undo();
    expect(editor.items).toBe(before);
  });

  it("follows C when several keys of the ink are held, all of their notches being one action", () => {
    const editor = new Editor(viewport);
    drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    editor.selectAll();
    const before = editor.items;
    editor.setInkKeyHeld("opacity", true);
    editor.wheel(somewhere, 100);
    editor.setInkKeyHeld("color", true);
    editor.wheel(somewhere, 100);
    expect(editor.generalInk).toEqual({ color: "#ffa500", opacity: 0.9 });
    editor.setInkKeyHeld("color", false);
    editor.wheel(somewhere, 100); // V is still held: the same action
    editor.setInkKeyHeld("opacity", false);
    expect(strokesOf(editor).map(inkOf)).toEqual([{ color: "#ffa500", opacity: 0.8 }]);
    editor.undo();
    expect(editor.items).toBe(before);
  });

  it("changes each point of a stroke whose ink changes along it: C its colour, the other keys from the ink of each point", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 100, y: 100 }, "primary");
    editor.pointerMove({ x: 200, y: 100 });
    turnBrush(editor, "opacity", 5); // towards 50 %
    editor.pointerMove({ x: 250, y: 100 });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    editor.selectAll();
    turn(editor, "hue", 1);
    expect((editor.items[0] as PlacedStroke).inks?.[0]).toEqual([red1, red1, { color: "#ff0000", opacity: 0.5 }]);
    turn(editor, "color", 1); // red, then orange: the colour of all of it, each point keeping its opacity
    expect((editor.items[0] as PlacedStroke).inks?.[0]).toEqual([orange, orange, { color: "#ffa500", opacity: 0.5 }]);
    turn(editor, "opacity", -5);
    expect((editor.items[0] as PlacedStroke).inks).toBeUndefined(); // all of it at 100 %: one ink again
    expect(inkOf(editor.items[0] as PlacedStroke)).toEqual(orange);
  });

  it("leaves no ink at all on a stroke that becomes black and opaque all along", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 100, y: 100 }, "primary");
    editor.pointerMove({ x: 200, y: 100 });
    turnBrush(editor, "opacity", 5);
    editor.pointerMove({ x: 250, y: 100 });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    expect((editor.items[0] as PlacedStroke).inks).toBeDefined();
    editor.selectAll();
    turn(editor, "opacity", -5);
    expect("ink" in (editor.items[0] as Item) || "inks" in (editor.items[0] as Item)).toBe(false);
  });

  it("changes every stroke of a selected group, or only the part of it that is selected", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    for (const y of [100, 300]) {
      editor.pointerDown({ x: 100, y }, "primary");
      editor.pointerMove({ x: 300, y });
      editor.pointerUp();
    }
    editor.setDrawKeyHeld(false);
    expect(editor.items).toHaveLength(1);
    editor.selectAll();
    turn(editor, "color", 1);
    expect(strokesOf(editor).map(inkOf)).toEqual([orange, orange]);
    editor.cancel();
    editor.pointerDown({ x: 200, y: 300 }, "primary", 0, { alt: true });
    editor.pointerUp();
    expect(editor.selectedPart).not.toBeNull();
    turn(editor, "color", 1);
    expect(editor.items).toHaveLength(1);
    expect(strokesOf(editor).map(inkOf)).toEqual([orange, { color: "#cc00cc", opacity: 1 }]);
  });

  it("does not change the selection while it is held by the button", () => {
    const editor = twoStrokes();
    const before = editor.items;
    editor.pointerDown({ x: 200, y: 100 }, "primary");
    turn(editor, "color", 1);
    editor.pointerUp();
    expect(editor.items).toBe(before);
    expect(editor.generalInk).toEqual(orange);
  });

  it("changes the object under the pointer when nothing is selected, a run of notches on it being one action", () => {
    const editor = new Editor(viewport);
    drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    const other = drawLine(editor, { x: 100, y: 300 }, { x: 300, y: 300 });
    const before = editor.items;
    editor.pointerMove({ x: 200, y: 100 });
    turn(editor, "color", 2); // black, orange, purple
    expect(strokesOf(editor).map(inkOf)).toEqual([{ color: "#cc00cc", opacity: 1 }, DEFAULT_INK]);
    expect(editor.selection.size).toBe(0);
    expect(editor.items[1]).toBe(other);
    editor.undo();
    expect(editor.items).toBe(before);
    // the same key held over another object: another action
    editor.setInkKeyHeld("color", true);
    editor.wheel(somewhere, 100); // yellow, on the first one
    editor.pointerMove({ x: 200, y: 300 });
    editor.wheel(somewhere, 100); // transparent, on the other one
    editor.setInkKeyHeld("color", false);
    expect(strokesOf(editor).map((stroke) => inkOf(stroke).color)).toEqual(["#ffff00", "transparent"]);
    editor.undo();
    expect(strokesOf(editor).map(inkOf)).toEqual([{ color: "#ffff00", opacity: 1 }, DEFAULT_INK]);
  });

  it("changes nothing on the bare page, and the wheel does not zoom", () => {
    const editor = new Editor(viewport);
    drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    const before = editor.items;
    const camera = editor.camera;
    editor.pointerMove({ x: 600, y: 500 });
    turn(editor, "color", 1);
    expect(editor.items).toBe(before);
    expect(editor.camera).toBe(camera);
    expect(editor.generalInk).toEqual(orange);
  });
});

describe("the tint kept with the ink", () => {
  const white = "#ffffff";

  it("brings W back from white or black to the colour of the brush, not to a grey", () => {
    const editor = new Editor(viewport);
    editor.setInk(red1);
    turnBrush(editor, "lightness", -7); // up to white, and further
    expect(editor.ink.color).toBe(white);
    turnBrush(editor, "lightness", 5);
    expect(editor.ink.color).toBe("#ff0000");
    turnBrush(editor, "lightness", 6);
    expect(editor.ink.color).toBe("#000000");
    turnBrush(editor, "lightness", -2);
    expect(editor.ink.color).toBe("#660000");
    expect(editor.inkTint).toEqual({ hue: 0, saturation: 1 });
  });

  it("is kept by V", () => {
    const editor = new Editor(viewport);
    editor.setInk(red1);
    turnBrush(editor, "lightness", -5);
    turnBrush(editor, "opacity", 1);
    turnBrush(editor, "lightness", 5);
    expect(editor.ink).toEqual({ color: "#ff0000", opacity: 0.9 });
  });

  it("turns with X from white the hue kept, to its pure colour", () => {
    const editor = new Editor(viewport);
    editor.setInk(blue);
    turnBrush(editor, "lightness", -5);
    turnBrush(editor, "hue", 1);
    expect(editor.ink.color).toBe("#4000ff");
  });

  it("is that of the new colour after C or the pipette", () => {
    const editor = new Editor(viewport);
    editor.setInk(red1);
    turnBrush(editor, "lightness", -5);
    turnBrush(editor, "color", -1); // white, from the list
    turnBrush(editor, "lightness", 5);
    expect(editor.ink.color).toBe("#808080");
    editor.setInk(red1);
    turnBrush(editor, "lightness", -5);
    editor.pointerMove({ x: 600, y: 500 });
    editor.setDrawKeyHeld(true);
    editor.pickInk(); // the white page
    editor.setDrawKeyHeld(false);
    turnBrush(editor, "lightness", 5);
    expect(editor.ink.color).toBe("#808080");
    // the same for the general ink
    editor.setGeneralInk(red1);
    turn(editor, "lightness", -5);
    editor.pickInk();
    turn(editor, "lightness", 5);
    expect(editor.generalInk.color).toBe("#808080");
  });

  it("is kept with the general ink and with each stroke of the selection, from one run of notches to the next", () => {
    const editor = new Editor(viewport);
    editor.setInk(red);
    drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    editor.setInk(blue);
    drawLine(editor, { x: 100, y: 300 }, { x: 300, y: 300 });
    editor.selectAll();
    turn(editor, "lightness", -6);
    expect(strokesOf(editor).map((stroke) => inkOf(stroke).color)).toEqual([white, white]);
    turn(editor, "lightness", 5);
    expect(strokesOf(editor).map(inkOf)).toEqual([red, blue]);
    expect(editor.generalInk.color).toBe("#1a1a1a"); // black, without a tint: up to 60 %, then down to 10 %
    expect(editor.generalTint).toEqual({ hue: 0, saturation: 0 });
  });

  it("is kept for each point of a stroke whose ink changes along it, even once they all are white", () => {
    const editor = new Editor(viewport);
    editor.setInk(red1);
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 100, y: 100 }, "primary");
    editor.pointerMove({ x: 200, y: 100 });
    turn(editor, "hue", 8); // towards green
    editor.pointerMove({ x: 300, y: 100 });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    const before = (editor.items[0] as PlacedStroke).inks;
    editor.selectAll();
    turn(editor, "lightness", -5);
    expect((editor.items[0] as PlacedStroke).inks).toBeUndefined(); // white all along
    turn(editor, "lightness", 5);
    expect((editor.items[0] as PlacedStroke).inks).toEqual(before);
  });

  it("is kept with a stroke that a single notch made white", () => {
    const editor = new Editor(viewport);
    editor.setInk({ color: "#ffcccc", opacity: 1 }); // a light red, 90 %
    drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    editor.selectAll();
    turn(editor, "lightness", -1);
    expect(strokesOf(editor).map((stroke) => inkOf(stroke).color)).toEqual([white]);
    turn(editor, "lightness", 4);
    expect(strokesOf(editor).map((stroke) => inkOf(stroke).color)).toEqual(["#ff3333"]);
  });

  it("is kept with the object under the pointer", () => {
    const editor = new Editor(viewport);
    editor.setInk(blue);
    drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    editor.pointerMove({ x: 200, y: 100 });
    turn(editor, "lightness", 5);
    expect(strokesOf(editor).map((stroke) => inkOf(stroke).color)).toEqual(["#000000"]);
    turn(editor, "lightness", -5);
    expect(strokesOf(editor).map(inkOf)).toEqual([blue]);
  });

  it("is given by C.rmb^ with the general ink to the object under the pointer", () => {
    const editor = new Editor(viewport);
    drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    editor.setGeneralInk(blue);
    editor.pointerMove({ x: 600, y: 500 });
    turn(editor, "lightness", -5); // white
    editor.pointerMove({ x: 200, y: 100 });
    editor.setInkKeyHeld("color", true);
    editor.pointerDown({ x: 200, y: 100 }, "secondary");
    editor.pointerUp("secondary");
    editor.setInkKeyHeld("color", false);
    expect(strokesOf(editor).map((stroke) => inkOf(stroke).color)).toEqual([white]);
    turn(editor, "lightness", 5);
    expect(strokesOf(editor).map(inkOf)).toEqual([blue]);
  });

  it("is kept with the page, and given to it by C.rmb^ with the general ink", () => {
    const editor = new Editor(viewport);
    editor.setWidthKeyHeld(true);
    turn(editor, "hue", 1); // red
    turn(editor, "lightness", 5);
    expect(editor.background).toBe("#000000");
    turn(editor, "lightness", -5);
    expect(editor.background).toBe("#ff0000");
    editor.setWidthKeyHeld(false);
    editor.setGeneralInk(blue);
    turn(editor, "lightness", -5); // nothing under the pointer: the general ink alone, white
    editor.pointerMove({ x: 600, y: 500 });
    editor.setInkKeyHeld("color", true);
    editor.pointerDown({ x: 600, y: 500 }, "secondary");
    editor.pointerUp("secondary");
    editor.setInkKeyHeld("color", false);
    expect(editor.background).toBe(white);
    editor.setWidthKeyHeld(true);
    turn(editor, "lightness", 5);
    expect(editor.background).toBe("#0000ff");
    editor.setWidthKeyHeld(false);
  });

  it("is that of the colour of the page given by C, and X turns it from white", () => {
    const editor = new Editor(viewport);
    editor.setWidthKeyHeld(true);
    turn(editor, "color", -3); // red
    turn(editor, "lightness", -5);
    expect(editor.background).toBe(white);
    turn(editor, "lightness", 5);
    expect(editor.background).toBe("#ff0000");
    turn(editor, "lightness", -5);
    turn(editor, "hue", 1);
    expect(editor.background).toBe("#ff4000");
    editor.setWidthKeyHeld(false);
  });

  it("is that of the colour of a saved drawing for the page", () => {
    const editor = new Editor(viewport);
    editor.setWidthKeyHeld(true);
    turn(editor, "hue", 1);
    editor.restore({ items: [], view: createCamera() });
    turn(editor, "lightness", 5);
    expect(editor.background).toBe("#808080");
    editor.setWidthKeyHeld(false);
  });
});

describe("C.rmb^", () => {
  it("gives the general ink to the object under the pointer, without moving the view", () => {
    const editor = new Editor(viewport);
    const line = drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    editor.selectAll();
    editor.setGeneralInk(red);
    const camera = editor.camera;
    editor.pointerMove({ x: 200, y: 100 });
    editor.setInkKeyHeld("color", true);
    editor.pointerDown({ x: 200, y: 100 }, "secondary");
    editor.pointerMove({ x: 250, y: 150 });
    editor.pointerUp("secondary");
    editor.setInkKeyHeld("color", false);
    expect(editor.camera).toBe(camera);
    expect(strokesOf(editor).map(inkOf)).toEqual([DEFAULT_INK]); // the pointer had moved off the stroke
    editor.setInkKeyHeld("color", true);
    editor.pointerDown({ x: 200, y: 100 }, "secondary");
    editor.pointerMove({ x: 200, y: 101 });
    editor.pointerUp("secondary");
    editor.setInkKeyHeld("color", false);
    expect(strokesOf(editor).map(inkOf)).toEqual([red]);
    expect(editor.selection.size).toBe(1); // still selected
    expect(editor.items[0]).not.toBe(line);
    editor.undo();
    expect(editor.items).toEqual([line]);
  });

  it("gives its colour to the page on the bare page, unless it is transparent", () => {
    const editor = new Editor(viewport);
    editor.pointerMove({ x: 600, y: 500 });
    editor.setGeneralInk(red);
    editor.setInkKeyHeld("color", true);
    editor.pointerDown({ x: 600, y: 500 }, "secondary");
    editor.pointerUp("secondary");
    expect(editor.background).toBe("#ff0000");
    editor.setGeneralInk({ color: "transparent", opacity: 1 });
    editor.pointerDown({ x: 600, y: 500 }, "secondary");
    editor.pointerUp("secondary");
    editor.setInkKeyHeld("color", false);
    expect(editor.background).toBe("#ff0000");
  });

  it("is only with C and the secondary button: otherwise a button moves the view", () => {
    const pans = (key: InkKey | null, button: "secondary" | "middle"): boolean => {
      const editor = new Editor(viewport);
      const line = drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
      editor.setGeneralInk(red);
      const camera = editor.camera;
      editor.pointerMove({ x: 200, y: 100 });
      if (key !== null) editor.setInkKeyHeld(key, true);
      editor.pointerDown({ x: 200, y: 100 }, button);
      editor.pointerMove({ x: 250, y: 150 });
      editor.pointerUp(button);
      expect(editor.items).toEqual([line]);
      return editor.camera !== camera;
    };
    expect(pans(null, "secondary")).toBe(true);
    expect(pans("opacity", "secondary")).toBe(true);
    expect(pans("color", "middle")).toBe(true);
  });

  it("does nothing when the pointer has left the drawing", () => {
    const editor = new Editor(viewport);
    const line = drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    editor.setGeneralInk(red);
    editor.pointerMove({ x: 200, y: 100 });
    editor.setInkKeyHeld("color", true);
    editor.pointerDown({ x: 200, y: 100 }, "secondary");
    editor.pointerLeft();
    editor.pointerUp("secondary");
    expect(editor.items).toEqual([line]);
    expect(editor.background).toBe(DEFAULT_BACKGROUND);
  });
});

describe("the pipette", () => {
  it("out of the drawing mode, takes the ink under the pointer, or the colour of the page, for the general ink", () => {
    const editor = new Editor(viewport);
    editor.setInk(red);
    drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    editor.setInk(blue);
    editor.pointerMove({ x: 200, y: 100 });
    expect(editor.pickInk()).toBe("general");
    expect(editor.generalInk).toEqual(red);
    editor.pointerMove({ x: 200, y: 400 });
    expect(editor.pickInk()).toBe("general");
    expect(editor.generalInk).toEqual({ color: DEFAULT_BACKGROUND, opacity: 1 });
    editor.pointerLeft();
    expect(editor.pickInk()).toBeNull();
    expect(editor.ink).toEqual(blue);
  });

  it("in the drawing mode, takes it for the brush", () => {
    const editor = new Editor(viewport);
    editor.setInk(red);
    drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    editor.setInk(blue);
    editor.pointerMove({ x: 200, y: 100 });
    editor.setDrawKeyHeld(true);
    expect(editor.pickInk()).toBe("brush");
    editor.setDrawKeyHeld(false);
    expect(editor.ink).toEqual(red);
    expect(editor.generalInk).toEqual(DEFAULT_INK);
  });

  it("makes the end of the stroke being drawn glide to the ink taken", () => {
    const editor = new Editor(viewport);
    editor.setInk(red);
    drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
    editor.setInk(DEFAULT_INK);
    editor.setDrawKeyHeld(true);
    editor.pointerDown({ x: 200, y: 300 }, "primary");
    editor.pointerMove({ x: 200, y: 100 });
    expect(editor.pickInk()).toBe("brush");
    const glide = 30 * (1 + 7 * inkGap(DEFAULT_INK, red)); // as far as with C
    editor.pointerMove({ x: 200 + glide / 4, y: 100 });
    editor.pointerMove({ x: 200 + glide + 1, y: 100 });
    editor.pointerUp();
    editor.setDrawKeyHeld(false);
    expect(editor.items).toHaveLength(2);
    expect((editor.items[1] as PlacedStroke).inks?.[0]).toEqual([DEFAULT_INK, DEFAULT_INK, { color: "#400000", opacity: expect.closeTo(0.875, 9) }, red]);
  });

  it("takes nothing when B came first", () => {
    const editor = new Editor(viewport);
    editor.pointerMove({ x: 200, y: 100 });
    editor.setWidthKeyHeld(true);
    editor.setInkKeyHeld("color", true);
    expect(editor.pickInk()).toBeNull();
    expect(editor.generalInk).toEqual(DEFAULT_INK);
  });
});

describe("the page", () => {
  it("changes with B and then C, X or W, and not with V", () => {
    const editor = new Editor(viewport);
    expect(editor.background).toBe(DEFAULT_BACKGROUND);
    expect(editor.scene.background).toBe(DEFAULT_BACKGROUND);
    editor.setWidthKeyHeld(true);
    turn(editor, "color", 1);
    expect(editor.background).toBe("#000000"); // after white: black
    turn(editor, "lightness", -2);
    expect(editor.background).toBe("#333333");
    turn(editor, "hue", 1);
    expect(editor.background).toBe("#ff0000");
    turn(editor, "opacity", 1);
    expect(editor.background).toBe("#ff0000");
    turn(editor, "color", -5);
    expect(editor.background).toBe("#00ff00"); // from black, back to the first of the list: lime
    turn(editor, "color", -1);
    expect(editor.background).toBe("#ffff00"); // round to the last colour of the page: yellow, transparent is not one
    editor.setWidthKeyHeld(false);
    expect(editor.ink).toEqual(DEFAULT_INK);
    expect(editor.generalInk).toEqual(DEFAULT_INK);
    expect(editor.scene.background).toBe("#ffff00");
  });

  it("changes also in the drawing mode, and not when C came before B", () => {
    const editor = new Editor(viewport);
    editor.setDrawKeyHeld(true);
    editor.setWidthKeyHeld(true);
    turn(editor, "color", 1);
    expect(editor.background).toBe("#000000");
    editor.setWidthKeyHeld(false);
    editor.setInkKeyHeld("color", true);
    editor.setWidthKeyHeld(true);
    editor.wheel(somewhere, 100);
    editor.setWidthKeyHeld(false);
    editor.setInkKeyHeld("color", false);
    editor.setDrawKeyHeld(false);
    expect(editor.background).toBe("#000000");
    expect(editor.ink).toEqual(orange);
  });

  it("is decided at the first key of the ink: B pressed after C does not count, and B released after C still does", () => {
    const editor = new Editor(viewport);
    editor.setInkKeyHeld("color", true);
    editor.setWidthKeyHeld(true);
    editor.setInkKeyHeld("hue", true); // C.B.X.scroll: the general ink, not the page (and C, still held, leads)
    editor.wheel(somewhere, 100);
    editor.setInkKeyHeld("hue", false);
    editor.setInkKeyHeld("color", false);
    editor.setWidthKeyHeld(false);
    expect(editor.background).toBe(DEFAULT_BACKGROUND);
    expect(editor.generalInk).toEqual(orange);
    editor.setWidthKeyHeld(true);
    editor.setInkKeyHeld("color", true);
    editor.setInkKeyHeld("lightness", true);
    editor.setInkKeyHeld("color", false); // B.C.W.C^.scroll: still the page
    editor.wheel(somewhere, 100);
    editor.setInkKeyHeld("lightness", false);
    editor.setWidthKeyHeld(false);
    expect(editor.background).toBe("#e6e6e6");
    // then, in the drawing mode, the swatch shows the brush again
    editor.pointerMove({ x: 200, y: 200 });
    editor.setDrawKeyHeld(true);
    expect(editor.scene.swatch?.ink).toEqual(DEFAULT_INK);
    editor.setDrawKeyHeld(false);
  });

  it("comes back with a saved drawing, and stays when a file is added", () => {
    const editor = new Editor(viewport);
    editor.restore({ items: [], view: createCamera(), background: "#123456" });
    expect(editor.background).toBe("#123456");
    editor.addDrawing({ items: [], view: createCamera(), background: "#ffffff" });
    expect(editor.background).toBe("#123456");
    editor.restore({ items: [], view: createCamera() });
    expect(editor.background).toBe(DEFAULT_BACKGROUND);
  });
});

describe("an invisible stroke", () => {
  it("can still be clicked where its ink is", () => {
    for (const ink of [{ color: "transparent", opacity: 1 }, { color: "#ff0000", opacity: 0 }]) {
      const editor = new Editor(viewport);
      editor.setInk(ink);
      const line = drawLine(editor, { x: 100, y: 100 }, { x: 300, y: 100 });
      expect(editor.pointsAtObject({ x: 200, y: 100 })).toBe(true);
      editor.pointerDown({ x: 200, y: 100 }, "primary");
      editor.pointerUp();
      expect([...editor.selection]).toEqual([line]);
    }
  });
});
