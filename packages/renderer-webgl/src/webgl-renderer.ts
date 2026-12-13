import {
  DEFAULT_BACKGROUND,
  type DrawableFill,
  type DrawableSection,
  type Ink,
  type PolygonCorner,
  type Renderer,
  type Scene,
  type Section,
  type SectionProjection,
  type Viewport,
  arcChords,
  selectDrawableFills,
  selectDrawableSections,
  strokePolygons,
} from "@eurekanvas/engine";
import { type Paint, Painter, type Rgba, fanTriangles } from "./gl";
import { type MarkColors, marksOf } from "./marks";
import { type InkGradient, type Piece, nearPieces, polygonsOf, screenPieces } from "./pieces";

export interface WebGLRendererOptions {
  /** Colour of the ring around the selected ink, of the frame around it, and of the rectangle dragged from left to right. Default: blue. */
  readonly selectionColor?: string;
  /** Colour of the rectangle dragged from right to left, which takes what it touches. Default: green. */
  readonly touchingColor?: string;
  /** Passed on to `selectDrawableSections`. */
  readonly maxLevelGap?: number;
  /** Pixels of the screen for a pixel of the page; the browser's by default. */
  readonly devicePixelRatio?: number;
  /**
   * Called when the graphics card can draw again after it was lost (its driver restarted, the computer woke up): the
   * scene should be rendered again. Until then, `render` draws nothing and `pixels` has none.
   */
  readonly onRestored?: () => void;
}

/**
 * How far, in pixels, a section may reach from the point it is placed on and still be given to the graphics card in
 * its own units. The card computes with single precision floats: the error is about the reach times 6·10⁻⁸, under
 * 0.06 pixel here. Beyond, the ink is cut to the screen first (see `farOutline` in the engine).
 */
export const WEBGL_MAX_REACH_PIXELS = 2 ** 20;

/** How far, in pixels, the chords that replace the round ends of the ink may be from them. */
const TOLERANCE = 1 / 16;

/** A raster of the drawing: 4 bytes a pixel (red, green, blue, alpha), row after row from the top. */
export interface Pixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
  /** CSS pixels a pixel. */
  readonly scale: number;
}

/** Width of the ring around the selected ink, in pixels. */
const SELECTION_RING = 2;

/** An ink as a colour and an opacity from 0 to 1; a transparent one has the colour of `other`, if any. */
function rgbaOf(ink: Ink, other?: Ink): Rgba {
  const color = ink.color === "transparent" ? (other !== undefined && other.color !== "transparent" ? other.color : "#000000") : ink.color;
  const value = Number.parseInt(color.slice(1), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255, ink.color === "transparent" ? 0 : ink.opacity];
}

function paintOf(paint: Ink | InkGradient): Paint {
  if (!("from" in paint)) return rgbaOf(paint);
  return { from: paint.from, to: paint.to, range: paint.range, a: rgbaOf(paint.a, paint.b), b: rgbaOf(paint.b, paint.a) };
}

/** Whether an ink cannot be seen. */
function invisible(ink: Ink): boolean {
  return ink.color === "transparent" || ink.opacity === 0;
}

/** The level of precision for a scale: its polygons are made for the largest scale of the level, `2^level`. */
function levelOf(scale: number): number {
  return Math.ceil(Math.log2(scale));
}

/**
 * A convex polygon widened by `r` on every side, its corners rounded within `tolerance`: the polygon swept by a disc
 * of radius `r`.
 */
function widened(polygon: readonly PolygonCorner[], r: number, tolerance: number): PolygonCorner[] {
  let area = 0;
  polygon.forEach((p, i) => {
    const q = polygon[(i + 1) % polygon.length] as PolygonCorner;
    area += p.x * q.y - q.x * p.y;
  });
  const turn = area >= 0 ? 1 : -1;
  // the outward normal of the edge from p to q
  const normal = (p: PolygonCorner, q: PolygonCorner): PolygonCorner | null => {
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    return length > 0 ? { x: (turn * (q.y - p.y)) / length, y: (turn * -(q.x - p.x)) / length } : null;
  };
  const corners = polygon.filter((p, i) => {
    const q = polygon[(i + 1) % polygon.length] as PolygonCorner;
    return p.x !== q.x || p.y !== q.y;
  });
  if (corners.length === 0) return [];
  if (corners.length === 1) {
    const p = corners[0] as PolygonCorner;
    const n = arcChords(r, 2 * Math.PI, tolerance, 8);
    return Array.from({ length: n }, (_, i) => ({ x: p.x + r * Math.cos((2 * Math.PI * i) / n), y: p.y + r * Math.sin((2 * Math.PI * i) / n) }));
  }
  const out: PolygonCorner[] = [];
  corners.forEach((p, i) => {
    const before = normal(corners[(i - 1 + corners.length) % corners.length] as PolygonCorner, p) as PolygonCorner;
    const after = normal(p, corners[(i + 1) % corners.length] as PolygonCorner) as PolygonCorner;
    const start = Math.atan2(before.y, before.x);
    const span = Math.atan2(before.x * after.y - before.y * after.x, before.x * after.x + before.y * after.y);
    const n = arcChords(r, Math.abs(span), tolerance);
    for (let k = 0; k <= n; k++) out.push({ x: p.x + r * Math.cos(start + (span * k) / n), y: p.y + r * Math.sin(start + (span * k) / n) });
  });
  return out;
}

/** The corners of the box around polygons, as two triangles. */
function boxTriangles(polygons: readonly (readonly PolygonCorner[])[]): Float32Array {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const polygon of polygons) {
    for (const p of polygon) {
      left = Math.min(left, p.x);
      right = Math.max(right, p.x);
      top = Math.min(top, p.y);
      bottom = Math.max(bottom, p.y);
    }
  }
  if (!(right > left && bottom > top)) return new Float32Array(0);
  return new Float32Array([left, top, right, top, right, bottom, left, top, right, bottom, left, bottom]);
}

/**
 * Draws a drawing with WebGL 2, multisampled: where two shapes meet, every sample of the edge is in one or the other,
 * so that nothing shows through (the 2D canvas, which smooths each shape on its own, lets the page show there).
 *
 * The ink of a section is cut into convex polygons (`strokePolygons` in the engine), in the section's own units, kept
 * with the section for each level of precision (a power of two of its scale), and placed on the screen by a matrix.
 * Each stroke is painted once per sample (see `Painter`): a translucent stroke does not get darker where its capsules
 * overlap, and the pieces of a stroke whose ink changes along it are drawn from the last, so that each covers the ones
 * before. Insides (of filled strokes and of areas) are filled by the even-odd rule, each just before its stroke. The
 * selected ink gets a ring of the selection colour, under the first selected stroke. Then come the marks (see
 * `marks.ts`), in pixels of the screen.
 *
 * When the graphics card is lost, the renderer waits for it to come back, then makes its buffers again: what it keeps
 * of the drawing is in the memory of the processor.
 */
export class WebGLRenderer implements Renderer {
  private painter: Painter;
  private readonly selectionColor: Rgba;
  private readonly colors: MarkColors;
  private readonly maxLevelGap: number | undefined;
  private readonly ratio: number | undefined;
  private viewport: Viewport;
  private drawn = 0;
  private lost = false;
  private readonly onLost = (event: Event): void => {
    event.preventDefault(); // so that the browser gives the context back
    this.lost = true;
  };
  private readonly onBack = (): void => {
    this.painter = new Painter(this.canvas);
    this.lost = false;
    this.resize(this.viewport);
    this.onRestored?.();
  };
  private readonly onRestored: (() => void) | undefined;
  /** The triangles of the ink of a section, by level of precision. */
  private readonly triangles = new WeakMap<Section, Map<number, Float32Array>>();
  /** The pieces of a section whose ink changes along it, by the inks of its points, then by level of precision. */
  private readonly pieces = new WeakMap<readonly Ink[], WeakMap<Section, Map<number, readonly { readonly triangles: Float32Array; readonly paint: Paint }[]>>>();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    viewport: Viewport,
    options: WebGLRendererOptions = {},
  ) {
    this.painter = new Painter(canvas);
    this.selectionColor = rgbaOf({ color: options.selectionColor ?? "#1a66ff", opacity: 1 });
    this.colors = { selection: this.selectionColor, touching: rgbaOf({ color: options.touchingColor ?? "#1f9d55", opacity: 1 }) };
    this.maxLevelGap = options.maxLevelGap;
    this.ratio = options.devicePixelRatio;
    this.onRestored = options.onRestored;
    this.viewport = viewport;
    this.resize(viewport);
    canvas.addEventListener("webglcontextlost", this.onLost);
    canvas.addEventListener("webglcontextrestored", this.onBack);
  }

  /** Pixels of the screen for a CSS pixel. */
  private get pixelRatio(): number {
    return this.ratio ?? globalThis.devicePixelRatio ?? 1;
  }

  /** How many samples a pixel has. */
  get samples(): number {
    return this.painter.samples;
  }

  /** How many sections the last `render` call drew. */
  get drawnSections(): number {
    return this.drawn;
  }

  resize(viewport: Viewport): void {
    this.viewport = viewport;
    const ratio = this.pixelRatio;
    this.canvas.style.width = `${viewport.width}px`;
    this.canvas.style.height = `${viewport.height}px`;
    this.painter.resize(viewport.width * ratio, viewport.height * ratio);
  }

  render(scene: Scene): void {
    if (this.lost) return;
    this.draw(scene, true);
    this.painter.show();
  }

  /**
   * The pixels of the drawing alone, as it is drawn on the screen: the scene without the selection. 4 bytes a pixel
   * (red, green, blue, alpha), row after row from the top, at the resolution of the canvas (`scale` CSS pixels a
   * pixel). The screen is not touched. `null` while the graphics card is lost.
   */
  pixels(scene: Scene): Pixels | null {
    if (this.lost) return null;
    const { camera, viewport, sections, strokes, background } = scene;
    this.draw({ camera, viewport, sections, strokes, ...(background === undefined ? {} : { background }) }, false);
    const { width, height } = this.painter.size;
    return { width, height, data: this.painter.read(), scale: viewport.width / width };
  }

  dispose(): void {
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onBack);
    if (!this.lost) this.painter.dispose();
  }

  /** From coordinates placed by `projection` (the screen's without one) to those of the buffer. */
  private matrixOf(projection: SectionProjection | null): Float32Array {
    const { width, height } = this.viewport;
    const { origin, scale, turn, mirror } = projection ?? { origin: { x: 0, y: 0 }, scale: 1, turn: { cos: 1, sin: 0 }, mirror: false };
    const m = mirror ? -1 : 1;
    // on the screen: x' = a x + c y + e, y' = b x + d y + f; then from 0..width to -1..1, and from 0..height to 1..-1
    const [a, b, c, d] = [turn.cos * scale, turn.sin * scale, -turn.sin * scale * m, turn.cos * scale * m];
    const [sx, sy] = [2 / width, -2 / height];
    return new Float32Array([a * sx, b * sy, 0, 0, c * sx, d * sy, 0, 0, 0, 0, 1, 0, origin.x * sx - 1, origin.y * sy + 1, 0, 1]);
  }

  /** The ink of a drawable section as triangles, in its units or, cut to the screen, in those of the screen. */
  private inkOf({ placed, projection, outline }: DrawableSection): Float32Array {
    if (projection === null) return fanTriangles(polygonsOf(outline ?? []));
    const level = levelOf(projection.scale);
    let known = this.triangles.get(placed.section);
    if (known === undefined) {
      known = new Map();
      this.triangles.set(placed.section, known);
    }
    let triangles = known.get(level);
    if (triangles === undefined) {
      triangles = fanTriangles(strokePolygons(placed.section.points, TOLERANCE / 2 ** level));
      known.set(level, triangles);
    }
    return triangles;
  }

  /** The ink of a drawable section widened by the ring, as triangles in the same coordinates as `inkOf`. */
  private ringOf({ placed, projection, outline }: DrawableSection): Float32Array {
    if (projection === null) return fanTriangles(polygonsOf(outline ?? []).map((polygon) => widened(polygon, SELECTION_RING, TOLERANCE)));
    const extra = (2 * SELECTION_RING) / projection.scale;
    return fanTriangles(strokePolygons(placed.section.points.map((p) => ({ ...p, width: p.width + extra })), TOLERANCE / projection.scale));
  }

  /** The pieces of a drawable section whose ink changes along it, as triangles with their paint. */
  private piecesOf(drawable: DrawableSection, scene: Scene): readonly { readonly triangles: Float32Array; readonly paint: Paint }[] {
    const { placed, projection } = drawable;
    const inks = placed.inks as readonly Ink[];
    const asTriangles = (pieces: readonly Piece[]) => pieces.map(({ polygons, paint }) => ({ triangles: fanTriangles(polygons), paint: paintOf(paint) }));
    if (projection === null) return asTriangles(screenPieces(placed, scene.camera, scene.viewport));
    const level = levelOf(projection.scale);
    let bySection = this.pieces.get(inks);
    if (bySection === undefined) {
      bySection = new WeakMap();
      this.pieces.set(inks, bySection);
    }
    let byLevel = bySection.get(placed.section);
    if (byLevel === undefined) {
      byLevel = new Map();
      bySection.set(placed.section, byLevel);
    }
    let known = byLevel.get(level);
    if (known === undefined) {
      known = asTriangles(nearPieces(placed.section.points, inks, TOLERANCE / 2 ** level));
      byLevel.set(level, known);
    }
    return known;
  }

  /** From pixels of the screen, from its top left corner, to the coordinates of the buffer. */
  private pixelMatrix(): Float32Array {
    const { width, height } = this.painter.size;
    return new Float32Array([2 / width, 0, 0, 0, 0, -2 / height, 0, 0, 0, 0, 1, 0, -1, 1, 0, 1]);
  }

  /** Draws the scene in the buffer; with `marks`, its selection, frames, previews and the band of a background too. */
  private draw(scene: Scene, marks: boolean): void {
    const painter = this.painter;
    painter.begin(rgbaOf({ color: scene.background ?? DEFAULT_BACKGROUND, opacity: 1 }));
    const options = { maxReachPixels: WEBGL_MAX_REACH_PIXELS, ...(this.maxLevelGap === undefined ? {} : { maxLevelGap: this.maxLevelGap }) };
    const drawable = selectDrawableSections(scene.sections, scene.camera, scene.viewport, options);
    const fills = selectDrawableFills(scene.sections, scene.camera, scene.viewport, WEBGL_MAX_REACH_PIXELS);
    const firstOf = new Map<object, number>();
    scene.sections.forEach((placed, index) => {
      if (!firstOf.has(placed.owner)) firstOf.set(placed.owner, index);
    });
    const screen = this.matrixOf(null);
    let nextFill = 0;
    // the insides of the filled strokes and of the areas, each just before its stroke, under its line
    const fillsUpTo = (index: number): void => {
      for (; nextFill < fills.length && (fills[nextFill] as DrawableFill).first <= index; nextFill++) {
        const { ink, commands } = fills[nextFill] as DrawableFill;
        if (invisible(ink)) continue;
        const polygons = polygonsOf(commands);
        painter.setMatrix(screen);
        painter.evenOdd(fanTriangles(polygons), boxTriangles(polygons), rgbaOf(ink));
      }
    };
    const selected = scene.selectedSections;
    const ringed = selected === undefined ? [] : drawable.filter((each) => selected.has(each.placed));
    let ringDrawn = false;
    for (let i = 0; i < drawable.length; ) {
      const { owner, ink } = (drawable[i] as DrawableSection).placed;
      fillsUpTo(firstOf.get(owner) ?? Infinity);
      const start = i;
      while (i < drawable.length && (drawable[i] as DrawableSection).placed.owner === owner) i++;
      const run = drawable.slice(start, i);
      if (!ringDrawn && ringed.length > 0 && run.some((each) => selected?.has(each.placed))) {
        // under the first selected stroke: the selected ink widened, where it is not
        const id = painter.newId();
        for (const each of ringed) {
          painter.setMatrix(this.matrixOf(each.projection));
          painter.mark(this.inkOf(each), id);
        }
        for (const each of ringed) {
          painter.setMatrix(this.matrixOf(each.projection));
          painter.fill(this.ringOf(each), this.selectionColor, id);
        }
        ringDrawn = true;
      }
      if ((run[run.length - 1] as DrawableSection).placed.inks !== undefined) {
        // the ink changes along this stroke: its pieces, from the last, each covering the ones before
        const id = painter.newId();
        for (const each of [...run].reverse()) {
          painter.setMatrix(this.matrixOf(each.projection));
          const pieces = this.piecesOf(each, scene);
          for (let k = pieces.length - 1; k >= 0; k--) {
            const { triangles, paint } = pieces[k] as { readonly triangles: Float32Array; readonly paint: Paint };
            painter.fill(triangles, paint, id);
          }
        }
        continue;
      }
      if (invisible(ink)) continue;
      const id = painter.newId();
      const paint = rgbaOf(ink);
      for (const each of run) {
        painter.setMatrix(this.matrixOf(each.projection));
        painter.fill(this.inkOf(each), paint, id);
      }
    }
    fillsUpTo(Infinity); // those whose stroke is not on the screen: from inside a large filled shape
    this.drawn = drawable.length;
    if (!marks) return;
    const background = drawable.some((each) => each.background) || fills.some((each) => each.background);
    const shapes = marksOf(scene, this.painter.size.width / scene.viewport.width, this.colors, background);
    if (shapes.length > 0) painter.setMatrix(this.pixelMatrix());
    for (const { polygons, paint, evenOdd } of shapes) {
      if (evenOdd === true) painter.evenOdd(fanTriangles(polygons), boxTriangles(polygons), paint);
      else painter.fill(fanTriangles(polygons), paint, painter.newId());
    }
  }
}
