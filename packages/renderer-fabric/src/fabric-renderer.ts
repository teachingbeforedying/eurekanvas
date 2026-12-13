import { Circle, Color, FabricObject, Path, Rect, StaticCanvas, util } from "fabric";
import {
  DEFAULT_BACKGROUND,
  SELECTION_FRAME_PADDING,
  type DrawableFill,
  type DrawableSection,
  type Ink,
  type LocalPoint,
  type PathCommand,
  type Renderer,
  type PlacedSection,
  type RectangleOnScreen,
  type Scene,
  type ScreenBounds,
  type Section,
  type SectionProjection,
  type SelectionHandles,
  type Viewport,
  farAxis,
  farPieces,
  mixInks,
  rectangleOnScreen,
  sameInk,
  selectDrawableFills,
  selectDrawableSections,
  strokeOutline,
  turnOf,
  turned,
  unturned,
} from "@eurekanvas/engine";

export interface FabricRendererOptions {
  /** Colour of the ring around the selected ink, of the frame around it, and of the rectangle dragged from left to right. Default: blue. */
  readonly selectionColor?: string;
  /** Colour of the rectangle dragged from right to left, which takes what it touches. Default: green. */
  readonly touchingColor?: string;
  /** Passed on to `selectDrawableSections`. */
  readonly maxLevelGap?: number;
  /**
   * Draws only the marks (frames, handles, rectangle, brush, swatch, previews, the band that marks a background), on a
   * transparent page, over a drawing rendered by another renderer. For as long as the WebGL renderer does not draw them.
   */
  readonly marksOnly?: boolean;
}

/** Space between the selected ink and its frame, in pixels. */
const FRAME_PADDING = SELECTION_FRAME_PADDING;

/** The marks of a held key around the selection: half the size of a cross, of a square, of a double arrow, the length of an arrowhead, and how long a curved arrow is along its arc, in pixels. */
const HANDLE_CROSS = 5;
const HANDLE_SQUARE = 4;
const HANDLE_ARROW = 12;
const HANDLE_HEAD = 5;
const HANDLE_ARC = 22;

/** Width of the lines of the marks, and of the white line under them, which keeps them visible on a dark page. */
const HANDLE_LINE = 1.5;
const HANDLE_HALO = 4;

/** How far beyond the screen, in pixels, a side of the frame or of the rectangle is drawn at most. */
const OFF_SCREEN_MARGIN = 10;

/** The frame that says a background is on the screen: width of its band, in pixels, and colour, seen on black as on white. */
const BACKGROUND_BAND = 8;
const BACKGROUND_FRAME_COLOR = "#888888";

/** Colour of the frames of the groups around a selected part. */
const PARENT_FRAME_COLOR = "#999999";

/** What the frames, the rectangle and the circle share. */
const OVERLAY = { originX: "left", originY: "top", strokeWidth: 1, objectCaching: false, selectable: false, evented: false } as const;

/** Colour of the outline of the preview of the brush and of the swatch: visible on a white page as on a black one. */
const PREVIEW_OUTLINE_COLOR = "#888888";

/** Radius of the swatch of the ink beside the pointer, in pixels. */
const SWATCH_RADIUS = 8;

/** Opacity of the inside of the selection rectangle. */
const BAND_FILL_OPACITY = 0.12;

/** Width of the ring around the selected ink, in pixels. */
const SELECTION_RING = 2;

/** How far beyond its paths a layer is cleared and put on the page, in pixels: the ring, and the antialiasing. */
const LAYER_MARGIN = SELECTION_RING + 2;

/** Dashes of the frame and of the rectangle that takes what it touches: dash and gap lengths, in pixels. */
const DASHES = [6, 4];

type PathData = ConstructorParameters<typeof Path>[0];

/** The engine's neutral path commands, in the form fabric expects (SVG path commands as arrays). */
function toPathData(commands: readonly PathCommand[]): PathData {
  const data = commands.map((command) => {
    switch (command.type) {
      case "M":
      case "L":
        return [command.type, command.x, command.y];
      case "A":
        return ["A", command.radius, command.radius, 0, command.largeArc ? 1 : 0, command.sweep ? 1 : 0, command.x, command.y];
      case "Z":
        return ["Z"];
    }
  });
  return data as unknown as PathData;
}

/**
 * The marks of a held key, as path commands on the screen: the lines (a cross at the center, curved arrows around it
 * past the corners, double arrows past the sides) and the boxes (squares on the corners).
 */
function handleMarks({ kind, center, angle, at }: SelectionHandles): { readonly lines: PathCommand[]; readonly boxes: PathCommand[] } {
  const turn = turnOf(angle);
  const lines: PathCommand[] = [];
  const boxes: PathCommand[] = [];
  const segment = (a: { x: number; y: number }, b: { x: number; y: number }): void => {
    lines.push({ type: "M", x: a.x, y: a.y }, { type: "L", x: b.x, y: b.y });
  };
  // an arrowhead at `tip`, pointing along the unit vector `(dx, dy)`
  const head = (tip: { x: number; y: number }, dx: number, dy: number): void => {
    for (const side of [-1, 1]) {
      const [c, s] = [Math.cos(0.6), side * Math.sin(0.6)];
      segment(tip, { x: tip.x - HANDLE_HEAD * (dx * c - dy * s), y: tip.y - HANDLE_HEAD * (dx * s + dy * c) });
    }
  };
  if (kind !== "mirror") {
    for (const [x, y] of [[1, 0], [0, 1]] as const) {
      const v = turned(turn, x * HANDLE_CROSS, y * HANDLE_CROSS);
      segment({ x: center.x - v.x, y: center.y - v.y }, { x: center.x + v.x, y: center.y + v.y });
    }
  }
  for (const [i, p] of at.entries()) {
    if (kind === "scale") {
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([x, y], k) => {
        const v = turned(turn, (x as number) * HANDLE_SQUARE, (y as number) * HANDLE_SQUARE);
        boxes.push({ type: k === 0 ? "M" : "L", x: p.x + v.x, y: p.y + v.y });
      });
      boxes.push({ type: "Z" });
    } else if (kind === "turn") {
      // along the circle around the center, through the mark, both ways: the way the selection turns
      const radius = Math.hypot(p.x - center.x, p.y - center.y);
      const middle = Math.atan2(p.y - center.y, p.x - center.x);
      const half = HANDLE_ARC / 2 / radius;
      const point = (a: number) => ({ x: center.x + radius * Math.cos(a), y: center.y + radius * Math.sin(a) });
      const [from, to] = [point(middle - half), point(middle + half)];
      lines.push({ type: "M", x: from.x, y: from.y }, { type: "A", radius, largeArc: false, sweep: true, x: to.x, y: to.y });
      head(to, -Math.sin(middle + half), Math.cos(middle + half));
      head(from, Math.sin(middle - half), -Math.cos(middle - half));
    } else {
      // left and right sides: along the frame's width; top and bottom: along its height
      const u = i % 2 === 0 ? turned(turn, 1, 0) : turned(turn, 0, 1);
      const [a, b] = [{ x: p.x - u.x * HANDLE_ARROW, y: p.y - u.y * HANDLE_ARROW }, { x: p.x + u.x * HANDLE_ARROW, y: p.y + u.y * HANDLE_ARROW }];
      segment(a, b);
      head(b, u.x, u.y);
      head(a, -u.x, -u.y);
    }
  }
  return { lines, boxes };
}

/** The engine's path commands as an SVG path, for a `Path2D`. */
function svgPath(commands: readonly PathCommand[]): string {
  return commands
    .map((command) => {
      switch (command.type) {
        case "M":
        case "L":
          return `${command.type}${command.x} ${command.y}`;
        case "A":
          return `A${command.radius} ${command.radius} 0 ${command.largeArc ? 1 : 0} ${command.sweep ? 1 : 0} ${command.x} ${command.y}`;
        case "Z":
          return "Z";
      }
    })
    .join("");
}

/** A linear gradient along a line, in the coordinates of its piece: inks at offsets from 0 to 1. */
interface GradientFill {
  readonly from: { readonly x: number; readonly y: number };
  readonly to: { readonly x: number; readonly y: number };
  readonly stops: readonly (readonly [number, Ink])[];
}

/** A piece of a stroke whose ink changes along it: a shape, where it is on the screen, and its ink. */
interface Piece {
  readonly path: Path2D;
  /** From the coordinates of the path to those of the page: `a, b, c, d, e, f` as in `setTransform`. */
  readonly matrix: readonly [number, number, number, number, number, number];
  readonly fill: Ink | GradientFill;
  /** For a gradient in the section's own units: the inks of its points and the capsule, to keep the gradient. */
  readonly remembered?: { readonly inks: readonly Ink[]; readonly capsule: number };
}

/**
 * How far, in pixels, the body of a capsule of a gradient goes into its neighbours, so that no thin line shows where
 * two bodies touch (see `piecesOf`).
 */
const BODY_OVERLAP = 1;

/** How the pieces of a stroke are put on the page: see `Layer`. */
type PiecesWay = "opaque" | "oneOpacity" | "twoPasses";

/** The gradients of the capsules of sections, by the inks of their points, then by capsule and colouring. */
const gradients = new WeakMap<readonly Ink[], Map<string, CanvasGradient>>();

/** The opaque colour of an ink, its opacity aside. */
const OPAQUE = (ink: Ink): string => ink.color;

/** How much of an ink shows: its opacity, nothing for a transparent one. */
function alphaOf(ink: Ink): number {
  return ink.color === "transparent" ? 0 : ink.opacity;
}

/**
 * The two opaque colours that put an ink on an opaque page: `page × (1 − a) + colour × a`. The first is what the page
 * keeps (a grey, put on with "multiply"), the second what the ink adds (its colour times its opacity, put on with
 * "lighter"). Both are opaque, so that pieces drawn one over the other replace each other instead of adding up.
 */
const KEEPS = (ink: Ink): string => {
  const level = Math.round(255 * (1 - alphaOf(ink)));
  return `rgb(${level},${level},${level})`;
};
const ADDS = (ink: Ink): string => {
  const a = alphaOf(ink);
  if (a === 0) return "rgb(0,0,0)";
  const value = Number.parseInt(ink.color.slice(1), 16);
  return `rgb(${Math.round(((value >> 16) & 255) * a)},${Math.round(((value >> 8) & 255) * a)},${Math.round((value & 255) * a)})`;
};

/** Fills a piece of a stroke on a context, with its ink coloured by `colour`. */
function fillPiece(target: CanvasRenderingContext2D, base: DOMMatrix, piece: Piece, colour: (ink: Ink) => string, colouring: string): void {
  target.setTransform(base);
  target.transform(...piece.matrix);
  const { fill, remembered } = piece;
  if ("color" in fill) {
    target.fillStyle = colour(fill);
  } else {
    const known = remembered === undefined ? undefined : gradients.get(remembered.inks);
    const key = remembered === undefined ? "" : `${remembered.capsule}:${colouring}`;
    let gradient = known?.get(key);
    if (gradient === undefined) {
      gradient = target.createLinearGradient(fill.from.x, fill.from.y, fill.to.x, fill.to.y);
      for (const [offset, ink] of fill.stops) gradient.addColorStop(offset, colour(ink));
      if (remembered !== undefined) {
        const map = known ?? new Map<string, CanvasGradient>();
        map.set(key, gradient);
        if (known === undefined) gradients.set(remembered.inks, map);
      }
    }
    target.fillStyle = gradient;
  }
  target.fill(piece.path);
}

type Corner = { readonly x: number; readonly y: number };

/** The polygons of path commands made of `M`, `L` and `Z` only (an outline cut to the screen). */
function polygonsOf(commands: readonly PathCommand[]): Corner[][] {
  const polygons: Corner[][] = [];
  for (const command of commands) {
    if (command.type === "M") polygons.push([{ x: command.x, y: command.y }]);
    else if (command.type === "L") polygons[polygons.length - 1]?.push({ x: command.x, y: command.y });
  }
  return polygons;
}

/** The part of a convex polygon where `(p - origin) · direction` is at least `from` and at most `to`. */
function withinBand(polygon: readonly Corner[], origin: Corner, direction: Corner, from: number, to: number): Corner[] {
  const cut = (points: readonly Corner[], keep: (value: number) => number): Corner[] => {
    const kept: Corner[] = [];
    points.forEach((p, i) => {
      const q = points[(i + 1) % points.length] as Corner;
      const [vp, vq] = [keep((p.x - origin.x) * direction.x + (p.y - origin.y) * direction.y), keep((q.x - origin.x) * direction.x + (q.y - origin.y) * direction.y)];
      if (vp >= 0) kept.push(p);
      if ((vp > 0 && vq < 0) || (vp < 0 && vq > 0)) {
        const t = vp / (vp - vq);
        kept.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
      }
    });
    return kept;
  };
  return cut(cut(polygon, (value) => value - from), (value) => to - value);
}

/**
 * Paths drawn together on a canvas of their own, then put on the page. With an opacity, a translucent stroke is one
 * layer: where its sections overlap, it does not get darker. As a ring, the paths are widened, then cut out of what
 * they drew: what is left is a ring around their ink, of a given colour. As pieces, a stroke whose ink changes along
 * it: when it is opaque all along, straight on the page, each piece over the one before; with the same opacity all
 * along, opaque on a layer, then put on with that opacity; otherwise drawn twice, opaque, on two canvases, what the
 * page keeps and what the ink adds (see `KEEPS`), so that where two pieces overlap the later one replaces the
 * earlier one, and the opacities do not add up.
 *
 * The layers of one image are drawn one after the other, so they share the canvases, of the size of the page. Only
 * the box around their paths is cleared and copied.
 */
class Layer extends FabricObject {
  private members: readonly Path[] = [];
  private alpha = 1;
  private ringColor: string | null = null;
  private pieces: readonly Piece[] | null = null;
  private way: PiecesWay = "twoPasses";

  constructor(
    private readonly scratch: HTMLCanvasElement,
    private readonly second: HTMLCanvasElement,
  ) {
    super({ selectable: false, evented: false, objectCaching: false });
  }

  /** The paths of one stroke, each with its fill, put on the page with this opacity. */
  translucent(paths: readonly Path[], opacity: number): this {
    this.members = paths;
    this.alpha = opacity;
    this.ringColor = null;
    this.pieces = null;
    return this;
  }

  /** A ring of this colour around the ink of the paths. */
  ring(paths: readonly Path[], color: string): this {
    this.members = paths;
    this.alpha = 1;
    this.ringColor = color;
    this.pieces = null;
    return this;
  }

  /** The pieces of a stroke whose ink changes along it, all of them `opacity` opaque if it is the same all along; `paths` are its sections, for the box to clear. */
  inPieces(paths: readonly Path[], pieces: readonly Piece[], opacity: number | null): this {
    this.members = paths;
    this.alpha = opacity ?? 1;
    this.ringColor = null;
    this.pieces = pieces;
    this.way = opacity === null ? "twoPasses" : opacity >= 1 ? "opaque" : "oneOpacity";
    return this;
  }

  override render(ctx: CanvasRenderingContext2D): void {
    const { width, height } = ctx.canvas;
    const scratch = this.scratch;
    for (const canvas of [scratch, this.second]) {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
    }
    const layer = scratch.getContext("2d");
    if (layer === null || this.members.length === 0) return;
    const pieces = this.pieces;
    if (pieces !== null && this.way === "opaque") {
      // opaque all along: each piece covers the one before, straight on the page
      const base = ctx.getTransform();
      ctx.save();
      for (const piece of pieces) fillPiece(ctx, base, piece, OPAQUE, "opaque");
      ctx.restore();
      return;
    }
    // the box of the paths, in pixels of the canvas (the transform of the page only scales and moves)
    const t = ctx.getTransform();
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const path of this.members) {
      for (const corner of Object.values(path.aCoords)) {
        left = Math.min(left, corner.x);
        right = Math.max(right, corner.x);
        top = Math.min(top, corner.y);
        bottom = Math.max(bottom, corner.y);
      }
    }
    const x0 = Math.max(0, Math.floor(t.a * (left - LAYER_MARGIN) + t.e));
    const y0 = Math.max(0, Math.floor(t.d * (top - LAYER_MARGIN) + t.f));
    const x1 = Math.min(width, Math.ceil(t.a * (right + LAYER_MARGIN) + t.e));
    const y1 = Math.min(height, Math.ceil(t.d * (bottom + LAYER_MARGIN) + t.f));
    if (!(x1 > x0 && y1 > y0)) return;

    if (pieces !== null && this.way === "oneOpacity") {
      // the same opacity all along: opaque on the layer, then put on with that opacity
      layer.setTransform(1, 0, 0, 1, 0, 0);
      layer.clearRect(x0, y0, x1 - x0, y1 - y0);
      for (const piece of pieces) fillPiece(layer, t, piece, OPAQUE, "opaque");
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = this.alpha;
      ctx.drawImage(scratch, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
      ctx.restore();
      return;
    }
    if (pieces !== null) {
      // what the page keeps, on white, and what the ink adds, on black
      const passes = [
        { canvas: scratch, empty: "#ffffff", colour: KEEPS, colouring: "keeps", operation: "multiply" },
        { canvas: this.second, empty: "#000000", colour: ADDS, colouring: "adds", operation: "lighter" },
      ] as const;
      for (const { canvas, empty, colour, colouring } of passes) {
        const pass = canvas.getContext("2d");
        if (pass === null) return;
        pass.setTransform(1, 0, 0, 1, 0, 0);
        pass.fillStyle = empty;
        pass.fillRect(x0, y0, x1 - x0, y1 - y0);
        for (const piece of pieces) fillPiece(pass, t, piece, colour, colouring);
      }
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      for (const { canvas, operation } of passes) {
        ctx.globalCompositeOperation = operation;
        ctx.drawImage(canvas, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
      }
      ctx.restore();
      return;
    }

    layer.setTransform(1, 0, 0, 1, 0, 0);
    layer.clearRect(x0, y0, x1 - x0, y1 - y0);
    layer.setTransform(t);
    const color = this.ringColor;
    if (color === null) {
      for (const path of this.members) path.render(layer);
    } else {
      // the ink widened by the ring on each side, then the ink cut out of it, whatever the opacity of the ink
      for (const path of this.members) {
        const { fill, opacity } = path;
        path.set({ fill: color, stroke: color, strokeWidth: 2 * SELECTION_RING, strokeUniform: true, opacity: 1 });
        path.render(layer);
        path.set({ fill, stroke: null, strokeWidth: 0, strokeUniform: false, opacity });
      }
      for (const path of this.members) {
        const { fill, opacity } = path;
        path.set({ fill: "#000000", globalCompositeOperation: "destination-out", opacity: 1 });
        path.render(layer);
        path.set({ fill, globalCompositeOperation: "source-over", opacity });
      }
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = this.alpha;
    ctx.drawImage(scratch, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
    ctx.restore();
  }
}

/** The opacity of the inks of these sections when it is the same everywhere, none being transparent; `null` otherwise. */
function oneOpacity(sections: readonly DrawableSection[]): number | null {
  const first = (sections[0] as DrawableSection).placed.ink.opacity;
  const same = sections.every(({ placed }) => (placed.inks ?? [placed.ink]).every((ink) => ink.color !== "transparent" && ink.opacity === first));
  return same ? first : null;
}

/** Whether an ink cannot be seen. */
function invisible(ink: Ink): boolean {
  return ink.color === "transparent" || ink.opacity === 0;
}

/** An ink as a fill for fabric: its colour with its opacity, or nothing. */
function fillOf(ink: Ink): string {
  return invisible(ink) ? "" : new Color(ink.color).setAlpha(ink.opacity).toRgba();
}

/**
 * Draws strokes with fabric.js, on a static canvas (fabric's own selection and controls are not used: the
 * selection comes with the scene).
 *
 * Each placed section of a stroke becomes one fabric `Path`, drawn in the section's own local units and placed
 * on the screen by a transformation relative to the camera (with the turn and the mirror of its object). The
 * outline of a section is computed once for as long as the section object lives, and its `Path` once for as
 * long as the placed section lives; only the transformation and the colour change. A stroke is drawn with its
 * ink; a translucent one as one layer. The selected ink gets a ring of the selection colour, one dashed frame goes
 * around the selection, and the rectangle being dragged to select is drawn on top.
 */
export class FabricRenderer implements Renderer {
  private readonly canvas: StaticCanvas;
  private readonly outlines = new WeakMap<Section, PathData>();
  /** The shapes of the pieces of sections whose ink changes along them: from point `i` to point `j`, by `"i:j"`. */
  private readonly pieceShapes = new WeakMap<Section, Map<string, Path2D>>();
  private readonly paths = new WeakMap<PlacedSection, Path>();
  private readonly selectionColor: string;
  private readonly touchingColor: string;
  private readonly maxLevelGap: number | undefined;
  private readonly frame: Rect;
  private readonly band: Rect;
  private readonly brush: Circle;
  private readonly swatch: Circle;
  /** One frame per level of groups around a selected part, made when first needed. */
  private readonly parentFrames: Rect[] = [];
  /** The hatched band around the screen, for the size it was made for. */
  private backgroundFrame: { readonly width: number; readonly height: number; readonly path: Path } | null = null;
  /** The canvas the layers are drawn on, and the layers, made when first needed. */
  private readonly scratch = util.createCanvasElement();
  private readonly second = util.createCanvasElement();
  private readonly layers: Layer[] = [];
  private readonly ringLayer = new Layer(this.scratch, this.second);
  private shown: FabricObject[] = [];
  private drawn = 0;
  /** While `pixels` draws: the drawing alone, without the band that marks a background. */
  private bare = false;
  private readonly marksOnly: boolean;

  constructor(element: HTMLCanvasElement, viewport: Viewport, options: FabricRendererOptions = {}) {
    this.selectionColor = options.selectionColor ?? "#1a66ff";
    this.touchingColor = options.touchingColor ?? "#1f9d55";
    this.maxLevelGap = options.maxLevelGap;
    this.marksOnly = options.marksOnly ?? false;
    this.canvas = new StaticCanvas(element, {
      width: viewport.width,
      height: viewport.height,
      backgroundColor: this.marksOnly ? "" : DEFAULT_BACKGROUND,
      renderOnAddRemove: false,
    });
    this.frame = new Rect({ ...OVERLAY, fill: "", stroke: this.selectionColor, strokeDashArray: DASHES });
    this.band = new Rect({ ...OVERLAY });
    const disc = { ...OVERLAY, originX: "center", originY: "center", fill: "", stroke: PREVIEW_OUTLINE_COLOR } as const;
    this.brush = new Circle(disc);
    this.swatch = new Circle({ ...disc, radius: SWATCH_RADIUS });
  }

  /** How many sections the last `render` call drew. */
  get drawnSections(): number {
    return this.drawn;
  }

  resize(viewport: Viewport): void {
    this.canvas.setDimensions({ width: viewport.width, height: viewport.height });
  }

  render(scene: Scene): void {
    const background = this.marksOnly ? "" : (scene.background ?? DEFAULT_BACKGROUND);
    if (this.canvas.backgroundColor !== background) this.canvas.backgroundColor = background;
    const options = this.maxLevelGap === undefined ? {} : { maxLevelGap: this.maxLevelGap };
    const drawable = selectDrawableSections(scene.sections, scene.camera, scene.viewport, options);
    const selected = scene.selectedSections;
    const next: FabricObject[] = [];
    // the insides of the filled strokes, each just before its stroke, under its line
    const fills = selectDrawableFills(scene.sections, scene.camera, scene.viewport);
    const firstOf = new Map<object, number>();
    scene.sections.forEach((placed, index) => {
      if (!firstOf.has(placed.owner)) firstOf.set(placed.owner, index);
    });
    let nextFill = 0;
    const fillsUpTo = (index: number): void => {
      for (; nextFill < fills.length && (fills[nextFill] as DrawableFill).first <= index; nextFill++) {
        const { ink, commands } = fills[nextFill] as DrawableFill;
        if (invisible(ink)) continue;
        const path = this.pathOf(commands);
        path.set({ fill: ink.color, opacity: ink.opacity, fillRule: "evenodd" });
        place(path, ON_THE_SCREEN);
        next.push(path);
      }
    };
    const ringed: Path[] = [];
    let ringAt = -1;
    let layers = 0;
    // the drawable sections of a stroke follow each other
    for (let i = this.marksOnly ? drawable.length : 0; i < drawable.length; ) {
      const { owner, ink } = (drawable[i] as DrawableSection).placed;
      fillsUpTo(firstOf.get(owner) ?? Infinity);
      const run: Path[] = [];
      for (; i < drawable.length && (drawable[i] as DrawableSection).placed.owner === owner; i++) {
        const { placed, projection, outline } = drawable[i] as DrawableSection;
        const path = outline === null ? this.pathFor(placed) : this.pathOf(outline);
        place(path, projection ?? ON_THE_SCREEN);
        path.set("fill", ink.color);
        if (selected?.has(placed)) {
          if (ringAt < 0) ringAt = next.length; // the ring goes under the first selected stroke
          ringed.push(path);
        }
        run.push(path);
      }
      if (drawable[i - 1]?.placed.inks !== undefined) {
        // the ink changes along this stroke: its pieces, on a layer
        const sections = drawable.slice(i - run.length, i);
        const pieces = sections.flatMap((each) => this.piecesOf(each, scene.camera, scene.viewport));
        next.push((this.layers[layers++] ??= new Layer(this.scratch, this.second)).inPieces(run, pieces, oneOpacity(sections)));
        continue;
      }
      if (invisible(ink)) continue;
      if (ink.opacity >= 1 || run.length === 1) {
        // a single path is one layer already: its contours are filled together
        for (const path of run) path.set("opacity", ink.opacity);
        next.push(...run);
      } else {
        for (const path of run) path.set("opacity", 1);
        next.push((this.layers[layers++] ??= new Layer(this.scratch, this.second)).translucent(run, ink.opacity));
      }
    }
    if (!this.marksOnly) fillsUpTo(Infinity); // those whose stroke is not on the screen: from inside a large filled shape
    if (scene.fillPreview && !invisible(scene.fillPreview.ink)) {
      // over the drawing: what a fill would fill
      const { commands, ink } = scene.fillPreview;
      const path = this.pathOf(commands);
      path.set({ fill: ink.color, opacity: ink.opacity, fillRule: "evenodd" });
      place(path, ON_THE_SCREEN);
      next.push(path);
    }
    this.drawn = drawable.length;
    if (ringed.length > 0) next.splice(ringAt, 0, this.ringLayer.ring(ringed, this.selectionColor));

    (scene.parentFrames ?? []).forEach((parent, level) => {
      const rect = (this.parentFrames[level] ??= new Rect({ ...OVERLAY, fill: "", stroke: PARENT_FRAME_COLOR, strokeDashArray: DASHES }));
      if (placeFrame(rect, rectangleOnScreen(scene.camera, scene.viewport, parent), scene.viewport)) next.push(rect);
    });
    if (scene.selectionFrame) {
      // the frame follows the axes of the drawing, or of the selected object: it turns with them
      const frame = rectangleOnScreen(scene.camera, scene.viewport, scene.selectionFrame);
      if (placeFrame(this.frame, frame, scene.viewport)) next.push(this.frame);
    }
    if (scene.handles) next.push(...this.handlesFor(scene.handles));
    if (scene.band) {
      const { from, to, mode } = scene.band;
      const box = { left: Math.min(from.x, to.x), top: Math.min(from.y, to.y), right: Math.max(from.x, to.x), bottom: Math.max(from.y, to.y) };
      const color = mode === "inside" ? this.selectionColor : this.touchingColor;
      this.band.set({
        stroke: color,
        fill: new Color(color).setAlpha(BAND_FILL_OPACITY).toRgba(),
        strokeDashArray: mode === "inside" ? null : DASHES,
      });
      if (placeBox(this.band, box, scene.viewport)) next.push(this.band);
    }
    if (scene.brush) {
      const { center, radius, ink } = scene.brush;
      this.brush.set({ left: center.x, top: center.y, radius, fill: fillOf(ink) });
      this.brush.setCoords();
      next.push(this.brush);
    }
    if (scene.swatch) {
      const { center, ink } = scene.swatch;
      this.swatch.set({ left: center.x, top: center.y, fill: fillOf(ink) });
      this.swatch.setCoords();
      next.push(this.swatch);
    }

    if (!this.bare && (drawable.some((each) => each.background) || fills.some((each) => each.background))) next.push(this.backgroundFrameFor(scene.viewport));

    if (this.shown.length > 0) this.canvas.remove(...this.shown);
    if (next.length > 0) this.canvas.add(...next);
    this.shown = next;
    this.canvas.renderAll();
  }

  /**
   * The pixels of the drawing alone, as it is drawn on the screen: the scene without the selection, the marks, the
   * previews and the band that marks a background. Drawn on the canvas, which shows them until the next `render`:
   * render the whole scene again before the screen is painted. 4 bytes a pixel (red, green, blue, alpha), row after
   * row, at the resolution of the canvas (`scale` CSS pixels a pixel).
   */
  pixels(scene: Scene): { readonly width: number; readonly height: number; readonly data: Uint8ClampedArray; readonly scale: number } {
    const { camera, viewport, sections, strokes, background } = scene;
    this.bare = true;
    try {
      this.render({ camera, viewport, sections, strokes, ...(background === undefined ? {} : { background }) });
    } finally {
      this.bare = false;
    }
    const element = this.canvas.getElement();
    const context = element.getContext("2d") as CanvasRenderingContext2D;
    const { data } = context.getImageData(0, 0, element.width, element.height);
    return { width: element.width, height: element.height, data, scale: viewport.width / element.width };
  }

  dispose(): void {
    this.shown = [];
    void this.canvas.dispose();
  }

  /**
   * The pieces of a drawable section whose ink changes along it: each run of points of the same ink as one shape of
   * that ink, and each capsule between two different inks with a gradient along its axis. Close to the camera, in the
   * section's own units, placed by its projection; seen from far, capsule by capsule, cut to the screen.
   */
  private piecesOf({ placed, projection }: DrawableSection, camera: Scene["camera"], viewport: Viewport): Piece[] {
    const inks = placed.inks as readonly Ink[];
    const points = placed.section.points;
    const inkOf = (i: number): Ink => inks[Math.min(i, inks.length - 1)] as Ink;
    // first the runs of one ink, and each capsule between two inks whole, its gradient carried on past its ends (its
    // round ends have the ink of their point); then the part of each of these capsules between its two points, so
    // that the round end of a capsule does not cover the gradient of the one before. These parts go a pixel or so
    // into their neighbours, where the gradients meet: where two of them touch, each covers only a part of the pixels
    // of their edge, and what is under them would show through, a thin line across the stroke. Not at the ends of the
    // section, where they would go past its ink. At each point between two of them, the corner on the outer side of
    // the turn, which neither covers, gets the ink of the point, in turn: else the round ends of the next capsules,
    // each of its own ink, would show there as rays.
    const last = points.length - 1;
    const early: Piece[] = [];
    const bodies = new Map<number, Piece>();
    const corners = new Map<number, Piece>();
    // whether the ink changes along capsule `j`, which then has a body
    const changes = (j: number): boolean => j >= 0 && j < last && !sameInk(inkOf(j), inkOf(j + 1));
    // the bodies and the corners, in the order of the section: the corner at a point between the bodies on either side
    const inOrder = (): Piece[] => {
      const out: Piece[] = [];
      for (let j = 0; j < last; j++) {
        const corner = corners.get(j);
        if (corner !== undefined) out.push(corner);
        const body = bodies.get(j);
        if (body !== undefined) out.push(body);
      }
      return out;
    };
    if (projection === null) {
      const screen = [1, 0, 0, 1, 0, 0] as const;
      const pieces = farPieces(placed, camera, viewport);
      const cut = new Map(pieces.map(({ capsule, commands }) => [capsule, commands]));
      // the axis of a capsule on the screen: where it starts, its direction, and how far along it a position `t` is
      const axes = new Map<number, { readonly from: Corner; readonly direction: Corner; readonly along: (t: number) => number } | null>();
      const axisOf = (j: number) => {
        if (!axes.has(j)) {
          const { from, to, tFrom, tTo } = farAxis(placed, camera, viewport, j);
          const length = Math.hypot(to.x - from.x, to.y - from.y);
          axes.set(j, tTo > tFrom && length > 0 ? { from, direction: { x: (to.x - from.x) / length, y: (to.y - from.y) / length }, along: (t: number) => ((t - tFrom) / (tTo - tFrom)) * length } : null);
        }
        return axes.get(j) ?? null;
      };
      const shapeOf = (commands: readonly PathCommand[], keep: (polygon: readonly Corner[]) => Corner[]): Path2D => {
        const shape = new Path2D();
        for (const polygon of polygonsOf(commands)) {
          const kept = keep(polygon);
          kept.forEach((q, k) => (k === 0 ? shape.moveTo(q.x, q.y) : shape.lineTo(q.x, q.y)));
          if (kept.length > 0) shape.closePath();
        }
        return shape;
      };
      for (const { capsule, commands } of pieces) {
        const [a, b] = [inkOf(capsule), inkOf(capsule + 1)];
        const path = new Path2D(svgPath(commands));
        if (sameInk(a, b)) {
          early.push({ path, matrix: screen, fill: a });
          continue;
        }
        const { from, to, tFrom, tTo } = farAxis(placed, camera, viewport, capsule);
        const at = (t: number): Ink => mixInks(a, b, t);
        const stops: [number, Ink][] = [
          [0, at(tFrom)],
          [1, at(tTo)],
        ];
        // the ends of the capsule, where the ink stops changing, if they are on the screen
        for (const t of [0, 1]) if (tTo > tFrom && t > tFrom && t < tTo) stops.push([(t - tFrom) / (tTo - tFrom), at(t)]);
        const fill = { from, to, stops: stops.sort((p, q) => p[0] - q[0]) };
        early.push({ path, matrix: screen, fill });
        // the part where t goes from 0 to 1 along the axis: between two lines across it, cut in floats on the screen
        const length = Math.hypot(to.x - from.x, to.y - from.y);
        if (tTo > tFrom && length > 0) {
          const direction = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
          const along = (t: number): number => ((t - tFrom) / (tTo - tFrom)) * length;
          const [before, after] = [capsule > 0 ? BODY_OVERLAP : 0, capsule + 1 < last ? BODY_OVERLAP : 0];
          const body = shapeOf(commands, (polygon) => withinBand(polygon, from, direction, along(0) - before, along(1) + after));
          bodies.set(capsule, { path: body, matrix: screen, fill });
        }
      }
      // the corner at point k: in the round start of capsule k, behind the line across it at k and past the line
      // across capsule k - 1 at k
      for (let k = 1; k < last; k++) {
        const commands = cut.get(k);
        if (commands === undefined || !cut.has(k - 1) || !(changes(k - 1) || changes(k))) continue;
        const [next, previous] = [axisOf(k), axisOf(k - 1)];
        if (next === null || previous === null) continue;
        const corner = shapeOf(commands, (polygon) =>
          withinBand(withinBand(polygon, next.from, next.direction, -Infinity, next.along(0) + BODY_OVERLAP), previous.from, previous.direction, previous.along(1) - BODY_OVERLAP, Infinity),
        );
        corners.set(k, { path: corner, matrix: screen, fill: inkOf(k) });
      }
      return [...early, ...inOrder()];
    }
    const { origin, scale, turn, mirror } = projection;
    const m = mirror ? -1 : 1;
    const matrix = [turn.cos * scale, turn.sin * scale, -turn.sin * scale * m, turn.cos * scale * m, origin.x, origin.y] as const;
    // about `BODY_OVERLAP` pixels in the section's units, by powers of two, so that the shapes are kept while zooming
    const overlap = BODY_OVERLAP * 2 ** -Math.round(Math.log2(scale));
    let i = 0;
    while (i < points.length) {
      let j = i;
      while (j + 1 < points.length && sameInk(inkOf(j + 1), inkOf(i))) j += 1;
      // a point alone between two different inks is covered by the capsules on either side
      if (j > i || i === 0 || j === points.length - 1) early.push({ path: this.pieceShape(placed.section, i, j), matrix, fill: inkOf(i) });
      if (j + 1 < points.length) {
        const [a, b] = [points[j] as LocalPoint, points[j + 1] as LocalPoint];
        const fill = { from: a, to: b, stops: [[0, inkOf(j)], [1, inkOf(j + 1)]] as const };
        const path = this.pieceShape(placed.section, j, j + 1);
        early.push({ path, matrix, fill, remembered: { inks, capsule: j } });
        const body = this.bodyShape(placed.section, j, j > 0 ? overlap : 0, j + 1 < last ? overlap : 0);
        bodies.set(j, { path: body, matrix, fill, remembered: { inks, capsule: j } });
      }
      i = j + 1;
    }
    for (let k = 1; k < last; k++) {
      if (changes(k - 1) || changes(k)) corners.set(k, { path: this.cornerShape(placed.section, k, overlap), matrix, fill: inkOf(k) });
    }
    return [...early, ...inOrder()];
  }

  /**
   * The corner at point `k` of a section, on the outer side of the turn, between the bodies of the capsules on either
   * side: the sector of its disc between the lines across them at that point, each moved `overlap` into its body. In
   * the section's units, remembered with it. Empty where the section does not turn.
   */
  private cornerShape(section: Section, k: number, overlap: number): Path2D {
    let shapes = this.pieceShapes.get(section);
    if (shapes === undefined) {
      shapes = new Map();
      this.pieceShapes.set(section, shapes);
    }
    const key = `corner:${k}:${overlap}`;
    let corner = shapes.get(key);
    if (corner === undefined) {
      corner = new Path2D();
      const [a, p, b] = [section.points[k - 1] as LocalPoint, section.points[k] as LocalPoint, section.points[k + 1] as LocalPoint];
      const [la, lb] = [Math.hypot(p.x - a.x, p.y - a.y), Math.hypot(b.x - p.x, b.y - p.y)];
      if (la > 0 && lb > 0) {
        const d0 = { x: (p.x - a.x) / la, y: (p.y - a.y) / la };
        const d1 = { x: (b.x - p.x) / lb, y: (b.y - p.y) / lb };
        // the normals that point out of the turn: away from the next direction, and towards the previous one
        const n0 = { x: -d0.y, y: d0.x };
        const n1 = { x: -d1.y, y: d1.x };
        const side0 = n0.x * d1.x + n0.y * d1.y;
        const side1 = n1.x * d0.x + n1.y * d0.y;
        if (side0 !== 0 && side1 !== 0) {
          const o0 = side0 < 0 ? n0 : { x: -n0.x, y: -n0.y };
          const o1 = side1 > 0 ? n1 : { x: -n1.x, y: -n1.y };
          const r = p.width / 2;
          corner.moveTo(p.x - d0.x * overlap, p.y - d0.y * overlap);
          corner.lineTo(p.x + o0.x * r - d0.x * overlap, p.y + o0.y * r - d0.y * overlap);
          corner.arc(p.x, p.y, r, Math.atan2(o0.y, o0.x), Math.atan2(o1.y, o1.x), o0.x * o1.y - o0.y * o1.x < 0);
          corner.lineTo(p.x + o1.x * r + d1.x * overlap, p.y + o1.y * r + d1.y * overlap);
          corner.lineTo(p.x + d1.x * overlap, p.y + d1.y * overlap);
          corner.closePath();
        }
      }
      shapes.set(key, corner);
    }
    return corner;
  }

  /**
   * The body of capsule `j` of a section, between its two points: the trapezoid across them, as wide as the stroke at
   * each, which the capsule contains; carried on along its axis by `before` and `after`, in the section's units.
   * Remembered with the section.
   */
  private bodyShape(section: Section, j: number, before: number, after: number): Path2D {
    let shapes = this.pieceShapes.get(section);
    if (shapes === undefined) {
      shapes = new Map();
      this.pieceShapes.set(section, shapes);
    }
    const key = `body:${j}:${before}:${after}`;
    let body = shapes.get(key);
    if (body === undefined) {
      const [a, b] = [section.points[j] as LocalPoint, section.points[j + 1] as LocalPoint];
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      body = new Path2D();
      if (length > 0) {
        const [ux, uy] = [(b.x - a.x) / length, (b.y - a.y) / length];
        const [ax, ay, bx, by] = [a.x - ux * before, a.y - uy * before, b.x + ux * after, b.y + uy * after];
        const [nx, ny] = [-uy, ux];
        body.moveTo(ax + (nx * a.width) / 2, ay + (ny * a.width) / 2);
        body.lineTo(bx + (nx * b.width) / 2, by + (ny * b.width) / 2);
        body.lineTo(bx - (nx * b.width) / 2, by - (ny * b.width) / 2);
        body.lineTo(ax - (nx * a.width) / 2, ay - (ny * a.width) / 2);
        body.closePath();
      }
      shapes.set(key, body);
    }
    return body;
  }

  /** The shape of the points `i` to `j` of a section, in its own units, remembered with the section. */
  private pieceShape(section: Section, i: number, j: number): Path2D {
    let shapes = this.pieceShapes.get(section);
    if (shapes === undefined) {
      shapes = new Map();
      this.pieceShapes.set(section, shapes);
    }
    const key = `${i}:${j}`;
    let shape = shapes.get(key);
    if (shape === undefined) {
      shape = new Path2D(svgPath(strokeOutline(section.points.slice(i, j + 1))));
      shapes.set(key, shape);
    }
    return shape;
  }

  /** The band around the screen, hatched on the slant: it says that what covers the screen is a background. */
  private backgroundFrameFor(viewport: Viewport): Path {
    const { width, height } = viewport;
    const known = this.backgroundFrame;
    if (known !== null && known.width === width && known.height === height) return known.path;
    const band = BACKGROUND_BAND;
    const stripes: PathCommand[] = [];
    const stripe = (points: readonly (readonly [number, number])[]): void => {
      points.forEach(([x, y], i) => stripes.push({ type: i === 0 ? "M" : "L", x, y }));
      stripes.push({ type: "Z" });
    };
    for (let x = -band; x < width; x += 2 * band) {
      stripe([[x, band], [x + band, 0], [x + 2 * band, 0], [x + band, band]]);
      stripe([[x, height], [x + band, height - band], [x + 2 * band, height - band], [x + band, height]]);
    }
    for (let y = band; y < height - band; y += 2 * band) {
      stripe([[0, y + band], [band, y], [band, y + band], [0, y + 2 * band]]);
      stripe([[width - band, y + band], [width, y], [width, y + band], [width - band, y + 2 * band]]);
    }
    const path = this.pathOf(stripes);
    path.set("fill", BACKGROUND_FRAME_COLOR);
    place(path, ON_THE_SCREEN);
    this.backgroundFrame = { width, height, path };
    return path;
  }

  /** The marks of a held key around the selection: a white line under blue ones, and white squares edged in blue. */
  private handlesFor(handles: SelectionHandles): Path[] {
    const { lines, boxes } = handleMarks(handles);
    const shapes: Path[] = [];
    if (lines.length > 0) {
      for (const [stroke, strokeWidth] of [["#ffffff", HANDLE_HALO], [this.selectionColor, HANDLE_LINE]] as const) {
        const path = this.pathOf(lines);
        path.set({ fill: "", stroke, strokeWidth, strokeLineCap: "round", strokeLineJoin: "round" });
        place(path, ON_THE_SCREEN);
        shapes.push(path);
      }
    }
    if (boxes.length > 0) {
      const path = this.pathOf(boxes);
      path.set({ fill: "#ffffff", stroke: this.selectionColor, strokeWidth: HANDLE_LINE });
      place(path, ON_THE_SCREEN);
      shapes.push(path);
    }
    return shapes;
  }

  private pathOf(commands: readonly PathCommand[]): Path {
    return new Path(toPathData(commands), { stroke: null, strokeWidth: 0, objectCaching: false, selectable: false, evented: false });
  }

  private pathFor(placed: PlacedSection): Path {
    const known = this.paths.get(placed);
    if (known !== undefined) return known;
    const { section } = placed;
    let outline = this.outlines.get(section);
    if (outline === undefined) {
      outline = toPathData(strokeOutline(section.points));
      this.outlines.set(section, outline);
    }
    const path = new Path(outline, {
      stroke: null,
      strokeWidth: 0,
      objectCaching: false,
      selectable: false,
      evented: false,
    });
    this.paths.set(placed, path);
    return path;
  }
}

/** What places a path given in the coordinates of the screen. */
const ON_THE_SCREEN: SectionProjection = { origin: { x: 0, y: 0 }, scale: 1, turn: { cos: 1, sin: 0 }, mirror: false };

/**
 * Places a section's path so that its local point `(x, y)` lands at `origin + R · M · (x, y) * scale`, `R` being
 * the turn of the view and of the object, `M` its mirror. A fabric `Path` draws its coordinates minus
 * `pathOffset` (the centre of its box) around its own centre, and `applyTransformToObject` positions the object by
 * that centre.
 */
function place(path: Path, projection: SectionProjection): void {
  const { origin, scale, turn, mirror } = projection;
  const m = mirror ? -1 : 1;
  const centre = turned(turn, path.pathOffset.x * scale, m * path.pathOffset.y * scale);
  util.applyTransformToObject(path, [
    turn.cos * scale,
    turn.sin * scale,
    -turn.sin * scale * m,
    turn.cos * scale * m,
    origin.x + centre.x,
    origin.y + centre.y,
  ]);
  path.setCoords();
}

/**
 * Places the dashed frame around a selection, at its angle, a few pixels away from the ink. In a straight frame,
 * its 1-pixel line lies on whole pixels. A side far beyond the screen is drawn just outside it, since the canvas
 * computes with single precision. Returns `false` when the frame cannot be seen.
 */
function placeFrame(rect: Rect, frame: RectangleOnScreen, viewport: Viewport): boolean {
  const { center, angle } = frame;
  if (!(Number.isFinite(center.x) && Number.isFinite(center.y))) return false;
  const turn = turnOf(angle);
  const middle = { x: viewport.width / 2, y: viewport.height / 2 };
  const reach = Math.hypot(middle.x, middle.y) + OFF_SCREEN_MARGIN; // the screen is this close to its middle, whatever the turn
  const seen = unturned(turn, middle.x - center.x, middle.y - center.y); // the middle of the screen, along the frame's sides
  const halfWidth = frame.width / 2 + FRAME_PADDING;
  const halfHeight = frame.height / 2 + FRAME_PADDING;
  let left = Math.max(-halfWidth, seen.x - reach);
  let right = Math.min(halfWidth, seen.x + reach);
  let top = Math.max(-halfHeight, seen.y - reach);
  let bottom = Math.min(halfHeight, seen.y + reach);
  if (left > right || top > bottom) return false;
  if (angle === 0) {
    // a line centred on a half pixel covers whole pixels
    const snap = (side: number, at: number): number => Math.round(at + side) + 0.5 - at;
    [left, right, top, bottom] = [snap(left, center.x), snap(right, center.x), snap(top, center.y), snap(bottom, center.y)];
  }
  const shift = turned(turn, (left + right) / 2, (top + bottom) / 2);
  rect.set({ width: right - left, height: bottom - top });
  util.applyTransformToObject(rect, [turn.cos, turn.sin, -turn.sin, turn.cos, center.x + shift.x, center.y + shift.y]);
  rect.setCoords();
  return true;
}

/**
 * Places a rectangle on the screen, its 1-pixel line on whole pixels. A side far beyond the screen is drawn just
 * outside it, since the canvas computes with single precision. Returns `false` when the rectangle cannot be seen.
 */
function placeBox(rect: Rect, box: ScreenBounds, viewport: Viewport): boolean {
  if (box.right < 0 || box.left > viewport.width || box.bottom < 0 || box.top > viewport.height) return false;
  const clamp = (value: number, size: number): number => Math.round(Math.min(size + OFF_SCREEN_MARGIN, Math.max(-OFF_SCREEN_MARGIN, value)));
  const left = clamp(box.left, viewport.width);
  const top = clamp(box.top, viewport.height);
  // `left` and `top` are the outer edge of the line: a 1-pixel line centred half a pixel inside covers whole pixels
  rect.set({ left, top, width: clamp(box.right, viewport.width) - left, height: clamp(box.bottom, viewport.height) - top });
  rect.setCoords();
  return true;
}
