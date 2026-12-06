import { describe, expect, it } from "vitest";
import { type ScreenPoint, type Viewport, createCamera, log2Scale, screenToWorld, worldToScreen, zoomAt } from "@eurekanvas/engine";
import { Editor, ZOOM_ANIMATION_MS } from "./editor";

const viewport: Viewport = { width: 1280, height: 720 };

function animated(): Editor {
  const editor = new Editor(viewport);
  editor.setZoomMode("animated");
  return editor;
}

describe("the animated zoom", () => {
  it("is not the default, and M-style switching is kept by the editor", () => {
    const editor = new Editor(viewport);
    expect(editor.zoomMode).toBe("instant");
    editor.setZoomMode("animated");
    expect(editor.zoomMode).toBe("animated");
  });

  it("glides to exactly where a notch at once would have put the view", () => {
    const editor = animated();
    const start = editor.camera;
    const p: ScreenPoint = { x: 300.5, y: 200.25 };
    editor.wheel(p, -100, {}, 1000);
    expect(editor.camera).toBe(start); // nothing yet
    expect(editor.isZoomAnimating).toBe(true);
    expect(editor.tick(1000 + ZOOM_ANIMATION_MS / 2)).toBe(true);
    const half = log2Scale(editor.camera) - log2Scale(start);
    expect(half).toBeGreaterThan(0.6 * Math.log2(1.2)); // eased: most of it in the first half
    expect(half).toBeLessThan(Math.log2(1.2));
    expect(editor.tick(1000 + ZOOM_ANIMATION_MS)).toBe(false);
    expect(editor.camera).toEqual(zoomAt(start, viewport, p, 1.2));
    expect(editor.isZoomAnimating).toBe(false);
    expect(editor.tick(5000)).toBe(false);
  });

  it("keeps the point under the pointer where it is during the glide", () => {
    const editor = animated();
    const p: ScreenPoint = { x: 900, y: 600 };
    const start = editor.camera;
    const under = screenToWorld(start, viewport, p);
    editor.wheel(p, -100, {}, 0);
    editor.tick(40);
    expect(log2Scale(editor.camera)).toBeGreaterThan(log2Scale(start));
    const seen = worldToScreen(editor.camera, viewport, under);
    expect(seen.x).toBeCloseTo(p.x, 6);
    expect(seen.y).toBeCloseTo(p.y, 6);
  });

  it("adds notches during a glide, and ends where they would have put the view one after the other", () => {
    const editor = animated();
    const start = editor.camera;
    const [a, b] = [{ x: 100, y: 100 }, { x: 1000, y: 500 }];
    editor.wheel(a, -100, {}, 0);
    editor.tick(50);
    editor.wheel(b, -100, {}, 60);
    editor.tick(100);
    editor.wheel(b, 100, { shift: true }, 120); // with Shift: by 2 exactly
    expect(editor.tick(120 + ZOOM_ANIMATION_MS)).toBe(false);
    expect(editor.camera).toEqual(zoomAt(zoomAt(zoomAt(start, viewport, a, 1.2), viewport, b, 1.2), viewport, b, 0.5));
  });

  it("goes as far but does not jump when something else moved the view meanwhile, and stops at a jump of the view", () => {
    const editor = animated();
    const start = editor.camera;
    editor.wheel({ x: 640, y: 360 }, -100, {}, 0);
    editor.tick(50);
    editor.moveCamera(30, 0);
    editor.tick(ZOOM_ANIMATION_MS);
    expect(log2Scale(editor.camera) - log2Scale(start)).toBeCloseTo(Math.log2(1.2), 9);
    expect(editor.camera).not.toEqual(zoomAt(start, viewport, { x: 640, y: 360 }, 1.2));
    editor.wheel({ x: 640, y: 360 }, -100, {}, 1000);
    editor.resetView();
    expect(editor.isZoomAnimating).toBe(false);
    expect(editor.camera).toEqual(createCamera());
  });

  it("ends where it was going when the mode changes, and zooms at once after", () => {
    const editor = animated();
    const start = editor.camera;
    const p = { x: 640, y: 360 };
    editor.wheel(p, -100, {}, 0);
    editor.setZoomMode("instant");
    expect(editor.camera).toEqual(zoomAt(start, viewport, p, 1.2));
    editor.wheel(p, -100, {}, 10);
    expect(editor.camera).toEqual(zoomAt(zoomAt(start, viewport, p, 1.2), viewport, p, 1.2));
  });

  it("goes on through a sideways scroll, to exactly where it was going", () => {
    const editor = animated();
    const start = editor.camera;
    const c = { x: 640, y: 360 };
    editor.wheel(c, -100, {}, 0);
    editor.tick(30);
    editor.wheel(c, 0, {}, 40); // nothing to zoom
    expect(editor.isZoomAnimating).toBe(true);
    editor.tick(ZOOM_ANIMATION_MS);
    expect(editor.camera).toEqual(zoomAt(start, viewport, c, 1.2));
  });

  for (const tickBetween of [false, true]) {
    it(`starts a notch from the view as it is when it was moved during a glide${tickBetween ? ", after a frame" : ""}`, () => {
      const editor = animated();
      const start = editor.camera;
      const c = { x: 640, y: 360 };
      editor.wheel(c, -100, {}, 0);
      editor.tick(30);
      editor.moveCamera(30, 0);
      if (tickBetween) editor.tick(40);
      editor.wheel(c, -100, {}, 50);
      editor.tick(50 + ZOOM_ANIMATION_MS);
      expect(log2Scale(editor.camera) - log2Scale(start)).toBeCloseTo(2 * Math.log2(1.2), 9); // the rest of the first notch, and the second
      expect(editor.camera).not.toEqual(zoomAt(zoomAt(start, viewport, c, 1.2), viewport, c, 1.2)); // the move is kept
    });
  }
});
