/**
 * The marks drawn over a drawing: the frames of the selection and of its groups, the marks of a held key around it, the
 * rectangle being dragged, the brush and the swatch, what a fill would fill, and the band that marks a background.
 * Each becomes convex polygons (or, with `evenOdd`, polygons filled by the even-odd rule) in pixels of the screen
 * (CSS pixels times the device pixel ratio). Straight lines along the axes lie on whole pixels and are a whole number of
 * pixels thick, so that they look sharp on a dense screen too.
 */
import {
  SELECTION_FRAME_PADDING,
  type Ink,
  type PolygonCorner,
  type RectangleOnScreen,
  type Scene,
  type ScreenBounds,
  type SelectionHandles,
  type Viewport,
  arcChords,
  capsulePolygon,
  discPolygon,
  rectangleOnScreen,
  turnOf,
  turned,
  unturned,
} from "@eurekanvas/engine";
import type { Rgba } from "./gl";
import { polygonsOf } from "./pieces";

/** Something to paint: convex polygons, each painted once, or polygons filled by the even-odd rule. */
export interface MarkShape {
  readonly polygons: readonly (readonly PolygonCorner[])[];
  readonly paint: Rgba;
  readonly evenOdd?: boolean;
}

export interface MarkColors {
  /** The frame of the selection, the marks of a held key, the rectangle dragged from left to right. */
  readonly selection: Rgba;
  /** The rectangle dragged from right to left, which takes what it touches. */
  readonly touching: Rgba;
}

// in CSS pixels
const HANDLE_CROSS = 5;
const HANDLE_SQUARE = 4;
const HANDLE_ARROW = 12;
const HANDLE_HEAD = 5;
const HANDLE_ARC = 22;
/** The line of the marks of a held key, and the white line under it. */
const HANDLE_LINE = 1.5;
const HANDLE_HALO = 4;
/** How far beyond the screen a side of a frame far away is drawn. */
const OFF_SCREEN_MARGIN = 10;
/** The width of the band that marks a background, along the edges of the screen. */
const BACKGROUND_BAND = 8;
const SWATCH_RADIUS = 8;
const BAND_FILL_OPACITY = 0.12;
/** Dashes and gaps of a dashed line, in lines' widths. */
const DASHES = [6, 4] as const;

const WHITE: Rgba = [1, 1, 1, 1];
const PARENT_FRAME: Rgba = [0x99 / 255, 0x99 / 255, 0x99 / 255, 1];
const OUTLINE: Rgba = [0x88 / 255, 0x88 / 255, 0x88 / 255, 1];
const BACKGROUND_FRAME: Rgba = OUTLINE;

/** How far, in pixels of the screen, the chords of a round mark may be from it. */
const TOLERANCE = 1 / 16;

/** An ink as a colour and an opacity from 0 to 1, or `null` when it cannot be seen. */
export function rgbaOfInk(ink: Ink): Rgba | null {
  if (ink.color === "transparent" || ink.opacity === 0) return null;
  const value = Number.parseInt(ink.color.slice(1), 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255, ink.opacity];
}

/** The thickness, in pixels of the screen, of a line one CSS pixel thick: a whole number, at least 1. */
export function lineWidth(ratio: number): number {
  return Math.max(1, Math.round(ratio));
}

const box = (left: number, top: number, right: number, bottom: number): PolygonCorner[] => [
  { x: left, y: top },
  { x: right, y: top },
  { x: right, y: bottom },
  { x: left, y: bottom },
];

/**
 * The line along the inside of a box on the screen, `width` thick, solid or dashed. The dashes go round the box from
 * its top left corner, clockwise, and go on from one side to the next.
 */
export function boxLine(left: number, top: number, right: number, bottom: number, width: number, dashed: boolean): PolygonCorner[][] {
  const w = Math.min(width, (right - left) / 2, (bottom - top) / 2);
  if (!(w > 0)) return [];
  // each side: where it starts and ends along its way round, and the band it covers between two positions
  const sides: { readonly length: number; readonly band: (from: number, to: number) => PolygonCorner[] }[] = [
    { length: right - left, band: (a, b) => box(left + a, top, left + b, top + w) },
    { length: bottom - top, band: (a, b) => box(right - w, top + a, right, top + b) },
    { length: right - left, band: (a, b) => box(right - b, bottom - w, right - a, bottom) },
    { length: bottom - top, band: (a, b) => box(left, bottom - b, left + w, bottom - a) },
  ];
  if (!dashed) return sides.map((side) => side.band(0, side.length));
  const [dash, gap] = [DASHES[0] * width, DASHES[1] * width];
  const out: PolygonCorner[][] = [];
  let start = 0;
  for (const side of sides) {
    // the dashes that meet this side, from the start of the pattern before it
    const first = Math.floor(start / (dash + gap)) * (dash + gap);
    for (let at = first; at < start + side.length; at += dash + gap) {
      const [a, b] = [Math.max(at, start) - start, Math.min(at + dash, start + side.length) - start];
      if (b > a) out.push(side.band(a, b));
    }
    start += side.length;
  }
  return out;
}

/** The line along the sides of a turned rectangle, `width` thick, centred on them, solid or dashed. */
function turnedLine(center: PolygonCorner, angle: number, halfWidth: number, halfHeight: number, width: number, dashed: boolean): PolygonCorner[][] {
  const turn = turnOf(angle);
  const at = (x: number, y: number): PolygonCorner => {
    const p = turned(turn, x, y);
    return { x: center.x + p.x, y: center.y + p.y };
  };
  const corners = [at(-halfWidth, -halfHeight), at(halfWidth, -halfHeight), at(halfWidth, halfHeight), at(-halfWidth, halfHeight)];
  const out: PolygonCorner[][] = [];
  const [dash, gap] = [DASHES[0] * width, DASHES[1] * width];
  let start = 0;
  corners.forEach((p, i) => {
    const q = corners[(i + 1) % 4] as PolygonCorner;
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    if (!(length > 0)) return;
    const [ux, uy] = [(q.x - p.x) / length, (q.y - p.y) / length];
    const [nx, ny] = [(-uy * width) / 2, (ux * width) / 2];
    // a piece of the side, with half a line more at a corner so that the corners are full
    const piece = (a: number, b: number): PolygonCorner[] => {
      const [from, to] = [a === 0 ? -width / 2 : a, b === length ? length + width / 2 : b];
      const [s, e] = [{ x: p.x + ux * from, y: p.y + uy * from }, { x: p.x + ux * to, y: p.y + uy * to }];
      return [
        { x: s.x - nx, y: s.y - ny },
        { x: e.x - nx, y: e.y - ny },
        { x: e.x + nx, y: e.y + ny },
        { x: s.x + nx, y: s.y + ny },
      ];
    };
    if (!dashed) out.push(piece(0, length));
    else {
      const first = Math.floor(start / (dash + gap)) * (dash + gap);
      for (let d = first; d < start + length; d += dash + gap) {
        const [a, b] = [Math.max(d, start) - start, Math.min(d + dash, start + length) - start];
        if (b > a) out.push(piece(a, b));
      }
    }
    start += length;
  });
  return out;
}

/**
 * The dashed line around a selection, at its angle, a few pixels away from its ink. Straight (at a quarter turn too),
 * its line lies on whole pixels. A side far beyond the screen is drawn just outside it, since the graphics card
 * computes with single precision. Nothing when it cannot be seen.
 */
export function frameLine(frame: RectangleOnScreen, viewport: Viewport, ratio: number): PolygonCorner[][] {
  const { center, angle } = frame;
  if (!(Number.isFinite(center.x) && Number.isFinite(center.y))) return [];
  const straight = angle % 90 === 0;
  const across = angle === 90 || angle === 270;
  // a frame at a quarter turn is the same rectangle, straight, its sides swapped
  const turn = turnOf(straight ? 0 : angle);
  const middle = { x: viewport.width / 2, y: viewport.height / 2 };
  const reach = Math.hypot(middle.x, middle.y) + OFF_SCREEN_MARGIN; // the screen is this close to its middle, whatever the turn
  const seen = unturned(turn, middle.x - center.x, middle.y - center.y); // the middle of the screen, along the frame's sides
  const halfWidth = (across ? frame.height : frame.width) / 2 + SELECTION_FRAME_PADDING;
  const halfHeight = (across ? frame.width : frame.height) / 2 + SELECTION_FRAME_PADDING;
  const left = Math.max(-halfWidth, seen.x - reach);
  const right = Math.min(halfWidth, seen.x + reach);
  const top = Math.max(-halfHeight, seen.y - reach);
  const bottom = Math.min(halfHeight, seen.y + reach);
  if (left > right || top > bottom) return [];
  const width = lineWidth(ratio);
  if (straight) {
    // each side a line `width` pixels thick on whole pixels, around the side (at 100 %, on the pixel after it)
    const edge = (at: number): number => Math.round(at * ratio - (width - 1) / 2);
    const [l, t] = [edge(center.x + left), edge(center.y + top)];
    const [r, b] = [Math.max(edge(center.x + right), l) + width, Math.max(edge(center.y + bottom), t) + width];
    return boxLine(l, t, r, b, width, true);
  }
  const shift = turned(turn, (left + right) / 2, (top + bottom) / 2);
  const c = { x: (center.x + shift.x) * ratio, y: (center.y + shift.y) * ratio };
  return turnedLine(c, angle, ((right - left) / 2) * ratio, ((bottom - top) / 2) * ratio, width, true);
}

/**
 * The rectangle being dragged, in pixels of the screen: its sides on whole pixels, those far beyond the screen just
 * outside it. `null` when it cannot be seen.
 */
export function bandBox(bounds: ScreenBounds, viewport: Viewport, ratio: number): { left: number; top: number; right: number; bottom: number } | null {
  if (bounds.right < 0 || bounds.left > viewport.width || bounds.bottom < 0 || bounds.top > viewport.height) return null;
  const clamp = (value: number, size: number): number => Math.round(Math.min(size + OFF_SCREEN_MARGIN, Math.max(-OFF_SCREEN_MARGIN, value)) * ratio);
  const [left, top] = [clamp(bounds.left, viewport.width), clamp(bounds.top, viewport.height)];
  // the line of each side on the pixels after it
  const width = lineWidth(ratio);
  return { left, top, right: Math.max(clamp(bounds.right, viewport.width), left) + width, bottom: Math.max(clamp(bounds.bottom, viewport.height), top) + width };
}

/** The marks of a held key around the selection, in CSS pixels: lines (each a list of points) and squares. */
export function handleMarks({ kind, center, angle, at }: SelectionHandles): { readonly lines: PolygonCorner[][]; readonly squares: PolygonCorner[][] } {
  const turn = turnOf(angle);
  const lines: PolygonCorner[][] = [];
  const squares: PolygonCorner[][] = [];
  // an arrowhead at `tip`, pointing along the unit vector `(dx, dy)`
  const head = (tip: PolygonCorner, dx: number, dy: number): void => {
    for (const side of [-1, 1]) {
      const [c, s] = [Math.cos(0.6), side * Math.sin(0.6)];
      lines.push([tip, { x: tip.x - HANDLE_HEAD * (dx * c - dy * s), y: tip.y - HANDLE_HEAD * (dx * s + dy * c) }]);
    }
  };
  if (kind !== "mirror") {
    for (const [x, y] of [[1, 0], [0, 1]] as const) {
      const v = turned(turn, x * HANDLE_CROSS, y * HANDLE_CROSS);
      lines.push([{ x: center.x - v.x, y: center.y - v.y }, { x: center.x + v.x, y: center.y + v.y }]);
    }
  }
  for (const [i, p] of at.entries()) {
    if (kind === "scale") {
      squares.push(
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => {
          const v = turned(turn, (x as number) * HANDLE_SQUARE, (y as number) * HANDLE_SQUARE);
          return { x: p.x + v.x, y: p.y + v.y };
        }),
      );
    } else if (kind === "turn") {
      // along the circle around the center, through the mark, both ways: the way the selection turns
      const radius = Math.hypot(p.x - center.x, p.y - center.y);
      const middle = Math.atan2(p.y - center.y, p.x - center.x);
      const half = HANDLE_ARC / 2 / radius;
      const point = (a: number): PolygonCorner => ({ x: center.x + radius * Math.cos(a), y: center.y + radius * Math.sin(a) });
      const n = arcChords(radius, 2 * half, TOLERANCE);
      lines.push(Array.from({ length: n + 1 }, (_, k) => point(middle - half + (2 * half * k) / n)));
      head(point(middle + half), -Math.sin(middle + half), Math.cos(middle + half));
      head(point(middle - half), Math.sin(middle - half), -Math.cos(middle - half));
    } else {
      // left and right sides: along the frame's width; top and bottom: along its height
      const u = i % 2 === 0 ? turned(turn, 1, 0) : turned(turn, 0, 1);
      const [a, b] = [{ x: p.x - u.x * HANDLE_ARROW, y: p.y - u.y * HANDLE_ARROW }, { x: p.x + u.x * HANDLE_ARROW, y: p.y + u.y * HANDLE_ARROW }];
      lines.push([a, b]);
      head(b, u.x, u.y);
      head(a, -u.x, -u.y);
    }
  }
  return { lines, squares };
}

/** Lines through points, `width` thick, with round ends and joins: one capsule a segment. */
function roundLines(lines: readonly (readonly PolygonCorner[])[], width: number): PolygonCorner[][] {
  const out: PolygonCorner[][] = [];
  for (const line of lines) {
    for (let i = 0; i + 1 < line.length; i++) {
      const [p, q] = [line[i] as PolygonCorner, line[i + 1] as PolygonCorner];
      out.push(capsulePolygon({ x: p.x, y: p.y, width }, { x: q.x, y: q.y, width }, TOLERANCE));
    }
  }
  return out;
}

/** A square (or any convex polygon) grown or shrunk by `by` around its middle, along its diagonals. */
function grown(polygon: readonly PolygonCorner[], by: number): PolygonCorner[] {
  const c = polygon.reduce((s, p) => ({ x: s.x + p.x / polygon.length, y: s.y + p.y / polygon.length }), { x: 0, y: 0 });
  return polygon.map((p) => {
    const d = Math.hypot(p.x - c.x, p.y - c.y);
    const k = (d + by * Math.SQRT2) / d;
    return { x: c.x + (p.x - c.x) * k, y: c.y + (p.y - c.y) * k };
  });
}

const scaled = (polygon: readonly PolygonCorner[], ratio: number): PolygonCorner[] => polygon.map((p) => ({ x: p.x * ratio, y: p.y * ratio }));

/** The stripes along the edges of the screen that say that the ink there is a background, in CSS pixels. */
export function backgroundStripes(viewport: Viewport): PolygonCorner[][] {
  const { width, height } = viewport;
  const band = BACKGROUND_BAND;
  const stripes: PolygonCorner[][] = [];
  const stripe = (points: readonly (readonly [number, number])[]): void => {
    stripes.push(points.map(([x, y]) => ({ x, y })));
  };
  for (let x = -band; x < width; x += 2 * band) {
    stripe([[x, band], [x + band, 0], [x + 2 * band, 0], [x + band, band]]);
    stripe([[x, height], [x + band, height - band], [x + 2 * band, height - band], [x + band, height]]);
  }
  for (let y = band; y < height - band; y += 2 * band) {
    stripe([[0, y + band], [band, y], [band, y + band], [0, y + 2 * band]]);
    stripe([[width - band, y + band], [width, y], [width, y + band], [width - band, y + 2 * band]]);
  }
  return stripes;
}

/** A disc of an ink with a thin grey edge: the brush, or the swatch. */
function disc(center: PolygonCorner, radius: number, ink: Ink, ratio: number): MarkShape[] {
  const [x, y, r] = [center.x * ratio, center.y * ratio, radius * ratio];
  const shapes: MarkShape[] = [];
  const paint = rgbaOfInk(ink);
  if (paint !== null && r > 0) shapes.push({ polygons: [discPolygon(x, y, r, TOLERANCE)], paint });
  // the edge: a line one CSS pixel wide, centred on the circle
  const half = ratio / 2;
  const inner = r - half > 0 ? [discPolygon(x, y, r - half, TOLERANCE)] : [];
  shapes.push({ polygons: [discPolygon(x, y, r + half, TOLERANCE), ...inner], paint: OUTLINE, evenOdd: true });
  return shapes;
}

/**
 * The marks of a scene, in drawing order, in pixels of the screen (`ratio` of them a CSS pixel): what a fill would
 * fill, the frames of the groups around the selection, its frame, the marks of a held key, the rectangle being dragged,
 * the brush, the swatch, and the band that marks a background (`background`: some ink on the screen is one).
 */
export function marksOf(scene: Scene, ratio: number, colors: MarkColors, background: boolean): MarkShape[] {
  const { camera, viewport } = scene;
  const width = lineWidth(ratio);
  const shapes: MarkShape[] = [];
  if (scene.fillPreview && scene.fillPreview.copies === undefined) {
    const paint = rgbaOfInk(scene.fillPreview.ink);
    if (paint !== null) shapes.push({ polygons: polygonsOf(scene.fillPreview.commands).map((p) => scaled(p, ratio)), paint, evenOdd: true });
  }
  for (const parent of scene.parentFrames ?? []) {
    const line = frameLine(rectangleOnScreen(camera, viewport, parent), viewport, ratio);
    if (line.length > 0) shapes.push({ polygons: line, paint: PARENT_FRAME });
  }
  if (scene.selectionFrame) {
    // the frame follows the axes of the drawing, or of the selected object: it turns with them
    const line = frameLine(rectangleOnScreen(camera, viewport, scene.selectionFrame), viewport, ratio);
    if (line.length > 0) shapes.push({ polygons: line, paint: colors.selection });
  }
  if (scene.handles) {
    const { lines, squares } = handleMarks(scene.handles);
    const inPixels = lines.map((line) => scaled(line, ratio));
    if (inPixels.length > 0) {
      shapes.push({ polygons: roundLines(inPixels, HANDLE_HALO * ratio), paint: WHITE });
      shapes.push({ polygons: roundLines(inPixels, HANDLE_LINE * ratio), paint: colors.selection });
    }
    for (const square of squares) {
      const s = scaled(square, ratio);
      const half = (HANDLE_LINE * ratio) / 2;
      shapes.push({ polygons: [s], paint: WHITE });
      shapes.push({ polygons: [grown(s, half), grown(s, -half)], paint: colors.selection, evenOdd: true });
    }
  }
  if (scene.band) {
    const { from, to, mode } = scene.band;
    const placed = bandBox({ left: Math.min(from.x, to.x), top: Math.min(from.y, to.y), right: Math.max(from.x, to.x), bottom: Math.max(from.y, to.y) }, viewport, ratio);
    if (placed !== null) {
      const color = mode === "inside" ? colors.selection : colors.touching;
      const { left, top, right, bottom } = placed;
      shapes.push({ polygons: [box(left, top, right, bottom)], paint: [color[0], color[1], color[2], BAND_FILL_OPACITY] });
      shapes.push({ polygons: boxLine(left, top, right, bottom, width, mode !== "inside"), paint: color });
    }
  }
  if (scene.brush) shapes.push(...disc(scene.brush.center, scene.brush.radius, scene.brush.ink, ratio));
  if (scene.swatch) shapes.push(...disc(scene.swatch.center, SWATCH_RADIUS, scene.swatch.ink, ratio));
  if (background) shapes.push({ polygons: backgroundStripes(viewport).map((p) => scaled(p, ratio)), paint: BACKGROUND_FRAME });
  return shapes.filter((shape) => shape.polygons.length > 0);
}
