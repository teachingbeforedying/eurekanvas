import { describe, expect, it } from "vitest";
import { type Viewport, createCamera, zoomAt } from "./camera";
import {
  DEFAULT_BACKGROUND,
  DEFAULT_INK,
  type Drawing,
  type Item,
  drawingFromJSON,
  drawingToJSON,
  inkOf,
  isGroup,
  itemStrokes,
  mixInks,
  sameInk,
  withInk,
  withPointInks,
  withTransform,
} from "./drawing";
import { dyadic, fromNumber } from "./dyadic";
import { type Stroke, StrokeRecorder, strokeToJSON } from "./stroke";
import { createTransform } from "./transform";

const viewport: Viewport = { width: 1280, height: 720 };

/** A short stroke across two levels, starting at (x, 0). */
function small(x = 0): Stroke {
  const recorder = new StrokeRecorder();
  recorder.addPoint({ x: fromNumber(x), y: fromNumber(0) }, 0);
  recorder.addPoint({ x: fromNumber(x + 1), y: fromNumber(0) }, 0);
  recorder.addPoint({ x: fromNumber(x + 1.5), y: fromNumber(0) }, 1);
  return recorder.stroke;
}

/** A stroke drawn while zooming in about 600 levels, inside nested groups, and the view at the end of it. */
function deep(): Drawing {
  const recorder = new StrokeRecorder();
  let camera = createCamera();
  for (let i = 0; i < 3000; i++) {
    const p = { x: 640 + 200 * Math.cos(i * 0.05), y: 360 + 200 * Math.sin(i * 0.05) };
    camera = zoomAt(camera, viewport, p, 1.15);
    recorder.addScreenPoint(camera, viewport, p, 3);
  }
  const nested: Item = { items: [small(10), { items: [recorder.stroke, small(20)] }] };
  return { items: [small(), nested], view: camera };
}

/** A fresh, mutable copy of the valid JSON form of a small drawing: a stroke, then a group of two strokes. */
function valid() {
  const drawing: Drawing = {
    items: [small(), { items: [small(5), small(7)] }],
    view: createCamera({ center: { x: dyadic(3n, 4), y: dyadic(-5n, 700) }, zLevel: 12, factor: 1.5 }),
  };
  return JSON.parse(JSON.stringify(drawingToJSON(drawing))) as {
    format: unknown;
    version: unknown;
    view: { center: { x: unknown; y: unknown }; zLevel: unknown; factor: unknown };
    items: unknown[];
    [extra: string]: unknown;
  };
}

describe("objects and groups", () => {
  it("lists the strokes of an object in drawing order, through nested groups", () => {
    const [a, b, c] = [small(1), small(2), small(3)];
    expect(itemStrokes(a)).toEqual([a]);
    expect(itemStrokes({ items: [a, { items: [b, c] }] })).toEqual([a, b, c]);
    expect(isGroup(a)).toBe(false);
    expect(isGroup({ items: [a] })).toBe(true);
  });
});

describe("drawing JSON form", () => {
  it("has the documented shape", () => {
    const stroke = small();
    expect(drawingToJSON({ items: [stroke, { items: [stroke] }], view: createCamera() })).toEqual({
      format: "eurekanvas/drawing",
      version: 3,
      view: { center: { x: "0/2^0", y: "0/2^0" }, zLevel: 0, factor: 1, angle: 0, mirror: false },
      items: [strokeToJSON(stroke), { group: [strokeToJSON(stroke)] }],
    });
  });

  it("keeps the transforms of strokes and groups, exactly, and writes none for an object without one", () => {
    const center = { x: dyadic(5n, 900), y: dyadic(-3n, 2) }; // a pivot far deeper than a number could tell
    const turned = withTransform(small(1), createTransform({ origin: center, position: { x: dyadic(7n, 3), y: dyadic(1n, 0) }, angle: 37.5, zLevel: -4, factor: 1.25 }));
    const mirrored: Item = withTransform({ items: [turned, small(2)] }, createTransform({ origin: center, mirror: true, angle: 270 }));
    const drawing: Drawing = { items: [mirrored, small(3)], view: createCamera() };
    const json = JSON.parse(JSON.stringify(drawingToJSON(drawing)));
    expect(drawingFromJSON(json)).toEqual(drawing);
    expect(json.items[0].transform).toEqual({
      origin: { x: "5/2^900", y: "-3/2^2" },
      position: { x: "5/2^900", y: "-3/2^2" },
      zLevel: 0,
      factor: 1,
      angle: 270,
      mirror: true,
    });
    expect("transform" in json.items[1]).toBe(false);
  });

  it("rejects a transform that does not match the format", () => {
    const good = { origin: { x: "0/2^0", y: "0/2^0" }, position: { x: "1/2^0", y: "0/2^0" }, zLevel: 0, factor: 1, angle: 0, mirror: false };
    const broken: Record<string, unknown>[] = [
      { ...good, origin: { x: 0, y: "0/2^0" } },
      { ...good, position: "here" },
      { ...good, zLevel: 0.5 },
      { ...good, factor: 0 },
      { ...good, angle: Number.NaN },
      { ...good, mirror: "no" },
    ];
    const json = valid();
    Object.assign(json.items[0] as object, { transform: good });
    expect(drawingFromJSON(JSON.parse(JSON.stringify(json))).items[0]?.transform).toEqual(createTransform({ position: { x: dyadic(1n), y: dyadic(0n) } }));
    for (const transform of broken) {
      Object.assign(json.items[0] as object, { transform });
      expect(() => drawingFromJSON(JSON.parse(JSON.stringify(json)))).toThrow(SyntaxError);
    }
  });

  it("keeps the angle of the view, and reads a view without one as straight", () => {
    const turned: Drawing = { items: [small()], view: createCamera({ zLevel: 2, angle: 37.5 }) };
    expect(drawingFromJSON(JSON.parse(JSON.stringify(drawingToJSON(turned))))).toEqual(turned);
    const json = valid();
    delete (json.view as { angle?: unknown }).angle;
    expect(drawingFromJSON(json).view.angle).toBe(0);
    Object.assign(json.view, { angle: -90 });
    expect(drawingFromJSON(json).view.angle).toBe(270);
    Object.assign(json.view, { angle: "90" });
    expect(() => drawingFromJSON(json)).toThrow(SyntaxError);
  });

  it("keeps the mirror of the view, and reads a view without one as not mirrored", () => {
    const mirrored: Drawing = { items: [small()], view: createCamera({ angle: 180, mirror: true }) };
    expect(drawingFromJSON(JSON.parse(JSON.stringify(drawingToJSON(mirrored))))).toEqual(mirrored);
    const json = valid();
    delete (json.view as { mirror?: unknown }).mirror;
    expect(drawingFromJSON(json).view.mirror).toBe(false);
    Object.assign(json.view, { mirror: true });
    expect(drawingFromJSON(json).view.mirror).toBe(true);
    Object.assign(json.view, { mirror: "true" });
    expect(() => drawingFromJSON(json)).toThrow(SyntaxError);
  });

  it("keeps the ink of a stroke, and writes none for a stroke without one", () => {
    const red = withInk(small(1), { color: "#ff0000", opacity: 0.5 });
    const hidden = withInk(small(2), { color: "transparent", opacity: 1 });
    const drawing: Drawing = { items: [red, { items: [hidden, small(3)] }], view: createCamera() };
    const json = JSON.parse(JSON.stringify(drawingToJSON(drawing)));
    expect(drawingFromJSON(json)).toEqual(drawing);
    expect(json.items[0]).toMatchObject({ format: "eurekanvas/stroke", color: "#ff0000", opacity: 0.5 });
    expect(json.items[1].group[0]).toMatchObject({ color: "transparent", opacity: 1 });
    expect("color" in json.items[1].group[1] || "opacity" in json.items[1].group[1]).toBe(false);
    expect(inkOf(small())).toEqual(DEFAULT_INK);
    expect(DEFAULT_INK).toEqual({ color: "#000000", opacity: 1 });
  });

  it("reads an ink with only one of its fields, in either case, and rejects one that does not match the format", () => {
    const json = valid();
    Object.assign(json.items[0] as object, { opacity: 0.25 });
    expect(inkOf(drawingFromJSON(json).items[0] as Stroke)).toEqual({ color: "#000000", opacity: 0.25 });
    Object.assign(json.items[0] as object, { opacity: undefined, color: "#00FF7f" });
    expect(inkOf(drawingFromJSON(JSON.parse(JSON.stringify(json))).items[0] as Stroke)).toEqual({ color: "#00ff7f", opacity: 1 });
    const colors = ["red", "#fff", "#00ff7g", "#ff00001", " #ff0000", "#ff0000 ", 0].map((color) => ({ color }));
    for (const broken of [...colors, { opacity: -0.1 }, { opacity: 1.5 }, { opacity: "1" }]) {
      const copy = valid();
      Object.assign(copy.items[0] as object, broken);
      expect(() => drawingFromJSON(copy)).toThrow(SyntaxError);
    }
    // a group has no ink: a colour there is an unknown field
    const group = valid();
    Object.assign(group.items[1] as object, { color: "red" });
    expect(isGroup(drawingFromJSON(group).items[1] as Item)).toBe(true);
  });

  it("keeps the ink of each point of a stroke whose ink changes along it, as the list of the changes", () => {
    const stroke = small(1); // two sections: 2 points, then 2 points (the junction, then the last one)
    const [black, red, half] = [{ color: "#000000", opacity: 1 }, { color: "#ff0000", opacity: 1 }, { color: "#ff0000", opacity: 0.5 }];
    const graded = withPointInks(stroke, [
      [black, red],
      [red, half],
    ]);
    const drawing: Drawing = { items: [graded], view: createCamera() };
    const json = JSON.parse(JSON.stringify(drawingToJSON(drawing)));
    expect(json.items[0]).toMatchObject({ color: "#000000", opacity: 1, inks: [[0, 1, "#ff0000", 1], [1, 1, "#ff0000", 0.5]] });
    expect(drawingFromJSON(json)).toEqual(drawing);
    // the same ink at every point is one ink
    expect(withPointInks(stroke, [[red, red], [red, red]])).toEqual(withInk(stroke, red));
    expect(withInk(graded, black).inks).toBeUndefined();
  });

  it("rejects changes of ink that do not match the format", () => {
    const changes = (inks: unknown) => {
      const json = valid();
      Object.assign(json.items[0] as object, { color: "#000000", inks });
      return () => drawingFromJSON(JSON.parse(JSON.stringify(json)));
    };
    expect(changes([[0, 1, "#ff0000", 1]])).not.toThrow();
    expect(changes([])).not.toThrow();
    for (const broken of [
      "red",
      [[0, 1, "#ff0000"]],
      [[0, 1, "#ff0000", 1, "more"]],
      [[0, 0, "#ff0000", 1]],
      [[0, 1.5, "#ff0000", 1]],
      [[0, 9, "#ff0000", 1]],
      [[3, 0, "#ff0000", 1]],
      [[-1, 0, "#ff0000", 1]],
      [[0, 1, "red", 1]],
      [[0, 1, "#ff0000", 2]],
      [[1, 0, "#ff0000", 1], [0, 1, "#00ff00", 1]],
      [[0, 1, "#ff0000", 1], [0, 1, "#00ff00", 1]],
    ]) {
      expect(changes(broken)).toThrow(SyntaxError);
    }
    // without a colour: black at first
    const black = valid();
    Object.assign(black.items[0] as object, { inks: [[0, 1, "#ff0000", 1]] });
    expect((drawingFromJSON(black).items[0] as Stroke & { inks?: unknown }).inks).toEqual([
      [{ color: "#000000", opacity: 1 }, { color: "#ff0000", opacity: 1 }],
      [{ color: "#ff0000", opacity: 1 }, { color: "#ff0000", opacity: 1 }],
    ]);
    // read: the ink from each change on
    const json = valid();
    Object.assign(json.items[0] as object, { color: "#000000", inks: [[1, 0, "#FF0000", 0.5]] });
    expect((drawingFromJSON(json).items[0] as Stroke & { inks?: unknown }).inks).toEqual([
      [{ color: "#000000", opacity: 1 }, { color: "#000000", opacity: 1 }],
      [{ color: "#ff0000", opacity: 0.5 }, { color: "#ff0000", opacity: 0.5 }],
    ]);
  });

  it("keeps the colour of the page, and reads a drawing without one as white", () => {
    const black: Drawing = { items: [small()], view: createCamera(), background: "#000000" };
    const json = JSON.parse(JSON.stringify(drawingToJSON(black)));
    expect(json.background).toBe("#000000");
    expect(drawingFromJSON(json)).toEqual(black);
    const plain = valid();
    expect("background" in drawingToJSON(drawingFromJSON(plain))).toBe(false);
    expect(drawingFromJSON(plain).background).toBeUndefined();
    expect(DEFAULT_BACKGROUND).toBe("#ffffff");
    Object.assign(plain, { background: "#AbCdEf" });
    expect(drawingFromJSON(plain).background).toBe("#abcdef");
    for (const background of ["transparent", "white", "#ffff", "#ff00001", "x#ff0000", 0]) {
      Object.assign(plain, { background });
      expect(() => drawingFromJSON(plain)).toThrow(SyntaxError);
    }
  });

  it("round-trips nested groups and a stroke 600 levels deep, exactly, through real JSON text", () => {
    const drawing = deep();
    expect(drawing.view.zLevel).toBeGreaterThan(590);
    const text = JSON.stringify(drawingToJSON(drawing)); // would throw if a BigInt slipped in
    expect(drawingFromJSON(JSON.parse(text))).toEqual(drawing);
  });

  it("reads version 1, whose strokes become objects of their own", () => {
    const view = { center: { x: "0/2^0", y: "0/2^0" }, zLevel: 3, factor: 1 };
    const [a, b] = [small(1), small(2)];
    const old = { format: "eurekanvas/drawing", version: 1, view, strokes: [strokeToJSON(a), strokeToJSON(b)] };
    expect(drawingFromJSON(JSON.parse(JSON.stringify(old)))).toEqual({ items: [a, b], view: createCamera({ zLevel: 3 }) });
  });

  it("accepts unknown extra fields, and a factor outside [1, 2) that it brings back into it", () => {
    const json = valid();
    json["author"] = "someone";
    Object.assign(json.view, { rotation: 0 });
    Object.assign(json.items[1] as object, { name: "two strokes" });
    expect(drawingFromJSON(json)).toEqual(drawingFromJSON(valid()));
    json.view.factor = 3; // 3 x 2^12 is 1.5 x 2^13
    json.view.zLevel = 12;
    const view = drawingFromJSON(json).view;
    expect(view.factor).toBe(1.5);
    expect(view.zLevel).toBe(13);
  });

  it("rejects anything that does not match the format", () => {
    const rejected: Record<string, (json: ReturnType<typeof valid>) => void> = {
      "wrong format": (j) => void (j.format = "eurekanvas/stroke"),
      "unknown version": (j) => void (j.version = 4),
      "no view": (j) => void delete (j as { view?: unknown }).view,
      "center that is not text": (j) => void (j.view.center.x = 3),
      "center that is not a dyadic": (j) => void (j.view.center.y = "abc"),
      "non-integer zLevel": (j) => void (j.view.zLevel = 1.5),
      "zLevel that is not a number": (j) => void (j.view.zLevel = "12"),
      "factor of zero": (j) => void (j.view.factor = 0),
      "negative factor": (j) => void (j.view.factor = -1.5),
      "factor that is not finite": (j) => void (j.view.factor = Number.POSITIVE_INFINITY),
      "factor that is not a number": (j) => void (j.view.factor = "1.5"),
      "items is not an array": (j) => void (j.items = {} as never),
      "a stroke that is not valid": (j) => void (j.items[0] = { format: "eurekanvas/stroke", version: 1, sections: {} }),
      "an empty group": (j) => void (j.items[1] = { group: [] }),
      "a group that is not an array": (j) => void (j.items[1] = { group: {} }),
      "an invalid stroke inside a group": (j) => void (j.items[1] = { group: [{ group: [{ sections: [] }] }] }),
      "an object that is neither": (j) => void (j.items[1] = { name: "nothing" }),
      "version 2 with strokes instead of items": (j) => void delete (j as { items?: unknown }).items,
    };
    for (const [name, corrupt] of Object.entries(rejected)) {
      const json = valid();
      corrupt(json);
      expect(() => drawingFromJSON(json), name).toThrow(SyntaxError);
    }
    for (const notAnObject of [null, 5, "text", [], undefined]) {
      expect(() => drawingFromJSON(notAnObject)).toThrow(SyntaxError);
    }
  });

  it("says which object is not valid, down into groups", () => {
    const json = valid();
    json.items.push({ group: [strokeToJSON(small()), { format: "eurekanvas/stroke", version: 7, sections: [] }] });
    expect(() => drawingFromJSON(json)).toThrow(/item 2\.1: .*version 7/);
  });
});

describe("mixInks", () => {
  it("mixes the colours and the opacities in a straight line", () => {
    const [black, orange] = [{ color: "#000000", opacity: 1 }, { color: "#ffa500", opacity: 0.5 }];
    expect(mixInks(black, orange, 0)).toBe(black);
    expect(mixInks(black, orange, 1)).toBe(orange);
    expect(mixInks(black, orange, -1)).toBe(black);
    expect(mixInks(black, orange, 2)).toBe(orange);
    expect(mixInks(black, orange, 0.5)).toEqual({ color: "#805300", opacity: 0.75 });
    expect(mixInks({ color: "#ff0000", opacity: 1 }, { color: "#0000ff", opacity: 1 }, 0.5)).toEqual({ color: "#800080", opacity: 1 });
  });

  it("gives a transparent end the colour of the other one, with no opacity", () => {
    const red = { color: "#ff0000", opacity: 1 };
    const hidden = { color: "transparent", opacity: 1 };
    expect(mixInks(hidden, red, 0.25)).toEqual({ color: "#ff0000", opacity: 0.25 });
    expect(mixInks(red, hidden, 0.25)).toEqual({ color: "#ff0000", opacity: 0.75 });
    expect(mixInks(hidden, hidden, 0.5)).toBe(hidden);
    expect(sameInk(red, { color: "#ff0000", opacity: 1 })).toBe(true);
    expect(sameInk(red, { color: "#ff0000", opacity: 0.9 })).toBe(false);
    expect(sameInk(red, { color: "#ff0001", opacity: 1 })).toBe(false);
  });
});
