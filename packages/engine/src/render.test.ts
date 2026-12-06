import { describe, expect, it } from "vitest";
import { type Point, type Viewport, createCamera } from "./camera";
import { DEFAULT_INK, withInk, withPointInks, withTransform } from "./drawing";
import { fromNumber } from "./dyadic";
import { placedAlone, placedSections, projectSection } from "./placement";
import { createTransform } from "./transform";
import { type SelectionOptions, selectDrawableSections } from "./render";
import { type Section, type Stroke, StrokeRecorder, pointWorld } from "./stroke";
import type { Camera } from "./camera";
import { at } from "./test-utils";

// With the default camera (level 0, centre at the world origin), world point (x, y) is at screen (640 + x, 360 + y).
const viewport: Viewport = { width: 1280, height: 720 };

function pt(x: number, y: number): Point {
  return { x: fromNumber(x), y: fromNumber(y) };
}

function stroke(points: readonly (readonly [number, number])[], zLevel = 0, width = 1): Stroke {
  const recorder = new StrokeRecorder();
  for (const [x, y] of points) recorder.addPoint(pt(x, y), zLevel, width);
  return recorder.stroke;
}

/** The sections of strokes drawn without any transform, chosen for drawing. */
function select(strokes: readonly Stroke[], camera: Camera, viewport: Viewport, options?: SelectionOptions) {
  return selectDrawableSections(strokes.flatMap((s) => s.sections.map((section) => placedAlone(section))), camera, viewport, options);
}

describe("selectDrawableSections", () => {
  const camera = createCamera();

  it("keeps a section on the screen, with its projection", () => {
    const visible = stroke([[0, 0], [50, 20]]);
    const drawable = select([visible], camera, viewport);
    expect(drawable).toHaveLength(1);
    expect(at(drawable, 0).placed.section).toBe(at(visible.sections, 0));
    expect(at(drawable, 0).projection).toEqual(projectSection(placedAlone(at(visible.sections, 0)), camera, viewport));
  });

  it("leaves out a section that is entirely off the screen, and keeps one that is partly on it", () => {
    expect(select([stroke([[5000, 5000], [5100, 5000]])], camera, viewport)).toEqual([]);
    expect(select([stroke([[-2000, 0], [0, 0]])], camera, viewport)).toHaveLength(1);
  });

  it("counts the thickness of the stroke: a thick stroke just off the screen can reach into it", () => {
    // the screen ends at x = 640 in world units; this dot is centred 30 units beyond
    expect(select([stroke([[670, 0]], 0, 100)], camera, viewport)).toHaveLength(1); // reaches 620
    expect(select([stroke([[670, 0]], 0, 10)], camera, viewport)).toEqual([]); // reaches 665
  });

  it("leaves out sections that are too small to see, unless asked not to", () => {
    // at level 10 a world unit is 1024 local units: this section is 0.25 world unit long, and the camera
    // at level 0 shows a local unit as 2^-10 pixel, so it is a quarter of a pixel
    const tiny = stroke([[0, 0], [0.25, 0]], 10);
    expect(select([tiny], camera, viewport)).toEqual([]);
    expect(select([tiny], camera, viewport, { minPixels: 0 })).toHaveLength(1);
    const small = stroke([[0, 0], [1, 0]], 10); // one pixel
    expect(select([small], camera, viewport)).toHaveLength(1);
  });

  it("draws a section however deep the camera is, unless asked for a limit", () => {
    const section = at(stroke([[0, 0], [10, 0]]).sections, 0);
    const wide: Stroke = { sections: [section] };
    const centre = pointWorld(section, 0);
    const atGap = (gap: number) => createCamera({ center: centre, zLevel: gap });
    for (const gap of [24, 25, 100, 1100, 5000]) expect(select([wide], atGap(gap), viewport)).toHaveLength(1);
    expect(select([wide], atGap(10), viewport, { maxLevelGap: 5 })).toEqual([]);
    expect(select([wide], atGap(5), viewport, { maxLevelGap: 5 })).toHaveLength(1);
    expect(select([wide], atGap(30), viewport, { maxLevelGap: 5 })).toEqual([]); // a limit holds for far sections too
  });

  it("gives its ink cut to the screen for a section that reaches too far for the canvas, and a projection otherwise", () => {
    // 1000 local units long: seen 14 levels deeper it reaches 1000 * 2^14 = 16 million pixels
    const long = stroke([[0, 0], [1000, 0]]);
    const centre = pointWorld(at(long.sections, 0), 1);
    const at14 = createCamera({ center: centre, zLevel: 14 });
    const at6 = createCamera({ center: centre, zLevel: 6 });
    const far = at(select([long], at14, viewport), 0);
    expect(far.projection).toBeNull();
    expect(far.outline?.length).toBeGreaterThan(0);
    const near = at(select([long], at6, viewport), 0); // 64 thousand pixels
    expect(near.outline).toBeNull();
    expect(near.projection).not.toBeNull();
    expect(at(select([long], at14, viewport, { maxReachPixels: 1e9 }), 0).projection).not.toBeNull();
    // a short section keeps its projection from deeper: 10 local units at 18 levels is 2.6 million pixels
    const short = stroke([[0, 0], [10, 0]]);
    const shortCentre = pointWorld(at(short.sections, 0), 1);
    expect(at(select([short], createCamera({ center: shortCentre, zLevel: 18 }), viewport), 0).projection).not.toBeNull();
    // and what is not on the screen is left out on both routes
    expect(select([long], createCamera({ center: pt(0, 5000), zLevel: 14 }), viewport)).toEqual([]);
    expect(select([long], createCamera({ center: pt(0, 5000), zLevel: 6 }), viewport)).toEqual([]);
  });

  it("says when a section is a background: its ink as thick as the shorter side of the screen", () => {
    // 2 units thick: 720 pixels, the height of the screen, needs a scale of 360
    const line = stroke([[-10, 0], [10, 0]], 0, 2);
    const background = (camera: Camera) => at(select([line], camera, viewport), 0).background;
    expect(background(createCamera({ zLevel: 8, factor: 1.40625 }))).toBe(true); // exactly 720
    expect(background(createCamera({ zLevel: 8, factor: 1.4 }))).toBe(false);
    expect(background(createCamera({ zLevel: 30 }))).toBe(true);
    expect(background(camera)).toBe(false);
    const square: Viewport = { width: 800, height: 2000 };
    expect(at(select([line], createCamera({ zLevel: 8, factor: 1.5625 }), square), 0).background).toBe(true); // 800, the width
  });

  it("is no background where only its box touches the screen, not its ink: the empty middle of a thick ring", () => {
    // a ring of radius 100, 10 units thick; at a scale of 128 its ink is 1280 pixels thick, its hole 24 320 pixels wide
    const ring = stroke(Array.from({ length: 65 }, (_, i) => [100 * Math.cos((i * Math.PI) / 32), 100 * Math.sin((i * Math.PI) / 32)] as const), 0, 10);
    const middle = select([ring], createCamera({ zLevel: 7 }), viewport);
    expect(middle).toHaveLength(1); // its box holds the screen: it is drawn
    expect(at(middle, 0).projection).not.toBeNull(); // close enough to be drawn as it is
    expect(at(middle, 0).background).toBe(false);
    expect(at(select([ring], createCamera({ center: pt(100, 0), zLevel: 7 }), viewport), 0).background).toBe(true); // on its ink
  });

  it("finds what a turned view brings onto the screen", () => {
    const below = stroke([[0, 400], [0, 500]]); // below the screen in a straight view
    expect(select([below], camera, viewport)).toEqual([]);
    const quarter = createCamera({ angle: 90 }); // the world's y axis points to the left: from x = 240 to 140
    expect(select([below], quarter, viewport)).toHaveLength(1);
    // a box of 0.45 pixel: too small straight, but its turned box is 0.64 pixel wide
    const speck = stroke([[0, 0], [0.35, 0.35]], 0, 0.1);
    expect(select([speck], camera, viewport)).toEqual([]);
    expect(select([speck], createCamera({ angle: 45 }), viewport)).toHaveLength(1);
  });

  it("leaves out a section too small to be placed, instead of failing", () => {
    const far = stroke([[0, 0], [10, 0]]);
    expect(select([far], createCamera({ zLevel: -1100 }), viewport)).toEqual([]);
  });

  it("keeps the drawing order across strokes and sections", () => {
    const first = stroke([[0, 0], [10, 0], [20, 0]]);
    const second = stroke([[0, 5], [10, 5]], 0);
    // a stroke that goes through two levels has two sections
    const recorder = new StrokeRecorder();
    recorder.addPoint(pt(0, 10), 0);
    recorder.addPoint(pt(10, 10), 0);
    recorder.addPoint(pt(20, 10), 1);
    const third = recorder.stroke;
    expect(third.sections).toHaveLength(2);

    const drawable = select([first, second, third], camera, viewport);
    expect(drawable.map((d) => d.placed.section)).toEqual([
      ...first.sections,
      ...second.sections,
      ...third.sections,
    ]);
  });

  it("gives the same answer when asked again, and handles an empty scene", () => {
    const strokes = [stroke([[0, 0], [30, 30]])];
    const once = select(strokes, camera, viewport);
    expect(select(strokes, camera, viewport)).toEqual(once);
    expect(select([], camera, viewport)).toEqual([]);
    expect(select([{ sections: [] }], camera, viewport)).toEqual([]);
  });
});

describe("the ink of placed sections", () => {
  /** A stroke drawn over two levels: two sections. */
  function twoLevels(): Stroke {
    const recorder = new StrokeRecorder();
    recorder.addPoint(pt(0, 0), 0, 2);
    recorder.addPoint(pt(10, 0), 0, 2);
    recorder.addPoint(pt(12, 0), 1, 2);
    return recorder.stroke;
  }
  const red = { color: "#ff0000", opacity: 0.5 };

  it("comes from the stroke, and the sections of a stroke share what stands for it", () => {
    const a = withInk(twoLevels(), red);
    const b = withTransform(twoLevels(), createTransform({ origin: pt(0, 0), angle: 90 }));
    const sections = placedSections({ items: [a, b] });
    expect(sections).toHaveLength(4);
    expect(sections.map((placed) => placed.ink)).toEqual([red, red, DEFAULT_INK, DEFAULT_INK]);
    [a, a, b, b].forEach((owner, i) => expect(sections[i]?.owner).toBe(owner));
  });

  it("is remembered with the section, and a new ink makes a new placed section", () => {
    const a = withInk(twoLevels(), red);
    const section = at(a.sections, 0);
    expect(placedSections(a)[0]).toBe(placedAlone(section, red, a));
    const blue = withInk(a, { color: "#0000ff", opacity: 1 });
    expect(placedSections(blue)[0]).not.toBe(placedSections(a)[0]);
    expect(placedSections(blue)[0]?.ink).toEqual({ color: "#0000ff", opacity: 1 });
    expect(placedAlone(section)).toMatchObject({ ink: DEFAULT_INK, owner: section });
    // the same section and ink in another stroke (a copy, say) is another placed section
    const other = {};
    expect(placedAlone(section, red, other).owner).toBe(other);
    expect(placedAlone(section, red, a).owner).toBe(a);
  });
});

describe("the inks of the points of placed sections", () => {
  it("come with each section, when the ink changes along the stroke, and change the placed section", () => {
    const recorder = new StrokeRecorder();
    recorder.addPoint(pt(0, 0), 0, 2);
    recorder.addPoint(pt(10, 0), 0, 2);
    recorder.addPoint(pt(12, 0), 1, 2);
    const stroke = recorder.stroke;
    const [black, red] = [DEFAULT_INK, { color: "#ff0000", opacity: 1 }];
    const graded = withPointInks(stroke, [[black, black], [black, red]]);
    const sections = placedSections(graded);
    expect(sections.map((placed) => placed.inks)).toEqual([[black, black], [black, red]]);
    expect(sections[0]?.ink).toBe(black);
    const turned = placedSections(withTransform(graded, createTransform({ origin: pt(0, 0), angle: 90 })));
    expect(turned.map((placed) => placed.inks)).toEqual([[black, black], [black, red]]);
    expect(placedSections(withInk(stroke, red)).map((placed) => placed.inks)).toEqual([undefined, undefined]);
    // the same section, ink and owner with other inks: another placed section
    const section = stroke.sections[0] as Section;
    const inks = [black, red];
    expect(placedAlone(section, black, graded, inks)).toBe(placedAlone(section, black, graded, inks));
    expect(placedAlone(section, black, graded, [black, red])).not.toBe(placedAlone(section, black, graded, inks));
  });
});
