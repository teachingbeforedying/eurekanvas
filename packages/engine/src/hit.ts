/**
 * Finding the objects of a drawing: the ones drawn under a point of the screen, and the ones in a rectangle of
 * the world. Also the frames drawn around a selection.
 *
 * Under a point, only what is drawn counts, as the renderer draws it. A rectangle is compared with exact
 * positions instead, so it works at any depth, for objects too small or too far to be drawn as well. Its sides
 * may follow a turned view (see `OrientedRectangle`). Objects are where their transforms put them.
 */

import {
  type Camera,
  ORIGIN,
  type Point,
  type ScreenPoint,
  type Turn,
  type Viewport,
  normalizeAngle,
  screenToWorld,
  turnOf,
  turned,
  unturned,
  worldToScreen,
} from "./camera";
import { type Ink, type Item, mixInks, withTransform } from "./drawing";
import { type Dyadic, add, compare, fromNumber, mul, neg, shift, sub, toNumber } from "./dyadic";
import { coversScreen, fillOutline, insideFill, insidePolygons, selectDrawableFills, strokeRuns } from "./fill";
import type { PathCommand } from "./outline";
import { type PlacedCopy, type PlacedSection, type SectionProjection, backgroundWidth, localPointOf, placedSections, sectionExtent } from "./placement";
import { DEFAULT_MAX_REACH_PIXELS, type DrawableSection, type SelectionOptions, drawableProjection, selectDrawableSections } from "./render";
import type { LocalPoint } from "./stroke";
import { turnedExactly } from "./transform";

/** An exact rectangle of the world, with `minX <= maxX` and `minY <= maxY`. */
export interface WorldBounds {
  readonly minX: Dyadic;
  readonly minY: Dyadic;
  readonly maxX: Dyadic;
  readonly maxY: Dyadic;
}

/** A rectangle on the screen, in pixels. Its sides are infinite when they are too far away to be a `number`. */
export interface ScreenBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * A rectangle whose sides follow axes turned by `-angle` degrees: a world point `w` is in it when its coordinates
 * `R(angle) · (w - origin)`, computed exactly, are in `bounds`. A rectangle dragged on the screen is one (see
 * `screenRectangle`: its sides follow the screen); so is the frame of an object turned by `-angle`. With an angle
 * of 0, it is the plain rectangle `origin + bounds`.
 */
export interface OrientedRectangle {
  readonly origin: Point;
  readonly angle: number;
  readonly bounds: WorldBounds;
}

/**
 * Which objects a rectangle takes, as in AutoCAD: `inside`, the objects entirely inside it (dragged from left
 * to right); `touching`, the objects it touches (dragged from right to left).
 */
export type RectangleMode = "inside" | "touching";

/** A placed section's local point in turned, mirrored axes: `R · M · local`. */
function placedLocal(turn: Turn, mirror: boolean, p: { readonly x: number; readonly y: number }): ScreenPoint {
  return turned(turn, p.x, mirror ? -p.y : p.y);
}

/**
 * Whether the ink of a section comes within `tolerance` of the point `(qx, qy)`, all in the section's local
 * units. The thickness at a point of a segment is taken as the linear blend of the thicknesses of its ends,
 * which is what the tapered capsules of the outline draw, to within a sliver. Ink at least `limit` thick is a
 * background: it does not count.
 */
function nearInk(points: readonly LocalPoint[], qx: number, qy: number, tolerance: number, limit: number): boolean {
  const first = points[0];
  if (first === undefined) return false;
  if (points.length === 1) return first.width < limit && Math.hypot(qx - first.x, qy - first.y) <= first.width / 2 + tolerance;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as LocalPoint;
    const b = points[i] as LocalPoint;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length2 = dx * dx + dy * dy;
    const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((qx - a.x) * dx + (qy - a.y) * dy) / length2));
    const half = (a.width + (b.width - a.width) * t) / 2;
    if (2 * half < limit && Math.hypot(qx - (a.x + dx * t), qy - (a.y + dy * t)) <= half + tolerance) return true;
  }
  return false;
}

function sectionHit(placed: PlacedSection, projection: SectionProjection, p: ScreenPoint, tolerancePixels: number, limit: number): boolean {
  const { origin, scale, turn, mirror } = projection;
  const back = unturned(turn, p.x - origin.x, p.y - origin.y);
  const qx = back.x / scale;
  const qy = (mirror ? -back.y : back.y) / scale;
  const tolerance = tolerancePixels / scale;
  const extent = sectionExtent(placed.section);
  const reach = extent.maxWidth / 2 + tolerance;
  if (qx < extent.minX - reach || qx > extent.maxX + reach || qy < extent.minY - reach || qy > extent.maxY + reach) return false;
  return nearInk(placed.section.points, qx, qy, tolerance, limit);
}

/** Whether `p` on the screen is in the ink of a copy of ink, as it is drawn, however small. */
function inCopy(placed: PlacedSection, camera: Camera, viewport: Viewport, p: ScreenPoint): boolean {
  const [drawn] = selectDrawableSections([placed], camera, viewport, { minPixels: 0 });
  if (drawn === undefined) return false;
  return drawn.outline !== null ? insideOutline(drawn.outline, p) : drawn.projection !== null && sectionHit(placed, drawn.projection, p, 0, Infinity);
}

/**
 * Whether `p` on the screen is inside a fill as it is drawn: inside its polygons of path commands (even-odd), and,
 * for an area with copies of ink, in the ink of one that adds (if any does), in the ink of none that cuts.
 */
export function insideDrawnFill(commands: readonly PathCommand[], copies: readonly PlacedCopy[] | undefined, camera: Camera, viewport: Viewport, p: ScreenPoint): boolean {
  if (!insideFill(commands, p)) return false;
  if (copies === undefined) return true;
  const adding = copies.filter((copy) => copy.add);
  if (adding.length > 0 && !adding.some((copy) => inCopy(copy.placed, camera, viewport, p))) return false;
  return !copies.some((copy) => !copy.add && inCopy(copy.placed, camera, viewport, p));
}

/**
 * Whether `p` is inside the fill of one of these placed sections' strokes, as it is drawn on the screen; a fill that
 * covers the whole screen is a background there, and does not count.
 */
function insideAFill(sections: readonly PlacedSection[], camera: Camera, viewport: Viewport, p: ScreenPoint, options: SelectionOptions): boolean {
  return strokeRuns(sections).some((run) => {
    const { fill, copies } = run[0] as PlacedSection;
    if (fill === undefined) return false;
    const commands = fillOutline(run, camera, viewport, options.maxReachPixels ?? DEFAULT_MAX_REACH_PIXELS);
    return insideDrawnFill(commands, copies, camera, viewport, p) && !coversScreen(commands, viewport);
  });
}

/**
 * The objects drawn at `p` on the screen, or whose ink is at most `tolerance` pixels away, topmost first, as
 * indices into `items`. Only what is drawn counts: a section that `selectDrawableSections` leaves out (too
 * small...) cannot be hit, and neither can ink that is a background there. The inside of a filled stroke counts as
 * its ink (without the tolerance), unless it covers the screen. A group is hit when one of its strokes is.
 */
export function itemsAt(
  items: readonly Item[],
  camera: Camera,
  viewport: Viewport,
  p: ScreenPoint,
  tolerance = 0,
  options: SelectionOptions = {},
): number[] {
  const hits: number[] = [];
  for (let index = items.length - 1; index >= 0; index--) {
    const sections = placedSections(items[index] as Item);
    const hit =
      sections.some((placed) => {
        const projection = drawableProjection(placed, camera, viewport, options);
        return projection !== null && sectionHit(placed, projection, p, tolerance, backgroundWidth(placed, camera, viewport));
      }) || insideAFill(sections, camera, viewport, p, options);
    if (hit) hits.push(index);
  }
  return hits;
}

/** Whether a point is inside one of the contours of an outline cut to the screen, which are convex polygons. */
function insideOutline(commands: readonly PathCommand[], p: ScreenPoint): boolean {
  const contours: ScreenPoint[][] = [];
  for (const command of commands) {
    if (command.type === "M") contours.push([{ x: command.x, y: command.y }]);
    else if (command.type === "L") contours[contours.length - 1]?.push({ x: command.x, y: command.y });
  }
  return contours.some((polygon) => {
    let side = 0;
    return polygon.every((a, i) => {
      const b = polygon[(i + 1) % polygon.length] as ScreenPoint;
      const cross = Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));
      if (cross === 0) return true;
      if (side === 0) side = cross;
      return cross === side;
    });
  });
}

/**
 * The ink of a section at its local point `q`, when its ink changes along it: on the capsule that covers `q` the
 * most, mixed between the inks of its ends where `q` is along it.
 */
function inkNear(placed: PlacedSection, q: ScreenPoint): Ink {
  const inks = placed.inks;
  const points = placed.section.points;
  if (inks === undefined) return placed.ink;
  let best = { inside: Infinity, ink: placed.ink };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as LocalPoint;
    const b = points[i] as LocalPoint;
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const length2 = dx * dx + dy * dy;
    const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((q.x - a.x) * dx + (q.y - a.y) * dy) / length2));
    const inside = Math.hypot(q.x - (a.x + dx * t), q.y - (a.y + dy * t)) - (a.width + (b.width - a.width) * t) / 2;
    if (inside < best.inside) best = { inside, ink: mixInks(inks[i - 1] as Ink, inks[i] as Ink, t) };
  }
  return best.ink;
}

/**
 * The ink drawn on top at `p` on the screen, backgrounds included; `null` on the bare page. What is drawn decides, as
 * `selectDrawableSections` and `selectDrawableFills` give it: the edge of a section seen from very deep is where its
 * outline cut to the screen puts it, exactly; the fill of a stroke is under its line, over the strokes before it.
 * Where the ink changes along a stroke, it is the one at `p`.
 */
export function inkAt(items: readonly Item[], camera: Camera, viewport: Viewport, p: ScreenPoint): Ink | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const sections = placedSections(items[index] as Item);
    const drawable = selectDrawableSections(sections, camera, viewport);
    const fills = selectDrawableFills(sections, camera, viewport);
    const runs = strokeRuns(sections);
    for (let r = runs.length - 1; r >= 0; r--) {
      const owner = (runs[r] as PlacedSection[])[0]?.owner;
      const own = drawable.filter((each) => each.placed.owner === owner);
      for (let i = own.length - 1; i >= 0; i--) {
        const { placed, projection, outline } = own[i] as DrawableSection;
        if (outline !== null ? insideOutline(outline, p) : projection !== null && sectionHit(placed, projection, p, 0, Infinity)) {
          return placed.inks === undefined ? placed.ink : inkNear(placed, localPointOf(placed, screenToWorld(camera, viewport, p)));
        }
      }
      const fill = fills.find((each) => each.owner === owner);
      if (fill !== undefined && insideDrawnFill(fill.commands, fill.copies, camera, viewport, p)) return fill.ink;
    }
  }
  return null;
}

/** The exact rectangle with these two opposite corners. */
export function boundsFromCorners(a: Point, b: Point): WorldBounds {
  const [minX, maxX] = compare(a.x, b.x) <= 0 ? [a.x, b.x] : [b.x, a.x];
  const [minY, maxY] = compare(a.y, b.y) <= 0 ? [a.y, b.y] : [b.y, a.y];
  return { minX, minY, maxX, maxY };
}

export function unionBounds(a: WorldBounds, b: WorldBounds): WorldBounds {
  return {
    minX: compare(a.minX, b.minX) <= 0 ? a.minX : b.minX,
    minY: compare(a.minY, b.minY) <= 0 ? a.minY : b.minY,
    maxX: compare(a.maxX, b.maxX) >= 0 ? a.maxX : b.maxX,
    maxY: compare(a.maxY, b.maxY) >= 0 ? a.maxY : b.maxY,
  };
}

function boundsAround(points: readonly Point[]): WorldBounds {
  const first = points[0] as Point;
  return points.slice(1).reduce((bounds, p) => unionBounds(bounds, boundsFromCorners(p, p)), boundsFromCorners(first, first));
}

function intersects(a: WorldBounds, b: WorldBounds): boolean {
  return compare(a.minX, b.maxX) <= 0 && compare(b.minX, a.maxX) <= 0 && compare(a.minY, b.maxY) <= 0 && compare(b.minY, a.maxY) <= 0;
}

function contains(outer: WorldBounds, inner: WorldBounds): boolean {
  return (
    compare(outer.minX, inner.minX) <= 0 &&
    compare(inner.maxX, outer.maxX) <= 0 &&
    compare(outer.minY, inner.minY) <= 0 &&
    compare(inner.maxY, outer.maxY) <= 0
  );
}

/** `R · (point - origin)`, exactly: the cosine and the sine are numbers, so dyadics too. */
function viewCoordinates(point: Point, origin: Point, turn: Turn): Point {
  const dx = sub(point.x, origin.x);
  const dy = sub(point.y, origin.y);
  const cos = fromNumber(turn.cos);
  const sin = fromNumber(turn.sin);
  return { x: sub(mul(cos, dx), mul(sin, dy)), y: add(mul(sin, dx), mul(cos, dy)) };
}

/** The rectangle of a view turned by `angle` around `origin` with these two opposite corners, given as world points. */
export function orientedRectangle(a: Point, b: Point, origin: Point, angle: number): OrientedRectangle {
  const turn = turnOf(angle);
  return { origin, angle, bounds: boundsFromCorners(viewCoordinates(a, origin, turn), viewCoordinates(b, origin, turn)) };
}

/**
 * The rectangle whose sides follow the screen, with these two opposite corners, given as world points. In a
 * mirrored view, the screen shows `R(angle) · M · d` for an offset `d` from the center, and
 * `M · R(angle) · M = R(−angle)`: the coordinates `R(−angle) · d` are the screen's with the y axis flipped, so a
 * rectangle along the screen's sides is a rectangle in them too.
 */
export function screenRectangle(camera: Camera, a: Point, b: Point): OrientedRectangle {
  return orientedRectangle(a, b, camera.center, camera.mirror ? normalizeAngle(-camera.angle) : camera.angle);
}

/** A plain rectangle of the world, as an `OrientedRectangle` with an angle of 0. */
export function worldRectangle(bounds: WorldBounds): OrientedRectangle {
  return { origin: ORIGIN, angle: 0, bounds };
}

/** The center of a rectangle, as an exact world point. */
export function rectangleCenter(rectangle: OrientedRectangle): Point {
  const { bounds, origin } = rectangle;
  const middle = turnedExactly(
    turnOf(-rectangle.angle),
    0,
    1,
    shift(add(bounds.minX, bounds.maxX), -1),
    shift(add(bounds.minY, bounds.maxY), -1),
  );
  return { x: add(origin.x, middle.x), y: add(origin.y, middle.y) };
}

// Placed sections and objects are immutable, so their corners and bounds can be remembered for as long as they live.
const cornersOf = new WeakMap<PlacedSection, readonly Point[]>();
const boundsOfPlaced = new WeakMap<PlacedSection, WorldBounds>();
const itemBoxes = new WeakMap<Item, WorldBounds | null>();

/** The four exact corners of the box of a placed section's ink: the box of its points, widened by half its largest thickness. */
function placedCorners(placed: PlacedSection): readonly Point[] {
  const known = cornersOf.get(placed);
  if (known !== undefined) return known;
  const extent = sectionExtent(placed.section);
  const half = extent.maxWidth / 2;
  const turn = turnOf(placed.angle);
  const corner = (lx: number, ly: number): Point => {
    const offset = turnedExactly(turn, -placed.zLevel, placed.factor, fromNumber(lx), fromNumber(placed.mirror ? -ly : ly));
    return { x: add(placed.anchor.x, offset.x), y: add(placed.anchor.y, offset.y) };
  };
  const [x0, x1, y0, y1] = [extent.minX - half, extent.maxX + half, extent.minY - half, extent.maxY + half];
  const corners = [corner(x0, y0), corner(x1, y0), corner(x0, y1), corner(x1, y1)];
  cornersOf.set(placed, corners);
  return corners;
}

/** The exact box around a placed section's ink. */
function placedBounds(placed: PlacedSection): WorldBounds {
  const known = boundsOfPlaced.get(placed);
  if (known !== undefined) return known;
  const bounds = boundsAround(placedCorners(placed));
  boundsOfPlaced.set(placed, bounds);
  return bounds;
}

/** The exact box of an object's ink where its transforms put it, at whatever depth; `null` for an object without any section. */
export function itemBounds(item: Item): WorldBounds | null {
  const known = itemBoxes.get(item);
  if (known !== undefined) return known;
  let bounds: WorldBounds | null = null;
  for (const placed of placedSections(item)) {
    const box = placedBounds(placed);
    bounds = bounds === null ? box : unionBounds(bounds, box);
  }
  itemBoxes.set(item, bounds);
  return bounds;
}

/** The exact box around several objects; `null` when there is none (or none has a section). */
export function boundsOf(items: Iterable<Item>): WorldBounds | null {
  let bounds: WorldBounds | null = null;
  for (const item of items) {
    const box = itemBounds(item);
    if (box !== null) bounds = bounds === null ? box : unionBounds(bounds, box);
  }
  return bounds;
}

/**
 * The frame of an object: the box of what it contains along its own axes, placed by its transform; along the
 * world's axes when it has no transform. Exact: a similarity turns a box into a box.
 */
export function itemFrame(item: Item): OrientedRectangle | null {
  const t = item.transform;
  if (t === undefined) {
    const bounds = itemBounds(item);
    return bounds === null ? null : worldRectangle(bounds);
  }
  const inner = itemBounds(withTransform(item, undefined));
  if (inner === null) return null;
  // R(-angle) · (T(p) - position) = scale · M · (p - origin)
  const scaled = (d: Dyadic): Dyadic => shift(mul(fromNumber(t.factor), d), t.zLevel);
  const minX = scaled(sub(inner.minX, t.origin.x));
  const maxX = scaled(sub(inner.maxX, t.origin.x));
  const top = scaled(sub(inner.minY, t.origin.y));
  const bottom = scaled(sub(inner.maxY, t.origin.y));
  const [minY, maxY] = t.mirror ? [neg(bottom), neg(top)] : [top, bottom];
  return { origin: t.position, angle: normalizeAngle(-t.angle), bounds: { minX, minY, maxX, maxY } };
}

/** The frame of a selection: the frame of its object when there is one, otherwise the box around them all along the world's axes. */
export function selectionFrame(items: readonly Item[]): OrientedRectangle | null {
  if (items.length === 1) return itemFrame(items[0] as Item);
  const bounds = boundsOf(items);
  return bounds === null ? null : worldRectangle(bounds);
}

/** Where a rectangle appears on the screen: its center, its size in pixels along its sides, and the angle of its sides. */
export interface RectangleOnScreen {
  readonly center: ScreenPoint;
  readonly width: number;
  readonly height: number;
  /** Degrees, in [0, 360), clockwise. */
  readonly angle: number;
}

export function rectangleOnScreen(camera: Camera, viewport: Viewport, rectangle: OrientedRectangle): RectangleOnScreen {
  const pixels = (length: Dyadic): number => toNumber(shift(length, camera.zLevel)) * camera.factor;
  const { bounds } = rectangle;
  return {
    center: worldToScreen(camera, viewport, rectangleCenter(rectangle)),
    width: pixels(sub(bounds.maxX, bounds.minX)),
    height: pixels(sub(bounds.maxY, bounds.minY)),
    // a point `R(−angle) · r` of the rectangle appears at `R(camera) · M · R(−angle) · r = R(camera ± angle) · M · r`,
    // and the mirror `M` leaves the sides of a rectangle where they are
    angle: normalizeAngle(camera.angle + (camera.mirror ? rectangle.angle : -rectangle.angle)),
  };
}

/** Whether the segment from `a` to `b` meets the box (Liang-Barsky clipping). */
function segmentMeetsBox(a: ScreenPoint, b: ScreenPoint, box: ScreenBounds): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  // keeps the part of the segment where `p * t <= q`
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return clip(-dx, a.x - box.left) && clip(dx, box.right - a.x) && clip(-dy, a.y - box.top) && clip(dy, box.bottom - a.y);
}

function widened(box: ScreenBounds, by: number): ScreenBounds {
  return { left: box.left - by, top: box.top - by, right: box.right + by, bottom: box.bottom + by };
}

/** Where the box of a placed section's ink is, against a rectangle: compared exactly, in the rectangle's coordinates. */
function placeOf(placed: PlacedSection, rectangle: OrientedRectangle, turn: Turn): "outside" | "inside" | "crossing" {
  // the box around the section's box, in the rectangle's coordinates: it is inside the rectangle exactly when its four corners are
  const around = boundsAround(placedCorners(placed).map((corner) => viewCoordinates(corner, rectangle.origin, turn)));
  if (!intersects(rectangle.bounds, around)) return "outside";
  return contains(rectangle.bounds, around) ? "inside" : "crossing";
}

/**
 * The rectangle in the section's local units, along the axes of the rectangle: the section's points are then
 * `R · M · local`. A side far beyond the section is on the same side of all its points: it is brought closer, so
 * that it fits in a `number`.
 */
function localRectangle(placed: PlacedSection, rectangle: OrientedRectangle, turn: Turn): ScreenBounds {
  const extent = sectionExtent(placed.section);
  const limit = 2 * Math.max(Math.abs(extent.minX), Math.abs(extent.maxX), Math.abs(extent.minY), Math.abs(extent.maxY)) + extent.maxWidth + 1;
  const anchor = viewCoordinates(placed.anchor, rectangle.origin, turn);
  const local = (side: Dyadic, from: Dyadic): number =>
    Math.min(limit, Math.max(-limit, toNumber(shift(sub(side, from), placed.zLevel)) / placed.factor));
  const { bounds } = rectangle;
  return {
    left: local(bounds.minX, anchor.x),
    top: local(bounds.minY, anchor.y),
    right: local(bounds.maxX, anchor.x),
    bottom: local(bounds.maxY, anchor.y),
  };
}

/**
 * Whether the ink of a placed section touches a rectangle. When the rectangle only crosses the box of the section,
 * each segment is compared with the rectangle widened by half its thickness (as a square: near a corner of the
 * rectangle, up to 0.4 thickness too generous).
 */
function sectionTouches(placed: PlacedSection, rectangle: OrientedRectangle, turn: Turn, limit: number): boolean {
  const place = placeOf(placed, rectangle, turn);
  if (place === "outside") return false;
  if (place === "inside") return true;
  const box = localRectangle(placed, rectangle, turn);
  const along = turnOf(rectangle.angle + placed.angle);
  const points = placed.section.points.map((p) => ({ ...placedLocal(along, placed.mirror, p), width: p.width }));
  const first = points[0];
  if (first === undefined) return false;
  if (points.length === 1) return segmentMeetsBox(first, first, widened(box, first.width / 2));
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as LocalPoint;
    const b = points[i] as LocalPoint;
    if (Math.max(a.width, b.width) < limit && segmentMeetsBox(a, b, widened(box, Math.max(a.width, b.width) / 2))) return true;
  }
  return false;
}

/** Whether the ink of a placed section is entirely inside a rectangle: each of its round ends is. */
function sectionInside(placed: PlacedSection, rectangle: OrientedRectangle, turn: Turn, limit: number): boolean {
  const place = placeOf(placed, rectangle, turn);
  if (place !== "crossing") return place === "inside";
  const box = localRectangle(placed, rectangle, turn);
  const along = turnOf(rectangle.angle + placed.angle);
  return placed.section.points.every((p) => {
    const q = placedLocal(along, placed.mirror, p);
    const half = p.width / 2;
    return p.width >= limit || q.x - half >= box.left && q.x + half <= box.right && q.y - half >= box.top && q.y + half <= box.bottom;
  });
}

/** What it takes to know where ink is a background: the view it is seen in. */
export interface BackgroundView {
  readonly camera: Camera;
  readonly viewport: Viewport;
}

/** Whether all the ink of an object is a background in this view: there is nothing of it left to take. */
export function isBackground(item: Item, view: BackgroundView): boolean {
  const sections = placedSections(item);
  return sections.length > 0 && sections.every((placed) => sectionExtent(placed.section).minWidth >= backgroundWidth(placed, view.camera, view.viewport));
}

/** A point of a placed section, in the world, exactly. */
function placedPoint(placed: PlacedSection, p: LocalPoint): Point {
  const offset = turnedExactly(turnOf(placed.angle), -placed.zLevel, placed.factor, fromNumber(p.x), fromNumber(placed.mirror ? -p.y : p.y));
  return { x: add(placed.anchor.x, offset.x), y: add(placed.anchor.y, offset.y) };
}

/** `(b - a) × (c - a)`, exactly: positive when `c` is on the left of `a → b`. */
function crossOf(a: Point, b: Point, c: Point): number {
  return compare(mul(sub(b.x, a.x), sub(c.y, a.y)), mul(sub(b.y, a.y), sub(c.x, a.x)));
}

/** The corners of an exact rectangle, around it. */
function cornersOfBounds(bounds: WorldBounds): Point[] {
  return [
    { x: bounds.minX, y: bounds.minY },
    { x: bounds.maxX, y: bounds.minY },
    { x: bounds.maxX, y: bounds.maxY },
    { x: bounds.minX, y: bounds.maxY },
  ];
}

/** Whether a segment crosses a side of an exact rectangle (`bounds`, in the same coordinates), exactly. */
function segmentCrossesBounds(a: Point, b: Point, bounds: WorldBounds): boolean {
  const corners = cornersOfBounds(bounds);
  return corners.some((c, i) => segmentsMeet(a, b, c, corners[(i + 1) % 4] as Point));
}

/** Whether `r`, on the line through `p` and `q`, is between them. */
function between(p: Point, q: Point, r: Point): boolean {
  const within = (u: Dyadic, v: Dyadic, w: Dyadic): boolean => compare(u, w) * compare(w, v) >= 0; // u ≤ w ≤ v, or v ≤ w ≤ u
  return within(p.x, q.x, r.x) && within(p.y, q.y, r.y);
}

/** Whether the segments `a → b` and `c → d` have a point in common, exactly: also when one of them is a single point. */
function segmentsMeet(a: Point, b: Point, c: Point, d: Point): boolean {
  const [o1, o2, o3, o4] = [crossOf(a, b, c), crossOf(a, b, d), crossOf(c, d, a), crossOf(c, d, b)];
  if (o1 * o2 < 0 && o3 * o4 < 0) return true;
  return (o1 === 0 && between(a, b, c)) || (o2 === 0 && between(a, b, d)) || (o3 === 0 && between(c, d, a)) || (o4 === 0 && between(c, d, b));
}

/**
 * Whether a rectangle touches the fill of a stroke whose line does not touch it, or of an area whose contours do not.
 * Every edge of the fill of a stroke is under ink but the segment that closes the stroke, whose ends are under ink
 * too; the contours of an area are its edges. So the rectangle touches the fill when it crosses that segment, or
 * else when it is all inside the fill, which one of its corners tells (even-odd). Exact.
 */
function rectangleTouchesFill(run: readonly PlacedSection[], rectangle: OrientedRectangle, turn: Turn): boolean {
  if (run.every((placed) => placeOf(placed, rectangle, turn) === "outside")) return false; // out of the box of its ink: quicker
  const polygons = insidePolygons(run).map((points) => points.map(({ placed, point }) => viewCoordinates(placedPoint(placed, point), rectangle.origin, turn)));
  const stroke = polygons[0];
  if (stroke === undefined) return false;
  const [first, last] = [stroke[0], stroke[stroke.length - 1]];
  // the segment that closes a stroke (for an area, its first contour closes on itself: a single point, on its edge)
  if (first !== undefined && last !== undefined && segmentCrossesBounds(last, first, rectangle.bounds)) return true;
  const corner = cornersOfBounds(rectangle.bounds)[0] as Point;
  let inside = false;
  for (const polygon of polygons) {
    polygon.forEach((a, i) => {
      const b = polygon[(i + 1) % polygon.length] as Point;
      const [aAbove, bAbove] = [compare(a.y, corner.y) > 0, compare(b.y, corner.y) > 0];
      // the ray from the corner towards +x crosses a → b: the corner is on the left of it, going up, or on the right, going down
      if (aAbove !== bAbove && (crossOf(a, b, corner) > 0) === bAbove) inside = !inside;
    });
  }
  return inside;
}

/**
 * The objects that a rectangle takes (see `RectangleMode`), in drawing order, as indices into `items`. Exact at any
 * depth, and for every object, drawn or not. With `view`, ink that is a background in it does not count. A rectangle
 * that touches the inside of a filled stroke touches its object, unless that fill covers the view's screen.
 */
export function itemsInRectangle(items: readonly Item[], rectangle: OrientedRectangle, mode: RectangleMode, view?: BackgroundView): number[] {
  const turn = turnOf(rectangle.angle);
  const limitOf = (placed: PlacedSection): number => (view === undefined ? Infinity : backgroundWidth(placed, view.camera, view.viewport));
  const taken: number[] = [];
  items.forEach((item, index) => {
    const sections = placedSections(item);
    const counted = sections.filter((placed) => sectionExtent(placed.section).minWidth < limitOf(placed));
    const take =
      mode === "inside"
        ? counted.length > 0 && counted.every((placed) => sectionInside(placed, rectangle, turn, limitOf(placed)))
        : counted.some((placed) => sectionTouches(placed, rectangle, turn, limitOf(placed))) ||
          strokeRuns(sections).some(
            (run) =>
              (run[0] as PlacedSection).fill !== undefined &&
              rectangleTouchesFill(run, rectangle, turn) &&
              (view === undefined || !coversScreen(fillOutline(run, view.camera, view.viewport), view.viewport)),
          );
    if (take) taken.push(index);
  });
  return taken;
}
