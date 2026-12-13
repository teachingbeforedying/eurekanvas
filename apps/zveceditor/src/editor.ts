import {
  type Camera,
  DEFAULT_BACKGROUND,
  DEFAULT_INK,
  type Area,
  type InkCopy,
  type PlacedContour,
  type Drawing,
  type Group,
  type Ink,
  type Item,
  type PlacedStroke,
  ORIGIN,
  type OrientedRectangle,
  type Part,
  type PathCommand,
  type PlacedSection,
  type Point,
  type RectangleMode,
  type Scene,
  type ScreenPoint,
  type Section,
  type SelectionBand,
  type SelectionHandles,
  type Stroke,
  type Transform,
  type Viewport,
  SELECTION_FRAME_PADDING,
  StrokeRecorder,
  add,
  composeTransforms,
  createCamera,
  createTransform,
  endGap,
  fillOutline,
  followingView,
  inkAt,
  inkOf,
  insertedIn,
  insideFill,
  isArea,
  mixInks,
  sameInk,
  isBackground,
  isGroup,
  itemBounds,
  itemFrame,
  itemStrokes,
  boundsOf,
  itemsAt,
  itemsInRectangle,
  log2Scale,
  mirrorAt,
  mirroredAcross,
  movedBy,
  normalizeZoom,
  pan,
  partOf,
  pathAt,
  placedAlone,
  placedSections,
  rectangleCenter,
  rectangleOnScreen,
  replacedPart,
  rotateAt,
  samePlace,
  scaledAround,
  screenRectangle,
  screenToWorld,
  selectDrawableSections,
  selectionFrame,
  shift,
  shortestAngle,
  turnOf,
  turned,
  unturned,
  turnedAround,
  uprightAngle,
  withAreaFill,
  withFill,
  withInk,
  withPointInks,
  withTransform,
  worldOffset,
  worldToScreen,
  zoomAt,
} from "@eurekanvas/engine";
import { BLACK_INDEX, INK_COLORS, PAGE_COLORS, WHITE_INDEX, inkGap, lighter, moreOpaque, stepped, tintOf, turnedHue, type Tint } from "./ink";
import { Rope } from "./rope";
import { BUCKET_COLOUR_STEP, BUCKET_DEFAULT_COLOUR, BUCKET_DEFAULT_GAP, BUCKET_MAX_GAP, type BucketZone, type Raster, bucketZone, inZone } from "./bucket";
import { type Shape, exactZone, inkRuns, polygonsWithin, shapeAt, within } from "./bucket-exact";
import { type BucketPlace, areaCopies, bucketPlace, detailHoles, inkCopies, placedInkCopies, shapeOf } from "./bucket-shapes";
import { Growth, coreOf, tileGrid, tileOrigin } from "./bucket-growth";
import type { TileJob, TileResult } from "./bucket-tile";

type BrushPreview = NonNullable<Scene["brush"]>;
type Swatch = NonNullable<Scene["swatch"]>;
type FillPreview = NonNullable<Scene["fillPreview"]>;

/**
 * The fill tools that `².F` + wheel goes through: only those that work so far. `stroke` fills the closed stroke around
 * the pointer; `bucket` makes an area of the zone around it, as seen on the screen.
 */
export const FILL_TOOLS = ["stroke", "bucket", "holes"] as const;
export type FillTool = (typeof FILL_TOOLS)[number];

/** How far apart, on the screen, the ends of a stroke may be for it to be closed, and filled. */
export const FILL_CLOSING_PIXELS = 8;

/**
 * What the screen looks like, as pixels: the drawing alone, drawn as it is on the screen (see `setPixelSource`); `null`
 * when there are none for now (the graphics card is lost).
 */
export type PixelSource = (scene: Scene) => Raster | null;

/**
 * What `².F` + the primary button did: filled the stroke around the pointer with the ink of the brush, or emptied it
 * (a transparent brush); nothing, because that stroke is not closed (its ends are `gap` pixels apart, ink to ink),
 * or because no stroke is around the pointer. With the bucket: made an area of the zone around the pointer (`cut`: it
 * reached the edge of the screen, and stops there; `exact`: its edge goes along the middle of its borders, rather than
 * along the pixels), or nothing, the brush being transparent.
 */
export type FillReport =
  | { readonly kind: "filled"; readonly ink: Ink }
  | { readonly kind: "emptied" }
  | {
      readonly kind: "bucket";
      readonly ink: Ink;
      readonly cut: boolean;
      readonly exact: boolean;
      /** With the bucket with holes: how many details it avoids, and how many points of them it copied. */
      readonly holes?: { readonly details: number; readonly points: number };
      /**
       * Once it grew beyond the screen: over how many tiles (each as large as the screen), how many of them along the
       * pixels, whether it reached out of the drawing, and whether it was stopped before the end.
       */
      readonly grown?: { readonly tiles: number; readonly pixelTiles: number; readonly beyond: boolean; readonly stopped: boolean };
    }
  | { readonly kind: "transparent" }
  | { readonly kind: "notClosed"; readonly gap: number }
  | { readonly kind: "nothing" };

/** A stroke of a top-level object, by its path in it (empty for the object itself), and its sections in `placedSections(object)`. */
interface StrokeAt {
  readonly path: readonly number[];
  readonly start: number;
  readonly end: number;
}

/** The strokes of an object, in drawing order. */
function strokesIn(item: Item, path: readonly number[] = [], start = 0): StrokeAt[] {
  if (!isGroup(item)) return [{ path, start, end: start + placedSections(item).length }];
  const found: StrokeAt[] = [];
  let at = start;
  item.items.forEach((child, index) => {
    found.push(...strokesIn(child, [...path, index], at));
    at += placedSections(child).length;
  });
  return found;
}

/** The object with the stroke at the end of `path` (the object itself when it is empty) replaced by `change(stroke)`. */
function changedAt(item: Item, path: readonly number[], change: (leaf: Item) => Item): Item {
  const [index, ...rest] = path;
  if (index === undefined) return change(item);
  const group = item as Group;
  return { ...group, items: group.items.map((child, i) => (i === index ? changedAt(child, rest, change) : child)) };
}

/** The stroke or the area at the end of `path` in an object. */
function leafAt(item: Item, path: readonly number[]): Item {
  return path.reduce<Item>((each, index) => (each as Group).items[index] as Item, item);
}

/** The area the bucket would make: its contours on the screen, exact or along the pixels, and its place in the drawing. */
interface BucketPlan {
  readonly zone: BucketZone;
  readonly contours: readonly (readonly ScreenPoint[])[];
  readonly exact: boolean;
  readonly place: BucketPlace;
  /** The ink of its borders that the area takes away, for an area put where the world is. */
  readonly copies: readonly InkCopy[];
  /** With the bucket with holes: its holes at the inside of its details, placed where they are, and as they are seen. */
  readonly holes: { readonly contours: readonly PlacedContour[]; readonly seen: readonly (readonly ScreenPoint[])[]; readonly details: number; readonly points: number } | null;
}

/** A zone of the bucket growing beyond the screen (see `Editor.growthJob`). */
interface BucketGrowth {
  /** Which one it is, for the tiles still being found when it ended. */
  readonly id: number;
  readonly state: Growth;
  /** The view of the click, the drawing without the area, and what the tiles are drawn from. */
  readonly camera: Camera;
  readonly viewport: Viewport;
  readonly background: string;
  readonly base: readonly Item[];
  readonly sections: readonly PlacedSection[];
  readonly strokes: readonly Stroke[];
  /** The colour of the zone, its tolerances, and whether it closes the gaps (known from its first tile). */
  readonly reference: readonly number[];
  readonly gap: number;
  readonly colour: number;
  closing: boolean | null;
  readonly holed: boolean;
  readonly ink: Ink;
  /** Where what gives the zone its colour is in the drawing (`null`: the page). */
  readonly source: string | null;
  /** The drawing as the growth last left it: changed by anything else, it stops. */
  items: readonly Item[];
  /** A tile is being found. */
  running: boolean;
  /** The area is made from the tiles (rather than the screen). */
  shown: boolean;
}

/** A place in the drawing (`[top-level index, ...path]`) as a key. */
const keyOfPlace = (place: readonly number[]): string => place.join("/");

/** The strokes and areas of a drawing as a view shows them, in drawing order, and their places in it. */
function shapesOf(items: readonly Item[], camera: Camera, viewport: Viewport): { readonly shapes: Shape[]; readonly places: number[][] } {
  const [shapes, places]: [Shape[], number[][]] = [[], []];
  items.forEach((root, index) => {
    const placed = placedSections(root);
    for (const at of strokesIn(root)) {
      shapes.push(shapeOf(leafAt(root, at.path), placed.slice(at.start, at.end), camera, viewport));
      places.push([index, ...at.path]);
    }
  });
  return { shapes, places };
}

/**
 * What an area of the bucket is made of, in the drawing `items`, with contours `contours` on the screen: its place,
 * the copies of the ink of its borders (adding for those that hold it), and, with holes (`holed`), the holes of its
 * details.
 */
function areaPlan(
  items: readonly Item[],
  shapes: readonly Shape[],
  places: readonly (readonly number[])[],
  contours: readonly (readonly ScreenPoint[])[],
  found: { readonly borders: ReadonlySet<number>; readonly holding: ReadonlySet<number> },
  details: readonly number[],
  source: number | null,
  holed: boolean,
): { readonly place: BucketPlace; readonly copies: InkCopy[]; readonly holes: BucketPlan["holes"] } {
  const place = bucketPlace(places, source, details);
  const copies = [...found.borders]
    .sort((a, b) => a - b)
    .flatMap((b) => {
      const runs = inkRuns(shapes[b] as Shape, contours);
      const [index, ...path] = places[b] as readonly number[];
      return runs.length === 0 ? [] : inkCopies(items[index as number] as Item, path, runs, found.holding.has(b));
    });
  // along the contours of an area, it holds the ink it holds, and takes away the ink it takes away
  if (source !== null && found.borders.has(source)) {
    const [index, ...path] = places[source] as readonly number[];
    copies.push(...areaCopies(items[index as number] as Item, path));
  }
  // with holes: each detail takes its ink away, and its inside when all of it is in the zone
  let holes: BucketPlan["holes"] = null;
  if (holed) {
    const [contoursOf, seen]: [PlacedContour[], (readonly ScreenPoint[])[]] = [[], []];
    let points = 0;
    for (const d of details) {
      const shape = shapes[d] as Shape;
      const inside = polygonsWithin(shape.fill, contours);
      const [index, ...path] = places[d] as readonly number[];
      const made = detailHoles(items[index as number] as Item, path, inside);
      copies.push(...made.copies);
      contoursOf.push(...made.contours);
      if (made.contours.length > 0) seen.push(...shape.fill);
      points += made.points;
    }
    holes = { contours: contoursOf, seen, details: details.length, points };
  }
  return { place, copies, holes };
}

/** An area of the bucket, its contours seen by `camera`: anchored at its center, at its level (as `worldOffset`). */
function bucketArea(
  camera: Camera,
  viewport: Viewport,
  contours: readonly (readonly ScreenPoint[])[],
  holes: BucketPlan["holes"],
  copies: readonly InkCopy[],
  ink: Ink,
): Area {
  const { center, zLevel, factor, angle, mirror } = camera;
  const turn = turnOf(angle);
  const [mx, my] = [viewport.width / 2, viewport.height / 2];
  // as `worldOffset`, in local units of the level of the view, from its middle
  const local = ({ x, y }: ScreenPoint): { x: number; y: number } => {
    const back = unturned(turn, (x - mx) / factor, (y - my) / factor);
    return { x: back.x, y: mirror ? -back.y : back.y };
  };
  return {
    anchor: center,
    zLevel,
    contours: [...contours.map((loop) => loop.map(local)), ...(holes?.contours ?? [])],
    fill: ink,
    ...(copies.length > 0 && { copies }),
  };
}

/** The drawing `items` with `area` put at `place`. */
function withArea(items: readonly Item[], place: BucketPlace, area: Area): Item[] {
  if (place.root === null) return [...items.slice(0, place.at), area, ...items.slice(place.at)];
  const before = items[place.root] as Item;
  const root = insertedIn(before, place.path, place.at, [area]);
  return items.map((item) => (item === before ? root : item));
}

/** The area inside a polygon of path commands (its lines only), in square pixels. */
function areaOf(commands: readonly PathCommand[]): number {
  let twice = 0;
  let first: ScreenPoint | null = null;
  let previous: ScreenPoint | null = null;
  for (const command of commands) {
    if (command.type === "Z") {
      if (first !== null && previous !== null) twice += previous.x * first.y - first.x * previous.y;
      first = previous = null;
    } else if (command.type === "M" || command.type === "L") {
      const p = { x: command.x, y: command.y };
      if (command.type === "M" || first === null) first = p;
      else if (previous !== null) twice += previous.x * p.y - p.x * previous.y;
      previous = p;
    }
  }
  return Math.abs(twice) / 2;
}

/** The same wheel step as the previous version of the engine: one notch (a `deltaY` of 100) is a factor of 1.2 or 0.8. */
export const WHEEL_STEP = 1 / 500;

/** Thickness of the brush on the screen, in pixels, until it is changed. */
export const DEFAULT_BRUSH_WIDTH = 3;

/** The thinnest and the thickest brush, in pixels on the screen. */
export const MIN_BRUSH_WIDTH = 0.5;
export const MAX_BRUSH_WIDTH = 128;

/**
 * Over how many pixels of the stroke its thickness reaches the brush again after a notch of the wheel: at least
 * `WIDTH_GLIDE_PIXELS`, and `WIDTH_GLIDE_PER_THICKNESS` times the brush beyond that. A notch changes the thickness in
 * proportion, so a distance in proportion keeps the sides of the stroke equally gentle for a thick brush.
 */
export const WIDTH_GLIDE_PIXELS = 30;
export const WIDTH_GLIDE_PER_THICKNESS = 3;

/**
 * How many times longer than the thickness the ink glides after a notch of `C` or the pipette, for two inks as far
 * apart as can be (see `inkGap`): from once for two close inks to this many times, so that a jump between two very
 * different colours makes a long, gentle gradient.
 */
export const COLOR_GLIDE_STRETCH = 8;

/** How far to the right of the pointer and below it the swatch of the ink is, in pixels: beside the arrow. */
export const SWATCH_OFFSET = 20;

/**
 * The keys of the ink, held while the wheel turns: `C` goes through the colours, `X` turns the hue, `V` changes the
 * opacity, `W` the lightness. In the drawing mode they change the brush; out of it, the general ink, and the selection
 * or the object under the pointer. With `B` pressed first, `C`, `X` and `W` change the page.
 */
export type InkKey = "color" | "hue" | "opacity" | "lightness";

/** Which key of the ink the wheel follows when several are held. */
const INK_KEYS: readonly InkKey[] = ["color", "hue", "lightness", "opacity"];

/** The stroke with this ink all along: a black, fully opaque one keeps none, since that is the ink without one. */
function inked(stroke: PlacedStroke, ink: Ink): PlacedStroke {
  if (ink.color !== DEFAULT_INK.color || ink.opacity !== DEFAULT_INK.opacity) return withInk(stroke, ink);
  const { ink: _, inks: __, ...plain } = stroke;
  return plain;
}

/** The stroke with the ink of each of its points (section by section); with a single ink when they are all the same. */
function inkedAlong(stroke: PlacedStroke, inks: readonly (readonly Ink[])[]): PlacedStroke {
  const first = inks[0]?.[0] ?? inkOf(stroke);
  return inks.some((section) => section.some((ink) => !sameInk(ink, first))) ? withPointInks(stroke, inks) : inked(stroke, first);
}

/** What a key of the ink does to an ink and its tint (see `Tint`): the new ink and the tint to keep with it. */
type InkStep = (ink: Ink, tint: Tint) => readonly [Ink, Tint];

/** The tints kept with a stroke: one for a stroke of one ink, or one for each point, section by section. */
type StrokeTints = Tint | readonly (readonly Tint[])[];

function isTint(tints: StrokeTints): tints is Tint {
  return "hue" in tints;
}

/**
 * The object with `step` applied to the ink of each of its strokes, point by point where the ink changes along one,
 * from the tints kept in `memory` for a stroke changed before (or else those of its colours). The tints of the
 * strokes made are kept in `memory` in turn: a stroke made white and then darker again finds its colour back.
 */
function reinked(item: Item, step: InkStep, memory: WeakMap<object, StrokeTints>): Item {
  if (isGroup(item)) return { ...item, items: item.items.map((member) => reinked(member, step, memory)) };
  const known = memory.get(item);
  if (isArea(item)) {
    // an area has one ink, its fill
    const [ink, tint] = step(item.fill, known !== undefined && isTint(known) ? known : tintOf(item.fill.color));
    const changed = withAreaFill(item, ink);
    memory.set(changed, tint);
    return changed;
  }
  if (item.inks === undefined && (known === undefined || isTint(known))) {
    const [ink, tint] = step(inkOf(item), known ?? tintOf(inkOf(item).color));
    const changed = inked(item, ink);
    memory.set(changed, tint);
    return changed;
  }
  // a stroke whose points had different tints keeps one for each, even once they have come to the same ink
  const inks = item.inks ?? item.sections.map((section) => section.points.map(() => inkOf(item)));
  const tints = known !== undefined && !isTint(known) ? known : inks.map((section) => section.map((ink) => tintOf(ink.color)));
  const steps = inks.map((section, s) => section.map((ink, p) => step(ink, tints[s]?.[p] as Tint)));
  const changed = inkedAlong(item, steps.map((section) => section.map(([ink]) => ink)));
  memory.set(changed, steps.map((section) => section.map(([, tint]) => tint)));
  return changed;
}

/** The lengths, in pixels, that the keys step through for the rope of fixed length. */
export const ROPE_LENGTHS = [4, 8, 16, 32, 64, 128] as const;

export const DEFAULT_ROPE_LENGTH = 16;

/** The lags, in milliseconds, that the keys step through for the rope that follows the speed of the hand. */
export const LAG_TIMES = [25, 50, 100, 200, 400] as const;

export const DEFAULT_LAG = 50;

/** The longest rope that follows the speed of the hand, in pixels. */
export const SPEED_ROPE_MAX = 128;

export type PenKind = "raw" | "fixed" | "speed";

/**
 * The pen. `raw`: the stroke goes through every pointer position. `fixed`: a rope of `length` pixels (see
 * `Rope`). `speed`: a rope as long as the distance the pointer moved in the last `lag` milliseconds, between
 * `MIN_SPEED_ROPE` and `SPEED_ROPE_MAX` pixels. Each kind keeps its setting while another one is in use.
 */
export interface Pen {
  readonly kind: PenKind;
  readonly length: number;
  readonly lag: number;
}

export const DEFAULT_PEN: Pen = { kind: "speed", length: DEFAULT_ROPE_LENGTH, lag: DEFAULT_LAG };

/** The rope of one stroke drawn with `pen`. */
function ropeFor(pen: Pen): Rope {
  switch (pen.kind) {
    case "raw":
      return new Rope(0);
    case "fixed":
      return new Rope(pen.length);
    case "speed":
      return new Rope(SPEED_ROPE_MAX, pen.lag);
  }
}

/** How far from the ink of a stroke, in pixels, a click still takes it. */
export const CLICK_TOLERANCE_PIXELS = 4;

/** How far, in pixels, the pointer must move with the button down before a click becomes a rectangle. */
export const DRAG_THRESHOLD_PIXELS = 4;

/** How far, in pixels on the screen and along both axes, a pasted object moves away from one it would exactly cover. */
export const PASTE_OFFSET_PIXELS = 20;

/** With Shift, the view turned by the pointer stops at multiples of this angle, in degrees. */
export const TURN_STEP_DEGREES = 15;

/** Pointer positions this close to the middle of the screen, in pixels, do not turn the view: their angle is too unsteady. */
export const TURN_DEAD_ZONE_PIXELS = 8;

/** How far past the corners of the frame of the selection, in pixels, the curved arrows of `R` are. */
export const TURN_HANDLE_OFFSET = 12;

/** How far past the middles of the sides of the frame, in pixels, the double arrows of `F` are. */
export const MIRROR_HANDLE_OFFSET = 20;

/** How the wheel zooms the view: at once at each notch, as in the old version, or gliding there. */
export type ZoomMode = "instant" | "animated";

/** How long the view takes to glide to the zoom of the notches, in milliseconds, when the zoom is animated. */
export const ZOOM_ANIMATION_MS = 150;

/** How close to the cross of the pivot, in pixels, the primary button takes it, with the turning, scale or mirror key held. */
export const PIVOT_REACH = 10;

/** Two presses on the cross of the pivot within this time, in milliseconds, put it back at the center of the frame. */
export const PIVOT_DOUBLE_CLICK_MS = 400;

/** How close to a double arrow of `F`, in pixels, the primary button takes it. */
export const MIRROR_HANDLE_REACH = 16;

export type Button = "primary" | "middle" | "secondary";

/** The keys held when a button is pressed. */
export interface Modifiers {
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly ctrl?: boolean;
}

/** Whether `path` begins with `prefix`. */
function startsWith(path: readonly number[], prefix: readonly number[]): boolean {
  return prefix.every((index, i) => path[i] === index);
}

/** What a selection took: how many objects are selected, and how many of them are not drawn on the screen. */
export interface SelectionReport {
  readonly count: number;
  readonly notVisible: number;
}

/**
 * The primary button is down without the drawing key. `start` is the world point that was under the pointer,
 * so that a rectangle stays on the drawing when the view moves or zooms meanwhile. Pressed on an object, the
 * selection is settled at once, and `target` and `onClick` say what a release without a move still does;
 * elsewhere, it becomes a rectangle once the pointer has gone far enough (`dragging`).
 */
interface Press {
  readonly start: Point;
  readonly shift: boolean;
  /** The object pressed on, if any. */
  readonly target: Item | undefined;
  readonly onClick: "nothing" | "keepOnlyTarget" | "addTarget" | "removeTarget";
  dragging: boolean;
}

/**
 * The selection is held by the primary button, from the press on: the objects follow the pointer and stay as they
 * look on the screen whatever the view does. Everything is computed again from the state at the press, so that
 * nothing adds up.
 */
interface Grab {
  readonly before: readonly Item[];
  readonly selected: readonly Item[];
  /** The part being held, if it is a part of an object. */
  readonly part: Part | null;
  readonly camera: Camera;
  readonly from: ScreenPoint;
  /** The pointer the objects follow: it stays where it was while the turning key is held. */
  pointer: ScreenPoint;
  /** Something moved: releasing the button is an action, not a click. */
  active: boolean;
  /** How much larger the objects are on the screen than at the press, around the pointer (with Shift + wheel). */
  sizeOnScreen: number;
  /** After Shift + wheel: how many levels of zoom the objects' scale made up for, exactly. */
  levels: number | null;
}

/** A run of small changes that make one action, for as long as nothing else happens. */
interface Run {
  readonly kind: "arrows" | "crane" | "ink";
  readonly selection: ReadonlySet<Item>;
  readonly items: readonly Item[];
  /** The object changed, when it was the one under the pointer rather than the selection. */
  readonly target?: Item;
}

/** The zoom factor for a wheel movement: `deltaY > 0` zooms out, `deltaY < 0` zooms in. */
export function wheelZoomFactor(deltaY: number): number {
  const amount = Math.min(0.99, Math.max(-0.99, -deltaY * WHEEL_STEP));
  return 1 + amount;
}

/**
 * The transform of an object; for one without, the identity around the center of its box, so that it turns
 * around a point near itself: the precision of a turn is relative to the distance from its pivot.
 */
function transformOf(item: Item): Transform {
  if (item.transform !== undefined) return item.transform;
  const bounds = itemBounds(item);
  const center = bounds === null ? ORIGIN : { x: shift(add(bounds.minX, bounds.maxX), -1), y: shift(add(bounds.minY, bounds.maxY), -1) };
  return createTransform({ origin: center });
}

/** The object turned by `degrees`, clockwise on the screen, around the exact world point `center`. */
function turnedItem(item: Item, center: Point, degrees: number): Item {
  return withTransform(item, turnedAround(transformOf(item), center, degrees));
}

/** The objects of a group, where the group put them: each one takes the group's transform before its own. */
function openGroup(group: Group): readonly Item[] {
  const outer = group.transform;
  if (outer === undefined) return group.items;
  return group.items.map((member) => withTransform(member, member.transform === undefined ? outer : composeTransforms(outer, member.transform)));
}

/** As in AutoCAD: a rectangle dragged from left to right takes what is inside it, from right to left what it touches. */
function rectangleMode(from: ScreenPoint, to: ScreenPoint): RectangleMode {
  return from.x <= to.x ? "inside" : "touching";
}

export interface EditorStats {
  readonly strokes: number;
  readonly sections: number;
  readonly points: number;
}

/**
 * What the zveceditor tool does, without any DOM: it is given pointer and wheel events and keeps the
 * camera and the objects of the drawing. The page forwards browser events to it and draws its `scene`.
 *
 * - primary button, pressed while the drawing key (`²`) is held: draw. Every stroke drawn while the key stays
 *   held, button released or not in between, makes one object (a group when there are several). With Space
 *   held, the primary button moves the view;
 * - primary button with neither key: select. A click takes the topmost object under the pointer (a whole
 *   top-level object, even when a stroke of a group is clicked) or deselects on empty space; with Shift it adds
 *   or removes that object; with Ctrl it takes the object below the selected one there, and so on down, then
 *   from the top again. With Alt it goes one level down into the group under the pointer, and with Shift + Alt one
 *   level up: the part it reaches is selected, every gesture then applies to it, and its groups stay whole.
 *   Dragged from empty space, it draws a rectangle: from left to right it takes the
 *   objects entirely inside it, from right to left those it touches, at every depth. Pressed on an object, it
 *   holds the selection: dragging moves it, and the wheel carries it in depth (it stays as it looks on the screen
 *   while the view zooms, moves or turns);
 * - middle or secondary button: move the view. It can be pressed while the primary button is down: the
 *   stroke is paused, the view follows the pointer, and drawing goes on from the same place of the
 *   stroke when the button is released;
 * - wheel: zoom around the pointer, also while drawing. The point of the world under the pointer does not
 *   move, so zooming alone adds nothing to the stroke: the next pointer move continues it, with the
 *   thickness of its end on the screen, which glides back to the brush along the stroke (see `WIDTH_GLIDE_PIXELS`);
 * - with the drawing key held, or during a stroke, the wheel changes the thickness of the brush if the width key
 *   (`B`) is held, or for this stroke only once the scale key (`1`) has been tapped. It does what a zoom would do to
 *   the stroke, the other way round: a zoom changes the end of the stroke on the screen, this changes the brush, and
 *   the stroke glides from one to the other in the same way;
 * - with the turning key (`R`) held, the pointer turns the view around the middle of the screen, like a knob:
 *   by the angle it sweeps around the middle, in steps of `TURN_STEP_DEGREES` with Shift. Also while
 *   drawing: the stroke is paused, as when the view is moved;
 * - with the mirror key (`F`) held, the stroke is paused too, so that the view can be mirrored while drawing.
 *
 * The view may be mirrored. The gestures are what they look like on the screen: a turn clockwise on the screen,
 * a mirror from left to right on the screen, an object straight on the screen.
 *
 * The pen can be smoothed with a rope (see `Rope` and `Pen`): the stroke follows the pointer at a distance of
 * at most the rope length, which removes the tremor of a hand. Without a rope the stroke goes through every
 * pointer position. Times are in milliseconds, as in `PointerEvent.timeStamp`.
 */
export class Editor {
  private _camera: Camera = createCamera();
  private _viewport: Viewport;
  private finished: readonly Item[] = [];
  /** The objects before each action (a stroke, an added drawing, a clear...), for `undo`. */
  private readonly history: (readonly Item[])[] = [];
  /** The strokes and the placed sections of `finished`, flattened for the scene, remembered for the `finished` they come from. */
  private flat: { readonly from: readonly Item[]; readonly strokes: readonly Stroke[]; readonly sections: readonly PlacedSection[] } = {
    from: [],
    strokes: [],
    sections: [],
  };
  private recorder: StrokeRecorder | null = null;
  private drawKeyHeld = false;
  /** The mirror key (`F`) is held: the stroke being drawn is paused. */
  private mirrorKeyHeld = false;
  /** `F` was pressed while the drawing key was held and no stroke was open: the fill, until either key is released. */
  private filling = false;
  private _fillTool: FillTool = "stroke";
  /** What the last fill did, until it is taken. */
  private fillReport: FillReport | null = null;
  /** The zone of the bucket growing beyond the screen, tile after tile, if any (see `growthJob`). */
  private growth: BucketGrowth | null = null;
  private growths = 0;
  private pixelSource: PixelSource | null = null;
  /** The pixels of the screen, as long as what they show is the same. */
  private raster: { readonly items: readonly Item[]; readonly camera: Camera; readonly viewport: Viewport; readonly background: string; readonly raster: Raster } | null = null;
  /** The last zone the bucket found, reused while the pointer stays in it and nothing changes. */
  private bucketFound: { readonly raster: Raster; readonly gap: number; readonly colour: number; readonly zone: BucketZone } | null = null;
  /** The strokes and areas of the drawing as they are on the screen, for the bucket, and where they are in it. */
  private bucketShapes: { readonly items: readonly Item[]; readonly camera: Camera; readonly viewport: Viewport; readonly shapes: readonly Shape[]; readonly places: readonly (readonly number[])[] } | null = null;
  /** What the bucket would make of the last zone it found. */
  private bucketPlanned: BucketPlan | null = null;
  private _bucketGap = BUCKET_DEFAULT_GAP;
  private _bucketColour = BUCKET_DEFAULT_COLOUR;
  /**
   * While the drawing key is held (and until the stroke it was held for ends): how many strokes were drawn,
   * each one its own action, still in the drawing. They become one object when the hold ends.
   */
  private hold: { count: number } | null = null;
  private rope = new Rope(0);
  private _pen: Pen = { ...DEFAULT_PEN, kind: "raw" };
  /** How many of the secondary and middle buttons are down. */
  private panButtons = 0;
  /** The primary button is down with Space held: it moves the view instead of drawing. */
  private spacePanning = false;
  private spaceHeld = false;
  /** Where the pointer was at the last event. */
  private last: ScreenPoint = { x: 0, y: 0 };
  private press: Press | null = null;
  private grab: Grab | null = null;
  private run: Run | null = null;
  /** The scale key (`1`) is held: the wheel changes the scale of the selection. */
  private craneKeyHeld = false;
  private _brushWidth = DEFAULT_BRUSH_WIDTH;
  /** The width key (`B`) is held. */
  private widthKeyHeld = false;
  /** While the wheel changes the brush for this stroke only: the thickness to come back to. */
  private elasticFrom: number | null = null;
  /** The ink of the brush, and where it is in `INK_COLORS` for `C` + wheel. */
  private _ink: Ink = DEFAULT_INK;
  private inkIndex = BLACK_INDEX;
  /** The general ink, out of the drawing mode: what the selection and the objects are given, and where it is in `INK_COLORS`. */
  private _generalInk: Ink = DEFAULT_INK;
  private generalIndex = BLACK_INDEX;
  /** The tints kept with the brush, the general ink and the page, and with the strokes whose ink the keys changed (see `Tint`). */
  private _inkTint: Tint = tintOf(DEFAULT_INK.color);
  private _generalTint: Tint = tintOf(DEFAULT_INK.color);
  private pageTint: Tint = tintOf(DEFAULT_BACKGROUND);
  private readonly strokeTints = new WeakMap<object, StrokeTints>();
  /** `B` was held when the first key of the ink was pressed: the keys of the ink are about the page. */
  private pageFirst = false;
  /** The secondary button was pressed with `C` held: releasing it paints the object under the pointer. */
  private painting = false;
  /** The colour of the page, and where it is in `PAGE_COLORS`. */
  private _background = DEFAULT_BACKGROUND;
  private pageIndex = WHITE_INDEX;
  private readonly inkKeysHeld = new Set<InkKey>();
  /** The ink of the end of the stroke being drawn, which glides towards the ink of the brush, and how far it still has to go. */
  private strokeInk: Ink = DEFAULT_INK;
  private inkGlideLeft = 0;
  /** The ink of each point of the stroke being drawn, section by section, whether it changes along it, and what stands for that stroke in the scene. */
  private strokeInks: Ink[][] = [];
  private strokeVaries = false;
  private strokeOwner: object = {};
  /** The thickness of the end of the stroke on the screen, which glides towards the brush. */
  private inkWidth = DEFAULT_BRUSH_WIDTH;
  /** How many pixels of stroke are left for `inkWidth` to reach the brush. */
  private glideLeft = 0;
  /** The pointer is over the drawing, at `last`. */
  private pointerInside = false;
  /**
   * While the turning key is held: the angle of the view when it was pressed (or after the last quarter turn),
   * and the angle the pointer has swept since, before any rounding to steps.
   */
  private turning: { start: number; swept: number; at: number } | null = null;
  /** Top-level objects of the drawing. A new set at every change. */
  private _selection: ReadonlySet<Item> = new Set();
  /** The placed sections and the frame of the selection, remembered for the selection they come from. */
  private selectionShape: {
    readonly from: ReadonlySet<Item>;
    readonly sections: ReadonlySet<PlacedSection>;
    readonly frame: OrientedRectangle | null;
    readonly parents: readonly OrientedRectangle[];
  } = { from: new Set(), sections: new Set(), frame: null, parents: [] };
  /**
   * The selection being turned by the pointer, with the turning key and the primary button: around the exact
   * center of its frame, from the objects as they were when the button was pressed. `swept` is the angle the
   * pointer has swept around the center, `done` the angle the objects are turned by now.
   */
  private turningSelection: {
    readonly center: Point;
    readonly before: readonly Item[];
    readonly selected: readonly Item[];
    readonly part: Part | null;
    swept: number;
    done: number;
  } | null = null;
  /**
   * The selection being scaled by the pointer, with the scale key and the primary button: around the pivot, or the
   * exact center of its frame, from the objects as they were when the button was pressed. `from` is how far the
   * pointer was from the center at the press, in pixels (a press closer than `PIVOT_REACH` takes the cross instead);
   * `done` the scale the objects have now, as a zoom.
   */
  private scalingSelection: {
    readonly center: Point;
    readonly before: readonly Item[];
    readonly selected: readonly Item[];
    readonly part: Part | null;
    readonly from: number;
    done: { readonly zLevel: number; readonly factor: number };
  } | null = null;
  /** The part of the selected object that is selected instead of the whole of it, if any. */
  private _part: Part | null = null;
  /**
   * The point the gestures on the selection turn it around, scale it around or mirror it through, when the cross of
   * the center was moved: exact, in the world; `null` for the center of the frame. It stays while the selection is
   * the same one, however it is turned or moved, and goes when another one is made.
   */
  private pivot: Point | null = null;
  /** The cross of the pivot being moved by the primary button: where it is on the screen now. */
  private pivotDrag: { at: ScreenPoint } | null = null;
  /** When the cross of the pivot was last pressed, to tell a double click. */
  private pivotPressedAt = -Infinity;
  private _zoomMode: ZoomMode = "instant";
  /**
   * The view gliding to the zoom of the notches, when the zoom is animated: `target` is where the notches would have
   * put it at once; the view zooms around `anchor` (on the screen) by `ratio` in all, `applied` (from 0 to 1, as a
   * power of `ratio`) being done. `last` is the camera it left, to tell whether something else moved the view since:
   * then it still zooms as far, but does not jump to `target`.
   */
  private zoomAnimation: {
    readonly target: Camera;
    readonly anchor: ScreenPoint;
    readonly ratio: number;
    readonly start: number;
    readonly shift: boolean;
    applied: number;
    last: Camera;
    exact: boolean;
  } | null = null;
  /** The mirror the primary button made on a double arrow of the mirror key, until it is told (see `takeMirror`). */
  private mirrored: "leftRight" | "topBottom" | null = null;
  /** How many levels the object under the last press with Alt has, itself included. */
  private levels = 1;
  /** The last selection copied or cut in this page, with the view it was seen in. */
  private lastCopy: Drawing | null = null;

  constructor(viewport: Viewport) {
    this._viewport = viewport;
  }

  get camera(): Camera {
    return this._camera;
  }

  get viewport(): Viewport {
    return this._viewport;
  }

  /** The objects of the drawing, in drawing order: what is saved. */
  get items(): readonly Item[] {
    return this.finished;
  }

  /** The selected objects: top-level objects of the drawing. When a part is selected, its top-level object. */
  get selection(): ReadonlySet<Item> {
    return this._selection;
  }

  /** The part selected inside the selected object, if any. */
  get selectedPart(): Part | null {
    return this._part;
  }

  /** How deep the selection is in the object under the last press with Alt: level 1 is the whole object. */
  get depth(): { readonly level: number; readonly levels: number } {
    return { level: (this._part?.path.length ?? 0) + 1, levels: this.levels };
  }

  /**
   * What to draw: the sections of the objects where they put them, then the stroke being drawn; the selection, its
   * frame, and the rectangle being dragged.
   */
  get scene(): Scene {
    this.flatten();
    const shape = this.shapeOfSelection();
    const current = this.recorder?.stroke;
    return {
      camera: this._camera,
      viewport: this._viewport,
      sections:
        current === undefined
          ? this.flat.sections
          : [...this.flat.sections, ...current.sections.map((section, s) => this.placedCurrent(section, s))],
      strokes: current === undefined ? this.flat.strokes : [...this.flat.strokes, current],
      selectedSections: shape.sections,
      selectionFrame: shape.frame,
      parentFrames: shape.parents,
      handles: this.handles,
      band: this.band,
      brush: this.brush,
      swatch: this.swatch,
      background: this._background,
      fillPreview: this.fillPreview,
    };
  }

  /**
   * With `².F` held, the pointer on the drawing: what the primary button would fill, over the drawing, in the ink of
   * the brush at half its opacity. None when nothing would be filled (no closed stroke around the pointer, or a
   * transparent brush, which empties).
   */
  get fillPreview(): FillPreview | null {
    if (!this.filling || !this.pointerInside || this._ink.opacity === 0) return null;
    const ink = { color: this._ink.color, opacity: this._ink.opacity / 2 };
    if (this._fillTool !== "stroke") {
      const plan = this.bucketPlanAt(this.last);
      if (plan === null) return null;
      const commands: PathCommand[] = [];
      for (const loop of [...plan.contours, ...(plan.holes?.seen ?? [])]) {
        loop.forEach(({ x, y }, i) => commands.push({ type: i === 0 ? "M" : "L", x, y }));
        commands.push({ type: "Z" });
      }
      return plan.copies.length === 0 ? { commands, ink } : { commands, ink, copies: placedInkCopies(plan.copies) };
    }
    const target = this.fillTargetAt(this.last);
    if (target === null || target.gap > FILL_CLOSING_PIXELS) return null;
    return { commands: target.commands, ink };
  }

  /**
   * Where the bucket finds what the screen looks like: a function that draws the scene it is given (the drawing alone,
   * without selection nor previews) and returns its pixels. Without one, the bucket finds nothing.
   */
  setPixelSource(source: PixelSource | null): void {
    this.pixelSource = source;
    this.raster = null;
    this.bucketFound = null;
  }

  /** The widest gap between borders that the bucket closes, in screen pixels. */
  get bucketGap(): number {
    return this._bucketGap;
  }

  /** Sets it, a whole number of pixels from 0 to `BUCKET_MAX_GAP`. */
  setBucketGap(pixels: number): void {
    if (!Number.isFinite(pixels)) throw new RangeError(`bucket gap must be finite, got ${pixels}`);
    this._bucketGap = Math.min(BUCKET_MAX_GAP, Math.max(0, Math.round(pixels)));
  }

  /** How far a colour may be from the one under the pointer for the bucket to take it in, from 0 to 1. */
  get bucketColour(): number {
    return this._bucketColour;
  }

  /** Sets it, from 0 to 1, by steps of `BUCKET_COLOUR_STEP`. */
  setBucketColour(tolerance: number): void {
    if (!Number.isFinite(tolerance)) throw new RangeError(`bucket colour tolerance must be finite, got ${tolerance}`);
    const steps = Math.round(Math.min(1, Math.max(0, tolerance)) / BUCKET_COLOUR_STEP);
    this._bucketColour = Number((steps * BUCKET_COLOUR_STEP).toFixed(10));
  }

  /** The strokes and sections of the drawing, flattened once for each change of it. */
  private flatten(): { readonly strokes: readonly Stroke[]; readonly sections: readonly PlacedSection[] } {
    if (this.flat.from !== this.finished) {
      this.flat = { from: this.finished, strokes: this.finished.flatMap(itemStrokes), sections: this.finished.flatMap(placedSections) };
    }
    return this.flat;
  }

  /** The pixels of the drawing as it is on the screen, from the pixel source, again only when it has changed. */
  private screenRaster(): Raster | null {
    if (this.pixelSource === null) return null;
    const [items, camera, viewport, background] = [this.finished, this._camera, this._viewport, this._background];
    const known = this.raster;
    if (known !== null && known.items === items && known.camera === camera && known.viewport === viewport && known.background === background) return known.raster;
    const { strokes, sections } = this.flatten();
    const raster = this.pixelSource({ camera, viewport, sections, strokes, background });
    if (raster === null) return null; // not kept: there may be some on the next try
    this.raster = { items, camera, viewport, background, raster };
    return raster;
  }

  /** The zone the bucket finds around `p` on the screen, with the tolerances; `null` without pixels, or off them. */
  private bucketZoneAt(p: ScreenPoint): BucketZone | null {
    const raster = this.screenRaster();
    if (raster === null) return null;
    const [gap, colour] = [this._bucketGap, this._bucketColour];
    const found = this.bucketFound;
    if (found !== null && found.raster === raster && found.gap === gap && found.colour === colour && inZone(found.zone, p)) return found.zone;
    const zone = bucketZone(raster, p, gap, colour);
    this.bucketFound = zone === null ? null : { raster, gap, colour, zone };
    return zone;
  }

  /** The strokes and areas of the drawing as they are on the screen, in drawing order, and their places in it. */
  private shapesOnScreen(): { readonly shapes: readonly Shape[]; readonly places: readonly (readonly number[])[] } {
    const [items, camera, viewport] = [this.finished, this._camera, this._viewport];
    const known = this.bucketShapes;
    if (known !== null && known.items === items && known.camera === camera && known.viewport === viewport) return known;
    const { shapes, places } = shapesOf(items, camera, viewport);
    this.bucketShapes = { items, camera, viewport, shapes, places };
    return this.bucketShapes;
  }

  /**
   * What the bucket would make around `p`: the zone found on the pixels, its exact contour along the middle of its
   * borders when the shapes explain the pixels (else the contour along the pixels), its place in the drawing, just
   * above what gives it its colour, and the copies of the ink of its borders that it takes away.
   */
  private bucketPlanAt(p: ScreenPoint): BucketPlan | null {
    const zone = this.bucketZoneAt(p);
    if (zone === null) return null;
    const holed = this._fillTool === "holes";
    if (this.bucketPlanned !== null && this.bucketPlanned.zone === zone && (this.bucketPlanned.holes !== null) === holed) return this.bucketPlanned;
    const { shapes, places } = this.shapesOnScreen();
    const source = shapeAt(shapes, p);
    const found = exactZone(zone, shapes, source);
    const contours = found.contours ?? zone.contours;
    const details = shapes.flatMap((shape, i) => (i > (source ?? -1) && !found.borders.has(i) && within(shape, contours) ? [i] : []));
    const { place, copies, holes } = areaPlan(this.finished, shapes, places, contours, found, details, source, holed);
    this.bucketPlanned = { zone, contours, exact: found.contours !== null, place, copies, holes };
    return this.bucketPlanned;
  }

  /**
   * The bucket: makes an area of the zone around `p`, as seen on the screen, in the ink of the brush, as one action.
   * Its contours go along the middle of its borders, or else along the pixels, and it takes away the ink of its
   * borders (copies of it, see `InkCopy`), so that it stops at the edge of that ink. In a thick ink, its contours go
   * round that ink a little outside, and it adds a copy of it, so that it is that ink. Along the contours of an area,
   * it holds and takes away the ink that area does. It is put in the drawing where it
   * is seen, at the level of the view, just above what gives it its colour, under the details in it, in the deepest
   * group that holds them all.
   */
  private bucketAt(p: ScreenPoint): FillReport {
    if (this._ink.opacity === 0) return { kind: "transparent" };
    if ((this.bucketPlanAt(p)?.contours.length ?? 0) === 0) return { kind: "nothing" };
    this.interruptHold();
    const { zone, contours, exact, place, copies, holes } = this.bucketPlanAt(p) as BucketPlan; // the same zone, perhaps in a drawing with a new object
    const report: FillReport = { kind: "bucket", ink: this._ink, cut: zone.cut, exact, ...(holes && { holes: { details: holes.details, points: holes.points } }) };
    const [before, selected, part] = [this.finished, [...this._selection], this._part];
    // the pixels the zone was found on, without it
    const raster = this.screenRaster();
    const shapes = this.shapesOnScreen();
    const area = bucketArea(this._camera, this._viewport, contours, holes, copies, this._ink);
    this.commit(withArea(before, place, area));
    this.keepSelection(before, place, selected, part);
    if (zone.cut && raster !== null) this.startGrowth(before, raster, shapes, p);
    return report;
  }

  /**
   * After the drawing `before` became the drawing with an area at `place` in it: the selection (`selected`) and the part
   * of a group altered (`part`) as they were, where they are now.
   */
  private keepSelection(before: readonly Item[], place: BucketPlace, selected: readonly Item[], part: Part | null): void {
    const after = this.finished;
    if (before.length !== after.length) {
      // a new object among the others: none of them changed
      return;
    }
    const changed = new Map<Item, Item>();
    before.forEach((item, k) => {
      if (after[k] !== item) changed.set(item, after[k] as Item);
    });
    if (changed.size === 0) return;
    const root = part === null ? undefined : changed.get(part.root);
    if (part !== null && root !== undefined) {
      // the part after the area, in the same group, moves up by one
      const inGroup = place.root !== null && place.path.every((index, k) => part.path[k] === index) && part.path.length > place.path.length;
      const shifted = inGroup && (part.path[place.path.length] as number) >= place.at;
      const path = shifted ? part.path.map((index, k) => (k === place.path.length ? index + 1 : index)) : part.path;
      if (place.root !== null && after[place.root] === root) this.selectPart(root, path, true);
      else this.select([root], true);
    } else if (selected.some((item) => changed.has(item))) {
      this.select(selected.map((item) => changed.get(item) ?? item), true);
    }
  }

  /** Whether the bucket is making a zone grow beyond the screen. */
  get growing(): boolean {
    return this.growth !== null;
  }

  /** How many tiles the growing zone has been found in so far; 0 without one. */
  get grownTiles(): number {
    return this.growth?.state.results.length ?? 0;
  }

  /**
   * Starts growing the area just made by the bucket beyond the screen, from the pixel at `p` of the screen, in the
   * drawing `base`, which it was not in yet, from the pixels and the shapes of the screen it was found on. Only in the drawing: out of its exact box, by a tile more, the zone is not
   * looked for.
   */
  private startGrowth(
    base: readonly Item[],
    raster: Raster,
    { shapes, places }: { readonly shapes: readonly Shape[]; readonly places: readonly (readonly number[])[] },
    p: ScreenPoint,
  ): void {
    const camera = this._camera;
    const viewport = this._viewport;
    const grid = tileGrid(raster.width, raster.height, raster.scale);
    const seed = Math.floor(p.y / raster.scale) * raster.width + Math.floor(p.x / raster.scale);
    const reference = [0, 1, 2, 3].map((c) => raster.data[seed * 4 + c] as number);
    const box = boundsOf(base);
    let explorable: (i: number, j: number) => boolean = () => false;
    if (box !== null) {
      const corners = [
        { x: box.minX, y: box.minY },
        { x: box.maxX, y: box.minY },
        { x: box.maxX, y: box.maxY },
        { x: box.minX, y: box.maxY },
      ].map((corner) => worldToScreen(camera, viewport, corner));
      const [W, H] = [viewport.width, viewport.height];
      const [x0, x1] = [Math.min(...corners.map((c) => c.x)) - W, Math.max(...corners.map((c) => c.x)) + W];
      const [y0, y1] = [Math.min(...corners.map((c) => c.y)) - H, Math.max(...corners.map((c) => c.y)) + H];
      const core = coreOf(grid);
      explorable = (i, j) => {
        const o = tileOrigin(grid, i, j);
        const [cx0, cy0, cx1, cy1] = [o.x + core.x0 * grid.scale, o.y + core.y0 * grid.scale, o.x + core.x1 * grid.scale, o.y + core.y1 * grid.scale];
        // a box too far for numbers (NaN) does not stop it
        return !(cx1 < x0 || cx0 > x1 || cy1 < y0 || cy0 > y1);
      };
    }
    const source = shapeAt(shapes, p);
    this.growths += 1;
    this.growth = {
      id: this.growths,
      state: new Growth(grid, seed, explorable),
      camera,
      viewport,
      background: this._background,
      base,
      sections: base.flatMap(placedSections),
      strokes: base.flatMap(itemStrokes),
      reference,
      gap: this._bucketGap,
      colour: this._bucketColour,
      closing: null,
      holed: this._fillTool === "holes",
      ink: this._ink,
      source: source === null ? null : keyOfPlace(places[source] as readonly number[]),
      items: this.finished,
      running: false,
      shown: false,
    };
  }

  /**
   * The next tile of the growing zone to find, with its pixels, drawn now by the pixel source: to be given to `growTile`
   * (in a worker), and what it finds to `growthResult`. One at a time: `null` while one is being found, or when there
   * is none left. The growth stops, keeping the area as it is, if the drawing was changed by something else, or if the
   * pixels cannot be had.
   */
  growthJob(): TileJob | null {
    const growth = this.growth;
    if (growth === null || growth.running) return null;
    if (this.finished !== growth.items) {
      this.stopGrowth(false);
      return null;
    }
    const next = growth.state.next();
    if (next === null) return null;
    const { grid } = growth.state;
    const [i, j] = next.tile;
    const origin = tileOrigin(grid, i, j);
    const camera = pan(growth.camera, -origin.x, -origin.y);
    const { viewport, sections, strokes, background } = growth;
    const raster = this.pixelSource?.({ camera, viewport, sections, strokes, background }) ?? null;
    if (raster === null || raster.width !== grid.width || raster.height !== grid.height) {
      this.stopGrowth(true);
      return null;
    }
    growth.running = true;
    const { shapes, places } = shapesOf(growth.base, camera, viewport);
    return {
      growth: growth.id,
      tile: next.tile,
      raster,
      seeds: next.seeds,
      reference: growth.reference,
      gap: growth.gap,
      colour: growth.colour,
      closing: growth.closing,
      core: coreOf(grid),
      origin,
      shapes,
      keys: places.map(keyOfPlace),
      source: growth.source,
    };
  }

  /**
   * What a tile of the growing zone found: the area is made again from all its tiles, in the same place in the history
   * (one action, from the click). Its report once it is fully grown, else `null`.
   */
  growthResult(result: TileResult): FillReport | null {
    const growth = this.growth;
    if (growth === null || result.growth !== growth.id) return null;
    growth.running = false;
    if (this.finished !== growth.items) {
      this.stopGrowth(false);
      return null;
    }
    growth.state.accept(result);
    growth.closing ??= result.closing;
    const done = !growth.state.growing;
    // the area of the screen stays until the tiles around the click are found: their cores leave out the margins
    if (done || growth.shown || this.aroundClickFound(growth)) {
      growth.shown = true;
      this.growArea(growth);
    }
    if (!done) return null;
    return this.stopGrowth(false);
  }

  private aroundClickFound(growth: BucketGrowth): boolean {
    const found = new Set(growth.state.results.map((r) => `${r.tile[0]},${r.tile[1]}`));
    const waiting = growth.state.pending();
    return found.has("0,0") && waiting.every(([i, j]) => Math.abs(i) > 1 || Math.abs(j) > 1);
  }

  /** The area made again from the tiles found so far, in place of the one there. */
  private growArea(growth: BucketGrowth): void {
    const contours = growth.state.contours();
    if (contours.length === 0) return;
    const { shapes, places } = shapesOf(growth.base, growth.camera, growth.viewport);
    const indexOf = new Map(places.map((place, k) => [keyOfPlace(place), k]));
    const indices = (keys: Iterable<string>): number[] => [...new Set([...keys].flatMap((key) => (indexOf.has(key) ? [indexOf.get(key) as number] : [])))].sort((a, b) => a - b);
    const results = growth.state.results;
    const borders = new Set(indices(results.flatMap((r) => r.borders)));
    const holding = new Set(indices(results.flatMap((r) => r.holding)));
    const details = indices(results.flatMap((r) => r.details)).filter((d) => !borders.has(d));
    const source = growth.source === null ? null : (indexOf.get(growth.source) ?? null);
    const { place, copies, holes } = areaPlan(growth.base, shapes, places, contours, { borders, holding }, details, source, growth.holed);
    const area = bucketArea(growth.camera, growth.viewport, contours, holes, copies, growth.ink);
    const [before, selected, part] = [this.finished, [...this._selection], this._part];
    this.setItems(withArea(growth.base, place, area));
    this.keepSelection(before, place, selected, part);
    growth.items = this.finished;
  }

  /**
   * Stops the growing zone, keeping its area as it is; its report (`stopped` if tiles were left), also kept for
   * `takeFillReport`. With `keepReport` false, the report is only returned.
   */
  private stopGrowth(stopped: boolean): FillReport | null {
    const growth = this.growth;
    if (growth === null) return null;
    this.growth = null;
    if (this.finished !== growth.items) return null; // undone, or changed: nothing to tell
    const results = growth.state.results;
    const report: FillReport = {
      kind: "bucket",
      ink: growth.ink,
      cut: growth.state.beyond || stopped,
      exact: results.every((r) => r.exact),
      grown: { tiles: results.length, pixelTiles: results.filter((r) => !r.exact).length, beyond: growth.state.beyond, stopped },
    };
    this.fillReport = report;
    return report;
  }

  /** `F` was pressed while the drawing key was held, and no stroke was open: the primary button fills, the wheel chooses the tool. */
  get isFilling(): boolean {
    return this.filling;
  }

  /** The fill tool that `².F` + the primary button applies. */
  get fillTool(): FillTool {
    return this._fillTool;
  }

  /** What the last `².F` + primary button did, once: `null` afterwards, or if it was not pressed. */
  takeFillReport(): FillReport | null {
    const report = this.fillReport;
    this.fillReport = null;
    return report;
  }

  /**
   * The stroke whose line, closed from its last point to its first, surrounds `p` on the screen (even-odd), inside
   * groups too: the smallest on the screen, and of those as small, the topmost. With where it is, its inside on the
   * screen, and how far apart its ends are.
   */
  private fillTargetAt(p: ScreenPoint): { readonly root: Item; readonly at: StrokeAt; readonly commands: readonly PathCommand[]; readonly gap: number } | null {
    let best: { root: Item; at: StrokeAt; commands: readonly PathCommand[]; area: number; sections: readonly PlacedSection[] } | null = null;
    for (const root of this.finished) {
      const placed = placedSections(root);
      for (const at of strokesIn(root)) {
        const sections = placed.slice(at.start, at.end);
        const commands = fillOutline(sections, this._camera, this._viewport);
        if (!insideFill(commands, p)) continue;
        const area = areaOf(commands);
        if (best === null || area <= best.area) best = { root, at, commands, area, sections };
      }
    }
    if (best === null) return null;
    const gap = isArea(leafAt(best.root, best.at.path)) ? 0 : endGap(best.sections, this._camera); // an area is always closed
    return { root: best.root, at: best.at, commands: best.commands, gap };
  }

  /**
   * Fills the closed stroke around `p` with the ink of the brush, as one action, replacing the fill it had; a
   * transparent brush empties it. A stroke inside a group is filled without breaking the group. The strokes of the
   * hold drawn so far first become their object, as for any other action in the middle of a hold.
   */
  private fillAt(p: ScreenPoint): FillReport {
    if (this._fillTool !== "stroke") return this.bucketAt(p);
    const found = this.fillTargetAt(p);
    if (found === null) return { kind: "nothing" };
    if (found.gap > FILL_CLOSING_PIXELS) return { kind: "notClosed", gap: found.gap };
    this.interruptHold();
    const target = this.fillTargetAt(p) as NonNullable<ReturnType<Editor["fillTargetAt"]>>; // the same stroke, perhaps in a new group
    const fill = this._ink.opacity === 0 ? undefined : this._ink;
    const report: FillReport = fill === undefined ? { kind: "emptied" } : { kind: "filled", ink: fill };
    const leaf = leafAt(target.root, target.at.path);
    const before = (leaf as PlacedStroke | Area).fill;
    // an area keeps its fill, even transparent: it is all there is of it
    const after = isArea(leaf) ? this._ink : fill;
    if (before === after || (before !== undefined && after !== undefined && sameInk(before, after))) return report;
    const root = changedAt(target.root, target.at.path, (each) => (isArea(each) ? withAreaFill(each, this._ink) : withFill(each as PlacedStroke, fill)));
    const selected = this._selection.has(target.root) ? [...this._selection].map((item) => (item === target.root ? root : item)) : null;
    const part = this._part;
    this.commit(this.finished.map((item) => (item === target.root ? root : item)));
    if (part !== null && part.root === target.root) this.selectPart(root, part.path, true);
    else if (selected !== null) this.select(selected, true);
    return report;
  }

  /**
   * The marks of the key held around the selection, out of the drawing mode: with the turning key (`R`), curved
   * arrows past the corners of its frame; with the scale key (`S`), squares on its corners; with the mirror key
   * (`F`), double arrows past the middles of its sides. They follow the frame as it is on the screen.
   */
  get handles(): SelectionHandles | null {
    const kind = this.turning ? "turn" : this.craneKeyHeld ? "scale" : this.mirrorKeyHeld ? "mirror" : null;
    if (kind === null || this.isDrawingMode) return null;
    const frame = this.shapeOfSelection().frame;
    if (frame === null) return null;
    const { center: middle, width, height, angle } = rectangleOnScreen(this._camera, this._viewport, frame);
    // the cross: where it is being moved, or the pivot, or the middle of the frame
    const center = this.pivotDrag?.at ?? (this.pivot === null ? middle : worldToScreen(this._camera, this._viewport, this.pivot));
    if (![middle.x, middle.y, center.x, center.y, width, height].every(Number.isFinite)) return null;
    const turn = turnOf(angle);
    const [w, h] = [width / 2 + SELECTION_FRAME_PADDING, height / 2 + SELECTION_FRAME_PADDING];
    const place = ([x, y]: readonly [number, number]): ScreenPoint => {
      const v = turned(turn, x, y);
      return { x: middle.x + v.x, y: middle.y + v.y };
    };
    const corners = [[w, -h], [w, h], [-w, h], [-w, -h]] as const;
    const past = (x: number, y: number, by: number): [number, number] => [x * (1 + by / Math.hypot(x, y)), y * (1 + by / Math.hypot(x, y))];
    const at =
      kind === "scale"
        ? corners.map(place)
        : kind === "turn"
          ? corners.map(([x, y]) => place(past(x, y, TURN_HANDLE_OFFSET)))
          : ([[w + MIRROR_HANDLE_OFFSET, 0], [0, h + MIRROR_HANDLE_OFFSET], [-w - MIRROR_HANDLE_OFFSET, 0], [0, -h - MIRROR_HANDLE_OFFSET]] as const).map(place);
    return { kind, center, angle, at };
  }

  /**
   * What the pointer is doing to the selection, in a few words, while it turns or scales it: the angle turned
   * (`-37.5°`) or the scale (`×1.5`). `null` otherwise.
   */
  get selectionGesture(): string | null {
    if (this.turningSelection !== null) return `${Number(this.turningSelection.done.toFixed(1))}°`;
    const scaling = this.scalingSelection;
    if (scaling === null) return null;
    return `×${Number((2 ** scaling.done.zLevel * scaling.done.factor).toPrecision(3))}`;
  }

  /** A section of the stroke being drawn, with its inks, as the scene shows it. */
  private placedCurrent(section: Section, index: number): PlacedSection {
    const first = this.strokeInks[0]?.[0] ?? this.strokeInk;
    return placedAlone(section, first, this.strokeOwner, this.strokeVaries ? this.strokeInks[index] : undefined);
  }

  /** The preview of the brush: in the drawing mode, no stroke being drawn, a disc as wide as the brush, of its ink. */
  get brush(): BrushPreview | null {
    if (!this.pointerInside || this.isDrawing || !this.drawKeyHeld) return null;
    return { center: this.last, radius: this._brushWidth / 2, ink: this._ink };
  }

  /**
   * Beside the pointer, the ink that the keys of the ink change: the ink of the brush in the drawing mode; out of it,
   * the general ink while a key of the ink is held; the colour of the page when `B` came first. None during a stroke.
   */
  get swatch(): Swatch | null {
    if (!this.pointerInside || this.isDrawing) return null;
    const choosing = this.inkKeysHeld.size > 0;
    const ink = choosing && this.pageFirst ? { color: this._background, opacity: 1 } : this.drawKeyHeld ? this._ink : choosing ? this._generalInk : null;
    return ink === null ? null : { center: { x: this.last.x + SWATCH_OFFSET, y: this.last.y + SWATCH_OFFSET }, ink };
  }

  /** The ink of the brush. */
  get ink(): Ink {
    return this._ink;
  }

  /** The tint kept with the ink of the brush: what `W` comes back to from white or black. */
  get inkTint(): Tint {
    return this._inkTint;
  }

  /** Changes the ink of the brush (one remembered by the page, for instance), with its tint, or that of its colour. */
  setInk(ink: Ink, tint: Tint = tintOf(ink.color)): void {
    this._ink = ink;
    this._inkTint = tint;
  }

  /** The general ink: what the keys of the ink give the selection, or the object under the pointer, out of the drawing mode. */
  get generalInk(): Ink {
    return this._generalInk;
  }

  /** The tint kept with the general ink. */
  get generalTint(): Tint {
    return this._generalTint;
  }

  setGeneralInk(ink: Ink, tint: Tint = tintOf(ink.color)): void {
    this._generalInk = ink;
    this._generalTint = tint;
  }

  /** The colour of the page, `#rrggbb`. */
  get background(): string {
    return this._background;
  }

  /**
   * A key of the ink was pressed or released: while it is held, the wheel changes the ink (see `InkKey`). The order
   * counts: when `B` is already held at the first key of the ink, the keys are about the page until they are all
   * released.
   */
  setInkKeyHeld(key: InkKey, held: boolean): void {
    if (held) {
      if (this.inkKeysHeld.size === 0) this.pageFirst = this.widthKeyHeld;
      this.inkKeysHeld.add(key);
      return;
    }
    this.inkKeysHeld.delete(key);
    if (this.inkKeysHeld.size === 0 && this.run?.kind === "ink") this.run = null;
  }

  /**
   * The pipette (`C^` with nothing else during the press, called before the key is said to be released): the ink
   * drawn under the pointer, or the colour of the page where there is none, for the brush in the drawing mode (during
   * a stroke, the end of the stroke glides to it), for the general ink out of it. Returns which ink took it: `null`
   * with the pointer off the drawing, or when `B` came first.
   */
  pickInk(): "brush" | "general" | null {
    if (!this.pointerInside || this.pageFirst) return null;
    const ink = inkAt(this.finished, this._camera, this._viewport, this.last) ?? { color: this._background, opacity: 1 };
    if (!this.isDrawingMode) {
      this.setGeneralInk(ink);
      return "general";
    }
    this.setInk(ink);
    if (this.recorder) this.startInkGlide(this.colorGlideStretch());
    return "brush";
  }

  /**
   * What one notch of a key of the ink does to an ink and its tint, and the place in `INK_COLORS` of the brush or of
   * the general ink. `W` keeps the tint; `C` and `X` take that of the new colour.
   */
  private inkStep(key: InkKey, notches: number, brush: boolean): InkStep {
    if (key === "color") {
      const index = stepped(brush ? this.inkIndex : this.generalIndex, notches, INK_COLORS.length);
      if (brush) this.inkIndex = index;
      else this.generalIndex = index;
      const color = (INK_COLORS[index] as (typeof INK_COLORS)[number]).color;
      return (ink) => [{ ...ink, color }, tintOf(color)];
    }
    if (key === "hue") {
      return (ink, tint) => {
        const color = turnedHue(ink.color, notches, tint);
        return [{ ...ink, color }, tintOf(color)];
      };
    }
    if (key === "lightness") return (ink, tint) => [{ ...ink, color: lighter(ink.color, -notches, tint) }, tint];
    return (ink, tint) => [{ ...ink, opacity: moreOpaque(ink.opacity, -notches) }, tint];
  }

  /**
   * A notch of the wheel with a key of the ink held, `notches` being 1 towards the user: the next colour, the hue
   * turned by 15 degrees, less light, less opaque. When `B` came first, the page. In the drawing mode, the brush;
   * during a stroke, the end of the stroke glides to the new ink, as its thickness does after a notch. Out of the
   * drawing mode, the general ink, and with it the selection, or else the object under the pointer: all of it to the
   * colour of the general ink with `C`, from the ink of each of its strokes with the other keys.
   */
  private inkWheel(key: InkKey, notches: number): void {
    if (this.pageFirst) {
      if (key === "color") {
        this.pageIndex = stepped(this.pageIndex, notches, PAGE_COLORS.length);
        this._background = (PAGE_COLORS[this.pageIndex] as (typeof PAGE_COLORS)[number]).color;
        this.pageTint = tintOf(this._background);
      } else if (key === "hue") {
        this._background = turnedHue(this._background, notches, this.pageTint);
        this.pageTint = tintOf(this._background);
      } else if (key === "lightness") {
        this._background = lighter(this._background, -notches, this.pageTint);
      }
      return;
    }
    if (this.isDrawingMode) {
      this.setInk(...this.inkStep(key, notches, true)(this._ink, this._inkTint));
      if (this.recorder) this.startInkGlide(key === "color" ? this.colorGlideStretch() : 1);
      return;
    }
    const step = this.inkStep(key, notches, false);
    this.setGeneralInk(...step(this._generalInk, this._generalTint));
    if (this.isBusy) return;
    if (this._selection.size > 0) {
      this.changeSelectedInRun("ink", (item) => reinked(item, step, this.strokeTints));
      return;
    }
    const under = this.pointerInside ? this.objectsAt(this.last)[0] : undefined;
    if (under !== undefined) this.changeObjectInRun(under, (item) => reinked(item, step, this.strokeTints));
  }

  /** Replaces `item` by `change(item)`, as a part of one action with the changes made to it just before, if nothing else happened since. */
  private changeObjectInRun(item: Item, change: (item: Item) => Item): void {
    const run = this.run;
    const goesOn = run !== null && run.kind === "ink" && run.target === item && run.items === this.finished;
    const changed = change(item);
    const items = this.finished.map((each) => (each === item ? changed : each));
    if (goesOn) this.setItems(items);
    else this.commit(items);
    this.run = { kind: "ink", selection: this._selection, items: this.finished, target: changed };
  }

  /**
   * `C.rmb^`: the object under the pointer takes the general ink, all of its strokes, as one action; on the bare page,
   * the page takes its colour (unless it is transparent).
   */
  private paint(): void {
    if (this.isBusy || !this.pointerInside) return;
    const [ink, tint] = [this._generalInk, this._generalTint];
    const target = this.objectsAt(this.last)[0];
    if (target === undefined) {
      if (ink.color !== "transparent") [this._background, this.pageTint] = [ink.color, tint];
      return;
    }
    const painted = reinked(target, () => [ink, tint], this.strokeTints);
    const selected = this._selection.has(target);
    this.commit(this.finished.map((item) => (item === target ? painted : item)));
    if (selected) this.select([...this._selection, painted], true);
  }

  /**
   * The ink of the brush changed during a stroke: the end of the stroke starts gliding to it, from where it is, over
   * the same length as the thickness, `stretch` times.
   */
  private startInkGlide(stretch: number): void {
    this.inkGlideLeft = Math.max(WIDTH_GLIDE_PIXELS, WIDTH_GLIDE_PER_THICKNESS * this._brushWidth) * stretch;
  }

  /** How many times longer than the thickness the end of the stroke glides to a colour given by `C` or the pipette: the further, the longer. */
  private colorGlideStretch(): number {
    return 1 + (COLOR_GLIDE_STRETCH - 1) * inkGap(this.strokeInk, this._ink);
  }

  /** The ink of the end of the stroke once it has gone `distance` pixels further: closer to the brush, mixed in a straight line. */
  private glidedStrokeInk(distance: number): Ink {
    if (this.inkGlideLeft <= 0) return this.strokeInk;
    this.strokeInk = mixInks(this.strokeInk, this._ink, distance / this.inkGlideLeft); // all the way once the distance is covered
    this.inkGlideLeft -= distance;
    return this.strokeInk;
  }

  /** Adds a point of the screen to the stroke being drawn, with its thickness and its ink, which follows the points. */
  private record(p: ScreenPoint, width: number, ink: Ink): void {
    const recorder = this.recorder;
    if (recorder === null) return;
    const added = recorder.addScreenPoint(this._camera, this._viewport, p, width);
    if (added === "ignored") return;
    const last = this.strokeInks[this.strokeInks.length - 1];
    if (added === "added" && last !== undefined) last.push(ink);
    // a new section starts with the junction, the same point as the end of the previous one
    else this.strokeInks.push(last === undefined ? [ink] : [last[last.length - 1] as Ink, ink]);
    if (!sameInk(ink, this.strokeInks[0]?.[0] as Ink)) this.strokeVaries = true;
  }

  /** The stroke being drawn, as an object: with the ink of each of its points, or one ink when it does not change. */
  private finishedStroke(recorder: StrokeRecorder): PlacedStroke {
    return inkedAlong(recorder.stroke, this.strokeInks.map((section) => [...section]));
  }

  /** The thickness of the brush now, in pixels on the screen. */
  get brushWidth(): number {
    return this._brushWidth;
  }

  /** The thickness of the brush once a change for this stroke only is over: what is worth remembering. */
  get settledBrushWidth(): number {
    return this.elasticFrom ?? this._brushWidth;
  }

  /** Changes the thickness of the brush, brought within its limits. */
  setBrushWidth(width: number): void {
    if (!Number.isFinite(width)) throw new RangeError(`brush width must be finite, got ${width}`);
    this._brushWidth = Math.min(MAX_BRUSH_WIDTH, Math.max(MIN_BRUSH_WIDTH, width));
  }

  /** The width key (`B`) was pressed or released. */
  setWidthKeyHeld(held: boolean): void {
    this.widthKeyHeld = held;
  }

  /** The drawing key is held or a stroke is being drawn: `B` and a tap on `1` are about the brush. */
  private get isDrawingMode(): boolean {
    return this.drawKeyHeld || this.isDrawing;
  }

  /** A notch of the wheel: the thickness of the stroke starts gliding towards the brush, from where it is. */
  private startGlide(): void {
    this.glideLeft = Math.max(WIDTH_GLIDE_PIXELS, WIDTH_GLIDE_PER_THICKNESS * this._brushWidth);
  }

  /** The thickness of the end of the stroke once it has gone `distance` pixels further: closer to the brush, in a straight line. */
  private glidedInk(distance: number): number {
    if (distance >= this.glideLeft) {
      this.glideLeft = 0;
      this.inkWidth = this._brushWidth;
    } else {
      this.inkWidth += ((this._brushWidth - this.inkWidth) * distance) / this.glideLeft;
      this.glideLeft -= distance;
    }
    return this.inkWidth;
  }

  /** The change of the brush for this stroke only is over. */
  private endElastic(): void {
    if (this.elasticFrom === null) return;
    this._brushWidth = this.elasticFrom;
    this.elasticFrom = null;
  }

  /** The pointer left the drawing. */
  pointerLeft(): void {
    this.pointerInside = false;
  }

  private shapeOfSelection(): {
    readonly sections: ReadonlySet<PlacedSection>;
    readonly frame: OrientedRectangle | null;
    readonly parents: readonly OrientedRectangle[];
  } {
    if (this.selectionShape.from !== this._selection) {
      const part = this._part;
      const items = [...this._selection];
      this.selectionShape =
        part === null
          ? { from: this._selection, sections: new Set(items.flatMap(placedSections)), frame: selectionFrame(items), parents: [] }
          : {
              from: this._selection,
              sections: new Set(placedSections(part.root).slice(part.start, part.end)),
              frame: itemFrame(part.placed),
              parents: part.parents.flatMap((parent) => itemFrame(parent) ?? []),
            };
    }
    return this.selectionShape;
  }

  /** The rectangle being dragged to select, on the screen, or `null`. */
  get band(): SelectionBand | null {
    if (!this.press?.dragging) return null;
    const from = worldToScreen(this._camera, this._viewport, this.press.start);
    return { from, to: this.last, mode: rectangleMode(from, this.last) };
  }

  get stats(): EditorStats {
    const strokes = this.scene.strokes;
    let sections = 0;
    let points = 0;
    for (const stroke of strokes) {
      sections += stroke.sections.length;
      for (const section of stroke.sections) points += section.points.length;
    }
    return { strokes: strokes.length, sections, points };
  }

  /** A stroke is open: the primary button is down, even if the view is being moved meanwhile. */
  get isDrawing(): boolean {
    return this.recorder !== null;
  }

  /** The view, to tell what is a background in it. */
  private get view(): { readonly camera: Camera; readonly viewport: Viewport } {
    return { camera: this._camera, viewport: this._viewport };
  }

  /** A stroke, or a gesture on the selection, is under way: the objects must not change meanwhile. */
  private get isBusy(): boolean {
    return this.isDrawing || this.grab !== null || this.turningSelection !== null || this.scalingSelection !== null || this.pivotDrag !== null;
  }

  /** The view follows the pointer. */
  get isMovingView(): boolean {
    return this.panButtons > 0 || this.spacePanning;
  }

  get pen(): Pen {
    return this._pen;
  }

  /** Changes the pen for the next strokes. Ignored while a stroke is being drawn. */
  setPen(pen: Pen): void {
    new Rope(pen.length, pen.lag); // refuses an invalid length or lag, whatever the kind
    if (this.isDrawing) return;
    this._pen = pen;
  }

  /** The length of the rope now, in pixels, while a stroke is drawn; `null` otherwise. */
  get ropeNow(): number | null {
    return this.recorder ? this.rope.currentLength : null;
  }

  pointerDown(p: ScreenPoint, button: Button, time = performance.now(), modifiers: Modifiers = {}): void {
    if (button === "primary") {
      if (this.isDrawing || this.isMovingView || this.press) return; // a second press, or a press while the view moves
      this.last = p;
      if (this.spaceHeld) {
        this.spacePanning = true;
        return;
      }
      if (!this.drawKeyHeld) {
        const handles = this.handles;
        if (handles !== null && Math.hypot(p.x - handles.center.x, p.y - handles.center.y) <= PIVOT_REACH) {
          // on the cross, with the turning, scale or mirror key held: it moves; pressed twice, it goes back to the middle
          if (time - this.pivotPressedAt <= PIVOT_DOUBLE_CLICK_MS) {
            this.pivot = null;
            this.pivotPressedAt = -Infinity;
          } else {
            this.pivotDrag = { at: handles.center };
            this.pivotPressedAt = time;
          }
          return;
        }
        if (this.turning) {
          // the turning key is held: the button turns the selection, and does not select
          this.startTurningSelection();
          return;
        }
        if (this.craneKeyHeld) {
          // the scale key is held: the button scales the selection, and does not select
          this.startScalingSelection(p);
          return;
        }
        const side = this.mirrorHandleAt(p);
        if (side !== null) {
          // the mirror key is held, and the button is on one of its double arrows
          this.mirrorSelectionAlongFrame(side);
          this.mirrored = side;
          return;
        }
        // the drawing key must be held before the press to draw: without it, the button selects
        this.pressAt(p, modifiers);
        return;
      }
      if (this.filling) {
        this.fillReport = this.fillAt(p);
        return;
      }
      this.recorder = new StrokeRecorder();
      this.strokeInk = this._ink;
      this.strokeInks = [];
      this.strokeVaries = false;
      this.strokeOwner = {};
      this.rope = ropeFor(this._pen);
      this.inkWidth = this._brushWidth;
      this.record(this.rope.start(p, time), this.inkWidth, this.strokeInk);
    } else if (button === "secondary" && this.inkKeysHeld.has("color") && !this.isDrawing) {
      this.painting = true; // C + right button: it paints, and the view does not move
      this.last = p;
    } else {
      this.panButtons += 1;
      this.last = p;
    }
  }

  pointerMove(p: ScreenPoint, time = performance.now(), modifiers: Modifiers = {}): void {
    const dx = p.x - this.last.x;
    const dy = p.y - this.last.y;
    this.pointerInside = true;
    if (this.pivotDrag) {
      this.pivotDrag.at = p;
    } else if (this.turningSelection) {
      this.turnSelectionByPointer(p, modifiers.shift === true);
    } else if (this.scalingSelection) {
      this.scaleSelectionByPointer(p, modifiers.shift === true);
    } else if (this.turning) {
      // with a selection, the turning key shows its marks, and only the primary button turns it: the view stays,
      // unless what is held is being carried (the view turns around it, as it stays on the screen)
      if (this.turnsView) this.turnByPointer(p, modifiers.shift === true);
    } else if (this.isMovingView) {
      this._camera = pan(this._camera, dx, dy);
      // the content follows the pointer, and so does the end of the stroke that is paused
      if (this.recorder) this.rope.shifted(dx, dy);
    } else if (this.recorder && this.mirrorKeyHeld) {
      // paused: the stroke goes on from where it was when the key is released
    } else if (this.recorder) {
      const from = this.rope.position;
      const brush = this.rope.move(p, time);
      if (brush) {
        const distance = Math.hypot(brush.x - from.x, brush.y - from.y);
        this.record(brush, this.glidedInk(distance), this.glidedStrokeInk(distance));
      }
    } else if (this.press && (this.press.target === undefined || this.press.shift) && !this.press.dragging) {
      const start = worldToScreen(this._camera, this._viewport, this.press.start);
      if (Math.hypot(p.x - start.x, p.y - start.y) > DRAG_THRESHOLD_PIXELS) this.press.dragging = true;
    }
    this.last = p;
    const grab = this.grab;
    if (grab && !this.turning) {
      grab.pointer = p;
      grab.active ||= this.isMovingView || Math.hypot(p.x - grab.from.x, p.y - grab.from.y) > DRAG_THRESHOLD_PIXELS;
      if (grab.active) this.carry();
    }
  }

  /**
   * A button was released. Releasing the primary button ends the stroke where the brush is: nothing is added,
   * so the stroke is what was visible while drawing, even if the rope kept the brush behind the pointer. Or it
   * ends a click or a rectangle: a rectangle returns what is selected afterwards.
   */
  pointerUp(button: Button = "primary"): SelectionReport | null {
    if (button !== "primary") {
      if (button === "secondary" && this.painting) {
        this.painting = false;
        this.paint();
        return null;
      }
      this.panButtons = Math.max(0, this.panButtons - 1);
      return null;
    }
    if (this.spacePanning) {
      this.spacePanning = false;
      return null;
    }
    if (this.recorder) {
      this.commit([...this.finished, this.finishedStroke(this.recorder)]);
      this.recorder = null;
      if (this.hold) this.hold.count += 1;
      if (!this.drawKeyHeld) this.endHold(); // the key was released during the stroke
      this.endElastic();
      return null;
    }
    const pivotDrag = this.pivotDrag;
    if (pivotDrag) {
      this.pivotDrag = null;
      this.pivot = screenToWorld(this._camera, this._viewport, pivotDrag.at);
      return null;
    }
    const turning = this.turningSelection;
    if (turning) {
      this.turningSelection = null;
      if (turning.done !== 0) this.history.push(turning.before); // the whole gesture is one action
      return null;
    }
    const scaling = this.scalingSelection;
    if (scaling) {
      this.scalingSelection = null;
      if (scaling.done.zLevel !== 0 || scaling.done.factor !== 1) this.history.push(scaling.before); // one action
      return null;
    }
    const press = this.press;
    const grab = this.grab;
    this.press = null;
    this.grab = null;
    if (grab?.active) {
      this.history.push(grab.before); // the whole gesture is one action
      return null;
    }
    if (press === null) return null;
    if (press.dragging) return this.selectInRectangle(press);
    this.click(press);
    return null;
  }

  /** The objects held by the primary button are being carried. */
  get isCarrying(): boolean {
    return this.grab?.active === true;
  }

  /**
   * The primary button was pressed at `p`, to select. On an object, the selection is settled at once and held, so
   * that a drag or the wheel can carry it; what is left for a release without a move is in `Press.onClick`.
   */
  private pressAt(p: ScreenPoint, modifiers: Modifiers): void {
    const shift = modifiers.shift === true;
    const ctrl = modifiers.ctrl === true;
    const hits = this.objectsAt(p);
    const top = hits[0];
    const under = top === undefined ? [] : (pathAt(top, this._camera, this._viewport, p, CLICK_TOLERANCE_PIXELS) ?? []);
    const part = this._part;
    const onPart = part !== null && part.root === top && startsWith(under, part.path);
    let target = top;
    let onClick: Press["onClick"] = "nothing";
    this.levels = 1;
    const start = screenToWorld(this._camera, this._viewport, p);
    // with Ctrl, the object below the deepest selected one here (below the topmost if none is), and the top again after the bottom
    const below = (): Item | undefined => {
      let current = 0;
      hits.forEach((item, index) => {
        if (this._selection.has(item)) current = index;
      });
      return hits[(current + 1) % hits.length];
    };
    if (shift && modifiers.alt !== true) {
      // with Shift, a click adds or removes the object under the pointer, and a drag draws a rectangle that adds to
      // the selection, even from an object: nothing is held
      if (part !== null) this.select(this._selection); // the whole object again
      if (ctrl && hits.length > 1) target = below();
      onClick = target === undefined ? "nothing" : this._selection.has(target) ? "removeTarget" : "addTarget";
      this.press = { start, shift, target, onClick, dragging: false };
      return;
    }
    if (top !== undefined && modifiers.alt === true) {
      const level = onPart ? part.path.length : 0;
      this.levels = under.length + 1;
      this.selectLevel(top, under, shift ? Math.max(0, level - 1) : Math.min(under.length, level + 1));
    } else if (!onPart || shift || ctrl) {
      if (part !== null) this.select(this._selection); // the whole object again
      if (ctrl && hits.length > 1) target = below();
      if (target !== undefined) {
        if (ctrl || !this._selection.has(target)) {
          this.select([target]);
        } else {
          onClick = "keepOnlyTarget";
        }
      }
    }
    if (target !== undefined) {
      this.grab = {
        before: this.finished,
        selected: [...this._selection],
        part: this._part,
        camera: this._camera,
        from: p,
        pointer: p,
        active: false,
        sizeOnScreen: 1,
        levels: null,
      };
    }
    this.press = { start, shift, target, onClick, dragging: false };
  }

  /** Puts the held objects where they must be now, from where they were at the press. */
  private carry(): void {
    const grab = this.grab;
    if (grab === null) return;
    const from = grab.camera;
    const to = this._camera;
    const middle = { x: this._viewport.width / 2, y: this._viewport.height / 2 };
    // the pointer, plus what was at the press around it, at the size it now has on the screen
    const shift = {
      x: grab.pointer.x - middle.x + grab.sizeOnScreen * (middle.x - grab.from.x),
      y: grab.pointer.y - middle.y + grab.sizeOnScreen * (middle.y - grab.from.y),
    };
    const zoom =
      grab.levels !== null
        ? { zLevel: -grab.levels, factor: 1 }
        : { zLevel: from.zLevel - to.zLevel, factor: (grab.sizeOnScreen * from.factor) / to.factor };
    const carrying = followingView(from, to, shift, zoom);
    const { items, reselect } = this.changed(grab.before, grab.selected, grab.part, (item) =>
      withTransform(item, composeTransforms(carrying, transformOf(item))),
    );
    this.setItems(items);
    reselect();
  }

  /** The view changed: what is held stays as it looks on the screen. */
  private viewChanged(): void {
    if (this.grab === null) return;
    this.grab.active = true;
    this.carry();
  }

  /** The objects at `p` on the screen, topmost first. */
  private objectsAt(p: ScreenPoint): Item[] {
    const indices = itemsAt(this.finished, this._camera, this._viewport, p, CLICK_TOLERANCE_PIXELS);
    return indices.map((index) => this.finished[index] as Item);
  }

  /** Whether the primary button pressed at `p` would take an object: there is one, and the drawing key is not held. */
  pointsAtObject(p: ScreenPoint): boolean {
    return !this.drawKeyHeld && !this.isDrawing && this.objectsAt(p).length > 0;
  }

  /** The button was released without a move. */
  private click(press: Press): void {
    const { target, onClick } = press;
    if (target === undefined) {
      if (!press.shift) this.select([]);
    } else if (onClick === "keepOnlyTarget") {
      this.select([target]);
    } else if (onClick === "addTarget") {
      this.select([...this._selection, target]);
    } else if (onClick === "removeTarget") {
      this.select([...this._selection].filter((item) => item !== target));
    }
  }

  private selectInRectangle(press: Press): SelectionReport {
    const from = worldToScreen(this._camera, this._viewport, press.start);
    const end = screenToWorld(this._camera, this._viewport, this.last);
    // its sides follow the screen, so they follow the view when it is turned
    const rectangle = screenRectangle(this._camera, press.start, end);
    const taken = itemsInRectangle(this.finished, rectangle, rectangleMode(from, this.last), this.view);
    const items = taken.map((index) => this.finished[index] as Item);
    this.select(press.shift ? [...this._selection, ...items] : items);
    return this.report();
  }

  /**
   * Selects every object, at every depth. Selecting does not end a hold of the drawing key: its strokes, taken
   * one by one, leave the selection when they become their object.
   */
  selectAll(): SelectionReport {
    if (this.grab === null) this.select(this.finished.filter((item) => !isBackground(item, this.view)));
    return this.report();
  }

  /**
   * Selects what touches the screen, as a rectangle dragged from right to left over all of it would: objects
   * too small to be seen are taken too.
   */
  selectOnScreen(): SelectionReport {
    if (this.grab !== null) return this.report();
    const corner = { x: this._viewport.width, y: this._viewport.height };
    const screen = screenRectangle(
      this._camera,
      screenToWorld(this._camera, this._viewport, { x: 0, y: 0 }),
      screenToWorld(this._camera, this._viewport, corner),
    );
    this.select(itemsInRectangle(this.finished, screen, "touching", this.view).map((index) => this.finished[index] as Item));
    return this.report();
  }

  /**
   * Escape: puts everything back as it was at the press, the view too, if the selection is held (and forgets the
   * press); puts the selection back as it was if the pointer is turning it; drops the rectangle being dragged, if
   * any; otherwise deselects everything.
   */
  cancel(): void {
    if (this.growth !== null) {
      // the zone growing beyond the screen stops there, and stays
      this.stopGrowth(true);
      return;
    }
    if (this.pivotDrag) {
      this.pivotDrag = null; // the cross stays where it was
      return;
    }
    const grab = this.grab;
    if (grab) {
      this.grab = null;
      this.press = null;
      if (grab.active) {
        this.setItems(grab.before);
        this.select(grab.selected, true);
        this._part = grab.part;
        this._camera = grab.camera;
        this.zoomAnimation = null; // the view as at the press: no glide goes on
      }
      return;
    }
    const turning = this.turningSelection ?? this.scalingSelection;
    if (turning) {
      this.turningSelection = null;
      this.scalingSelection = null;
      this.setItems(turning.before);
      this.select(turning.selected, true);
      this._part = turning.part;
      return;
    }
    if (this.press?.dragging) {
      this.press = null;
      return;
    }
    this.select([]);
  }

  /**
   * Removes the selected objects, as one action. Returns how many; 0, doing nothing, with nothing selected or
   * while drawing.
   */
  deleteSelection(): number {
    if (this.isBusy) return 0;
    this.interruptHold();
    const selected = this._selection;
    if (selected.size === 0) return 0;
    const part = this._part;
    if (part !== null) {
      const left = replacedPart(part, null); // the groups left empty go with it
      this.commit(this.finished.flatMap((item) => (item !== part.root ? [item] : left === null ? [] : [left])));
      return 1;
    }
    this.commit(this.finished.filter((item) => !selected.has(item)));
    return selected.size;
  }

  /**
   * The selection as a drawing, with the view it is seen in, in drawing order: a part is taken out of its groups.
   * It is remembered for `pasteIntoGroup`. Gives `null`, doing nothing, with nothing selected or while drawing.
   */
  copySelection(): Drawing | null {
    if (this.isBusy || this._selection.size === 0) return null;
    const items = this._part !== null ? [this._part.placed] : this.finished.filter((item) => this._selection.has(item));
    this.lastCopy = { items, view: this._camera };
    return this.lastCopy;
  }

  /** As `copySelection`, and removes the selection, as one action. */
  cutSelection(): Drawing | null {
    const copy = this.copySelection();
    if (copy !== null) this.deleteSelection();
    return copy;
  }

  /** The objects of a copied drawing, looking on the screen as they did with its view; moved away from what they would exactly cover. */
  private pastedCopies(copy: Drawing): readonly Item[] {
    const existing = this.finished.flatMap(placedSections);
    for (let n = 0; ; n++) {
      const carrying = followingView(copy.view, this._camera, { x: n * PASTE_OFFSET_PIXELS, y: n * PASTE_OFFSET_PIXELS });
      const copies = copy.items.map((item) => withTransform(item, composeTransforms(carrying, transformOf(item))));
      const covering = copies.some((item) => {
        const first = placedSections(item)[0];
        return first !== undefined && existing.some((placed) => samePlace(first, placed));
      });
      // an object already there can only stop one position: this always ends
      if (!covering || n === existing.length) return copies;
    }
  }

  /**
   * Adds the objects of a copied drawing and selects them, as one action. Returns how many; 0, doing nothing, with
   * no object or while drawing.
   */
  pasteDrawing(drawing: Drawing): number {
    if (this.isBusy || drawing.items.length === 0) return 0;
    this.interruptHold();
    const copies = this.pastedCopies(drawing);
    this.commit([...this.finished, ...copies]);
    this.select(copies);
    return copies.length;
  }

  /**
   * Adds the last copy made in this page to the group of the selection, as one action: right after the selected part
   * in its group, or at the end of the selected group. Returns how many objects were added; 0 while drawing.
   */
  pasteIntoGroup(): number | "nothingCopied" | "noGroup" {
    if (this.isBusy) return 0;
    this.interruptHold();
    const copy = this.lastCopy;
    if (copy === null) return "nothingCopied";
    const part = this._part;
    const [only, ...others] = this._selection;
    let root: Item;
    let path: readonly number[];
    let at: number;
    if (part !== null) {
      root = part.root;
      path = part.path.slice(0, -1);
      at = (part.path[part.path.length - 1] as number) + 1;
    } else if (only !== undefined && others.length === 0 && isGroup(only)) {
      root = only;
      path = [];
      at = only.items.length;
    } else {
      return "noGroup";
    }
    const copies = this.pastedCopies(copy);
    const changed = insertedIn(root, path, at, copies);
    this.commit(this.finished.map((item) => (item === root ? changed : item)));
    // a single copy is selected; several, by their group, since one part only can be selected
    this.selectLevel(changed, copies.length === 1 ? [...path, at] : path, copies.length === 1 ? path.length + 1 : path.length);
    return copies.length;
  }

  /**
   * Makes one group of the selected objects, in their drawing order, at the place of the topmost of them, and
   * selects it. Groups can be nested. One action. Returns how many objects were grouped; 0, doing nothing, with
   * fewer than two selected or while drawing.
   */
  groupSelection(): number {
    if (this.isBusy) return 0;
    this.interruptHold();
    const selected = this._selection;
    if (selected.size < 2) return 0;
    const group: Item = { items: this.finished.filter((item) => selected.has(item)) };
    let top = 0;
    this.finished.forEach((item, index) => {
      if (selected.has(item)) top = index;
    });
    this.commit(this.finished.flatMap((item, index) => (index === top ? [group] : selected.has(item) ? [] : [item])));
    this.select([group]);
    return selected.size;
  }

  /**
   * Undoes one level of the selected groups: their objects take their place, and are selected along with the
   * other selected objects. One action. Returns how many groups; 0, doing nothing, without a selected group or
   * while drawing.
   */
  ungroupSelection(): number {
    if (this.isBusy || this._part !== null) return 0;
    this.interruptHold();
    const selected = this._selection;
    const opened = new Map<Item, readonly Item[]>();
    for (const item of selected) if (isGroup(item)) opened.set(item, openGroup(item));
    if (opened.size === 0) return 0;
    this.commit(this.finished.flatMap((item) => opened.get(item) ?? [item]));
    this.select([...selected].flatMap((item) => opened.get(item) ?? [item]));
    return opened.size;
  }

  /**
   * Turns the selection by `degrees`, clockwise on the screen, as one block around the center of its frame. One
   * action. Returns how many objects turned; 0, doing nothing, with nothing selected or while drawing.
   */
  turnSelection(degrees: number): number {
    const center = this.selectionCenter();
    if (center === null) return 0;
    return this.changeSelected((item) => turnedItem(item, center, this.worldTurn(degrees)));
  }

  /**
   * Mirrors the selection around the center of its frame: from left to right or from top to bottom, as seen on the
   * screen. One action. Returns how many objects; 0, doing nothing, with nothing selected or while drawing.
   */
  mirrorSelection(direction: "leftRight" | "topBottom"): number {
    const center = this.selectionCenter();
    if (center === null) return 0;
    // the line, vertical or horizontal on the screen, in the world's axes
    const line = this.worldAngle(direction === "leftRight" ? 90 : 0);
    return this.changeSelected((item) => withTransform(item, mirroredAcross(transformOf(item), center, line)));
  }

  /**
   * Turns each selected object around the center of its own frame until it looks straight on the screen, its top
   * at the top (in a straight view: puts it back straight). Its mirror stays. One action. Returns how many objects
   * turned; 0, doing nothing, when none had to, or while drawing.
   */
  alignSelection(): number {
    if (this.selectionCenter() === null) return 0;
    const turns = new Map<Item, number>();
    for (const item of this.targets()) {
      const seen = this.onScreen(item);
      const degrees = shortestAngle(uprightAngle(seen.mirror) - seen.angle);
      if (degrees !== 0) turns.set(item, this.worldTurn(degrees));
    }
    if (turns.size === 0) return 0;
    this.changeSelected((item) => {
      const degrees = turns.get(item);
      const frame = itemFrame(item);
      return degrees === undefined || frame === null ? item : turnedItem(item, rectangleCenter(frame), degrees);
    });
    return turns.size;
  }

  /**
   * Puts each selected object the right way and straight on the screen, around the center of its own frame: one
   * that looks mirrored is mirrored back, then each one is turned as by `alignSelection`. One action. Returns how
   * many objects changed; 0, doing nothing, when none had to, or while drawing.
   */
  uprightSelection(): number {
    if (this.selectionCenter() === null) return 0;
    const changed = new Map<Item, Item>();
    for (const item of this.targets()) {
      const frame = itemFrame(item);
      if (frame === null) continue;
      const center = rectangleCenter(frame);
      const seen = this.onScreen(item);
      if (seen.mirror) {
        // `R(s) · M` on the screen: the mirror across the line at s/2 of the screen leaves `R(s − s)`, straight
        changed.set(item, withTransform(item, mirroredAcross(transformOf(item), center, this.worldAngle(seen.angle / 2))));
      } else {
        const degrees = shortestAngle(-seen.angle);
        if (degrees !== 0) changed.set(item, turnedItem(item, center, this.worldTurn(degrees)));
      }
    }
    if (changed.size === 0) return 0;
    this.changeSelected((item) => changed.get(item) ?? item);
    return changed.size;
  }

  /** How an object looks on the screen: the angle and the mirror of its transform, seen through the view. */
  private onScreen(item: Item): { readonly angle: number; readonly mirror: boolean } {
    const { angle, mirror } = this._camera;
    const own = item.transform?.angle ?? 0;
    // M · R(a) = R(−a) · M: a mirrored view turns the object the other way
    return { angle: angle + (mirror ? -own : own), mirror: mirror !== (item.transform?.mirror ?? false) };
  }

  /** A turn of the world that looks like a turn by `degrees` on the screen: the other way in a mirrored view. */
  private worldTurn(degrees: number): number {
    return this._camera.mirror ? -degrees : degrees;
  }

  /** The angle of the direction of the world that appears at `degrees` on the screen (clockwise from its x axis). */
  private worldAngle(degrees: number): number {
    const { angle, mirror } = this._camera;
    return mirror ? angle - degrees : degrees - angle;
  }

  /**
   * What the gestures on the selection turn it around, scale it around or mirror it through, after ending a hold of
   * the drawing key: the pivot, or the exact center of its frame; `null` when nothing can be changed.
   */
  private selectionCenter(): Point | null {
    if (this.isBusy) return null;
    this.interruptHold();
    return this.pivotOrCenter();
  }

  /** The pivot, or the exact center of the frame of the selection; `null` without a selection. */
  private pivotOrCenter(): Point | null {
    const frame = this.shapeOfSelection().frame;
    return frame === null ? null : (this.pivot ?? rectangleCenter(frame));
  }

  /** What the gestures on the selection act on: the part if there is one, placed in the world; otherwise the selected objects. */
  private targets(): readonly Item[] {
    return this._part === null ? [...this._selection] : [this._part.placed];
  }

  /**
   * `items` with `change` applied to `selected`, or to `part` if there is one (`change` is given it placed in the
   * world, and its groups stay as they are); and how to select the result.
   */
  private changed(
    items: readonly Item[],
    selected: readonly Item[],
    part: Part | null,
    change: (item: Item) => Item,
  ): { readonly items: readonly Item[]; readonly count: number; readonly reselect: () => void } {
    if (part !== null) {
      const root = replacedPart(part, change(part.placed)) as Item; // an object was given: something is left
      return { items: items.map((item) => (item === part.root ? root : item)), count: 1, reselect: () => this.selectPart(root, part.path, true) };
    }
    const results = new Map(selected.map((item) => [item, change(item)]));
    return { items: items.map((item) => results.get(item) ?? item), count: results.size, reselect: () => this.select(results.values(), true) };
  }

  /** Replaces what the selection acts on by `change(object)`, as one action, and selects the results. */
  private changeSelected(change: (item: Item) => Item): number {
    const { items, count, reselect } = this.changed(this.finished, [...this._selection], this._part, change);
    this.commit(items);
    reselect();
    return count;
  }

  /**
   * Replaces what the selection acts on by `change(object)`, as a part of one action with the changes of the same
   * kind made just before, if nothing else happened since. Returns how many objects.
   */
  private changeSelectedInRun(kind: Run["kind"], change: (item: Item) => Item): number {
    const run = this.run;
    const goesOn = run !== null && run.kind === kind && run.selection === this._selection && run.items === this.finished;
    const { items, count, reselect } = this.changed(this.finished, [...this._selection], this._part, change);
    if (goesOn) this.setItems(items);
    else this.commit(items);
    reselect();
    this.run = { kind, selection: this._selection, items: this.finished };
    return count;
  }

  /**
   * Moves the selection by `(dx, dy)` pixels of the screen. A run of moves is one action. Returns how many objects
   * moved; 0, doing nothing, with nothing selected or while drawing.
   */
  moveSelection(dx: number, dy: number): number {
    if (this.selectionCenter() === null) return 0;
    const offset = worldOffset(this._camera, dx, dy);
    return this.changeSelectedInRun("arrows", (item) => withTransform(item, movedBy(transformOf(item), offset)));
  }

  /** The camera moves by `(dx, dy)` pixels of the screen: the drawing goes the other way. */
  moveCamera(dx: number, dy: number): void {
    this._camera = pan(this._camera, -dx, -dy);
    if (this.recorder) this.rope.shifted(-dx, -dy); // the end of the stroke stays on the drawing
    this.viewChanged();
  }

  /**
   * Changes the scale of the selection around the center of its frame, as one block, the view staying where it is:
   * by a wheel step, or by exactly 2 with `powersOfTwo`. A run of steps while the key stays held is one action.
   */
  private craneSelection(deltaY: number, powersOfTwo: boolean): void {
    if (deltaY === 0) return;
    const center = this.selectionCenter();
    if (center === null) return;
    const { zLevel, factor } = powersOfTwo ? { zLevel: deltaY < 0 ? 1 : -1, factor: 1 } : normalizeZoom(0, wheelZoomFactor(deltaY));
    this.changeSelectedInRun("crane", (item) => withTransform(item, scaledAround(transformOf(item), center, zLevel, factor)));
  }

  /**
   * The scale key (`S`) was pressed or released: while it is held, the wheel changes the scale of the selection, and
   * so does the pointer with the primary button. Tapped with the drawing key held or during a stroke, it makes the
   * wheel change the brush for this stroke only.
   */
  setCraneKeyHeld(held: boolean): void {
    if (this.craneKeyHeld && !held && this.isDrawingMode) this.elasticFrom ??= this._brushWidth;
    this.craneKeyHeld = held;
    if (!held && this.run?.kind === "crane") this.run = null;
  }

  /** The primary button was pressed with the turning key: the pointer will turn the selection around the pivot, or the center of its frame. */
  private startTurningSelection(): void {
    const center = this.pivotOrCenter();
    if (center === null) return;
    this.turningSelection = { center, before: this.finished, selected: [...this._selection], part: this._part, swept: 0, done: 0 };
  }

  /** The primary button was pressed at `p` with the scale key: the pointer will scale the selection around the center of its frame. */
  private startScalingSelection(p: ScreenPoint): void {
    const center = this.pivotOrCenter();
    if (center === null) return;
    const seen = worldToScreen(this._camera, this._viewport, center);
    this.scalingSelection = {
      center,
      before: this.finished,
      selected: [...this._selection],
      part: this._part,
      from: Math.hypot(p.x - seen.x, p.y - seen.y),
      done: { zLevel: 0, factor: 1 },
    };
  }

  /**
   * The selection, scaled as far as the pointer has gone from its center since the press: twice as far, twice as
   * large; with `powersOfTwo`, the closest power of 2. Too close to the center, the pointer changes nothing.
   */
  private scaleSelectionByPointer(p: ScreenPoint, powersOfTwo: boolean): void {
    const scaling = this.scalingSelection;
    if (scaling === null) return;
    const seen = worldToScreen(this._camera, this._viewport, scaling.center);
    const distance = Math.hypot(p.x - seen.x, p.y - seen.y);
    if (distance < TURN_DEAD_ZONE_PIXELS) return;
    const ratio = distance / scaling.from;
    const done = powersOfTwo ? { zLevel: Math.round(Math.log2(ratio)), factor: 1 } : normalizeZoom(0, ratio);
    if (done.zLevel === scaling.done.zLevel && done.factor === scaling.done.factor) return;
    scaling.done = done;
    // from the objects as they were, so that nothing adds up
    const { items, reselect } = this.changed(scaling.before, scaling.selected, scaling.part, (item) =>
      withTransform(item, scaledAround(transformOf(item), scaling.center, done.zLevel, done.factor)),
    );
    this.setItems(items);
    reselect();
  }

  /** The mirror made by the last press on a double arrow of the mirror key, once: `null` afterwards, or without one. */
  takeMirror(): "leftRight" | "topBottom" | null {
    const mirrored = this.mirrored;
    this.mirrored = null;
    return mirrored;
  }

  /** Which double arrow of the mirror key is at `p`, if it is shown: `leftRight` on the right or left side, `topBottom` above or below. */
  private mirrorHandleAt(p: ScreenPoint): "leftRight" | "topBottom" | null {
    const handles = this.handles;
    if (handles?.kind !== "mirror") return null;
    const index = handles.at.findIndex((at) => Math.hypot(p.x - at.x, p.y - at.y) <= MIRROR_HANDLE_REACH);
    return index < 0 ? null : index % 2 === 0 ? "leftRight" : "topBottom";
  }

  /**
   * Mirrors the selection around the center of its frame, across the frame's own axes: from left to right, or from
   * top to bottom, as the frame stands. One action.
   */
  private mirrorSelectionAlongFrame(direction: "leftRight" | "topBottom"): void {
    const frame = this.shapeOfSelection().frame;
    const center = this.pivotOrCenter();
    if (frame === null || center === null) return;
    // the sides of the frame follow axes turned by `-angle` (see `OrientedRectangle`)
    const line = -frame.angle + (direction === "leftRight" ? 90 : 0);
    this.changeSelected((item) => withTransform(item, mirroredAcross(transformOf(item), center, line)));
  }

  /** As `turnByPointer`, around the center of the selection's frame; with `steps`, by steps of the angle turned. */
  private turnSelectionByPointer(p: ScreenPoint, steps: boolean): void {
    const turning = this.turningSelection;
    if (turning === null) return;
    const center = worldToScreen(this._camera, this._viewport, turning.center);
    const from = { x: this.last.x - center.x, y: this.last.y - center.y };
    const to = { x: p.x - center.x, y: p.y - center.y };
    if (Math.hypot(from.x, from.y) < TURN_DEAD_ZONE_PIXELS || Math.hypot(to.x, to.y) < TURN_DEAD_ZONE_PIXELS) return;
    turning.swept += shortestAngle(((Math.atan2(to.y, to.x) - Math.atan2(from.y, from.x)) * 180) / Math.PI);
    const done = steps ? Math.round(turning.swept / TURN_STEP_DEGREES) * TURN_STEP_DEGREES : turning.swept;
    if (done === turning.done) return;
    turning.done = done;
    // from the objects as they were, so that nothing adds up
    const { items, reselect } = this.changed(turning.before, turning.selected, turning.part, (item) =>
      turnedItem(item, turning.center, this.worldTurn(done)),
    );
    this.setItems(items);
    reselect();
  }

  /**
   * Selects `items`. Another selection puts the pivot back at the center of the frame; the same one, changed by a
   * gesture or put back by Escape, keeps it (`samePivot`).
   */
  private select(items: Iterable<Item>, samePivot = false): void {
    this._selection = new Set(items);
    this._part = null;
    if (!samePivot) this.pivot = null;
  }

  private selectPart(root: Item, path: readonly number[], samePivot = false): void {
    this.select([root], samePivot);
    this._part = partOf(root, path);
  }

  /** Selects the object `root` or, from level 1 on, the part that far along `path`. */
  private selectLevel(root: Item, path: readonly number[], level: number): void {
    if (level === 0) this.select([root]);
    else this.selectPart(root, path.slice(0, level));
  }

  private report(): SelectionReport {
    let notVisible = 0;
    for (const item of this._selection) {
      if (selectDrawableSections(placedSections(item), this._camera, this._viewport).length === 0) notVisible += 1;
    }
    return { count: this._selection.size, notVisible };
  }

  /**
   * The drawing key (`²`) was pressed or released. Releasing it ends the hold: the strokes drawn during it become
   * one object, unless a stroke is still being drawn, in which case the hold ends with that stroke.
   */
  setDrawKeyHeld(held: boolean): void {
    this.drawKeyHeld = held;
    if (!held) this.filling = false;
    if (held) {
      this.hold ??= { count: 0 };
    } else if (!this.isDrawing) {
      this.endHold();
      this.endElastic();
    }
  }

  /** Makes one object of the strokes of the hold, with one action to undo instead of one per stroke. */
  private endHold(): void {
    const count = this.hold?.count ?? 0;
    this.hold = null;
    if (count < 2) return; // nothing to group: no stroke, or a single one that stays a stroke
    const before = this.history[this.history.length - count] as readonly Item[];
    const group: Item = { items: this.finished.slice(-count) };
    this.history.length -= count;
    this.history.push(before);
    this.setItems([...this.finished.slice(0, -count), group]);
  }

  /** Another action comes in the middle of a hold: the strokes drawn so far make their object, and a new hold begins. */
  private interruptHold(): void {
    if (this.hold === null) return;
    this.endHold();
    if (this.drawKeyHeld) this.hold = { count: 0 };
  }

  /**
   * The wheel. In drawing mode, with the width key held or after a tap on the scale key, it changes the brush. With
   * the scale key held, out of drawing mode, it changes the scale of the selection, and nothing else. Otherwise it
   * zooms around `p`, and what is held stays as it looks on the screen; with Shift, the scale of what is held stays a
   * whole power of 2 away from what it was at the press: the closest to the zoom made. With Shift and nothing held,
   * the view zooms by exactly 2 a notch: a notch in and a notch out come back to exactly the same view.
   */
  wheel(p: ScreenPoint, deltaY: number, modifiers: Modifiers = {}, time = performance.now()): void {
    if (this.filling) {
      // the fill tools, one after the other, or the tolerances of the bucket: the view does not zoom
      if (deltaY !== 0 && this.widthKeyHeld) this.setBucketGap(this._bucketGap + (deltaY > 0 ? 1 : -1));
      else if (deltaY !== 0 && this.inkKeysHeld.has("color")) this.setBucketColour(this._bucketColour + (deltaY > 0 ? 1 : -1) * BUCKET_COLOUR_STEP);
      else if (deltaY !== 0) {
        const index = FILL_TOOLS.indexOf(this._fillTool) + (deltaY > 0 ? 1 : -1);
        this._fillTool = FILL_TOOLS[(index + FILL_TOOLS.length) % FILL_TOOLS.length] as FillTool;
      }
      return;
    }
    const inkKey = INK_KEYS.find((key) => this.inkKeysHeld.has(key));
    if (inkKey !== undefined) {
      if (deltaY !== 0) this.inkWheel(inkKey, deltaY > 0 ? 1 : -1);
      return;
    }
    if (this.isDrawingMode && (this.widthKeyHeld || this.elasticFrom !== null)) {
      if (deltaY !== 0) {
        // as if the view had zoomed: zooming out makes the brush larger on the drawing
        this.setBrushWidth(this._brushWidth / wheelZoomFactor(deltaY));
        this.startGlide();
      }
      return;
    }
    if (this.craneKeyHeld && !this.isDrawingMode) {
      this.craneSelection(deltaY, modifiers.shift === true);
      return;
    }
    const ratio = modifiers.shift === true && this.grab === null && deltaY !== 0 ? (deltaY < 0 ? 2 : 0.5) : wheelZoomFactor(deltaY);
    if (ratio === 1) return; // a sideways scroll: nothing to zoom
    if (this._zoomMode === "animated") this.animateZoom(p, ratio, modifiers.shift === true, time);
    else this.zoomView(p, ratio, modifiers.shift === true);
  }

  /** How the wheel zooms the view. */
  get zoomMode(): ZoomMode {
    return this._zoomMode;
  }

  /** Changes how the wheel zooms the view; a glide under way ends where it was going. */
  setZoomMode(mode: ZoomMode): void {
    this.finishZoom();
    this._zoomMode = mode;
  }

  /** The view is gliding to the zoom of the notches: the page must draw again at the next frame. */
  get isZoomAnimating(): boolean {
    return this.zoomAnimation !== null;
  }

  /**
   * A notch of the wheel, when the zoom is animated: the view will glide, from where it is now, to where the notches
   * so far would have put it at once. Notches during a glide add up.
   */
  private animateZoom(p: ScreenPoint, ratio: number, shift: boolean, time: number): void {
    const glide = this.zoomAnimation;
    // where the glide under way was going; when something else moved the view since, the view as it is now with the
    // rest of that glide's zoom
    const from =
      glide === null
        ? this._camera
        : glide.exact && glide.last === this._camera
          ? glide.target
          : zoomAt(this._camera, this._viewport, glide.anchor, glide.ratio ** (1 - glide.applied));
    const target = zoomAt(from, this._viewport, p, ratio);
    const total = 2 ** (log2Scale(target) - log2Scale(this._camera));
    // the point of the screen that stays where it is, for the view to go from here to the target by one zoom
    const middle = { x: this._viewport.width / 2, y: this._viewport.height / 2 };
    const seen = worldToScreen(this._camera, this._viewport, target.center);
    const anchor = { x: middle.x + (seen.x - middle.x) / (1 - 1 / total), y: middle.y + (seen.y - middle.y) / (1 - 1 / total) };
    if (!(Number.isFinite(anchor.x) && Number.isFinite(anchor.y))) {
      this.zoomAnimation = null;
      this.zoomView(p, total, shift);
      return;
    }
    this.zoomAnimation = { target, anchor, ratio: total, start: time, shift, applied: 0, last: this._camera, exact: true };
  }

  /**
   * Moves a glide of the view on to `time`: eased, it ends after `ZOOM_ANIMATION_MS`, exactly where the notches would
   * have put the view at once. Returns whether it goes on.
   */
  tick(time: number): boolean {
    const glide = this.zoomAnimation;
    if (glide === null) return false;
    if (glide.last !== this._camera) glide.exact = false; // something else moved the view: no jump at the end
    const t = Math.min(1, Math.max(0, (time - glide.start) / ZOOM_ANIMATION_MS));
    const eased = 1 - (1 - t) ** 3;
    const step = glide.ratio ** (eased - glide.applied);
    glide.applied = eased;
    if (step !== 1) this.zoomView(glide.anchor, step, glide.shift);
    if (t < 1) {
      glide.last = this._camera;
      return true;
    }
    this.zoomAnimation = null;
    if (glide.exact) {
      this._camera = glide.target; // exactly, whatever the floats of the steps
      this.viewChanged();
    }
    return false;
  }

  /** Ends a glide of the view at once, where it was going. */
  private finishZoom(): void {
    if (this.zoomAnimation !== null) this.tick(Infinity);
  }

  /** Zooms the view around `p` by `ratio`; what is drawn or held follows (see `wheel`). */
  private zoomView(p: ScreenPoint, ratio: number, shift: boolean): void {
    this._camera = zoomAt(this._camera, this._viewport, p, ratio);
    if (this.recorder) {
      this.rope.zoomed(p, ratio); // the end of the stroke stays on the drawing, and looks larger or smaller on the screen
      this.inkWidth *= ratio;
      this.startGlide();
    }
    const grab = this.grab;
    if (grab === null) return;
    grab.levels = null;
    if (shift) {
      const { zLevel, factor } = this._camera;
      const levels = Math.round(log2Scale(this._camera) - log2Scale(grab.camera));
      grab.levels = levels;
      grab.sizeOnScreen = 2 ** (zLevel - grab.camera.zLevel - levels) * (factor / grab.camera.factor);
    }
    this.viewChanged();
  }

  /**
   * The turning key (`R`) was pressed or released: while it is held, the pointer turns the view when nothing is
   * selected, or while what is held is carried; otherwise the primary button turns the selection, and the view stays.
   */
  setTurnKeyHeld(held: boolean): void {
    const angle = this._camera.angle;
    this.turning = held ? { start: angle, swept: 0, at: angle } : null;
  }

  /** The turning key is held with nothing selected, or while what is held is carried: the pointer turns the view. */
  get isTurningView(): boolean {
    return this.turning !== null && this.turnsView;
  }

  /** Whether the pointer would turn the view with the turning key: nothing is selected, or what is held is carried. */
  private get turnsView(): boolean {
    return this._selection.size === 0 || this.grab !== null;
  }

  /** Turns the view by `degrees`, clockwise, around the middle of the screen. A quarter turn is exact. */
  turnView(degrees: number): void {
    const middle = { x: this._viewport.width / 2, y: this._viewport.height / 2 };
    if (degrees === 0) return;
    this._camera = rotateAt(this._camera, this._viewport, middle, degrees);
    if (this.recorder) this.rope.rotated(middle, degrees); // the end of the stroke stays on the drawing
    this.viewChanged();
  }

  /** Turns the view back straight, its top at the top, the shortest way. Its mirror stays. */
  straightenView(): void {
    this.turnView(shortestAngle(uprightAngle(this._camera.mirror) - this._camera.angle));
  }

  /**
   * The mirror key (`F`) was pressed or released: while it is held, the stroke being drawn is paused. Pressed while
   * the drawing key is held and no stroke is open (`².F`), it is the fill until either key is released.
   */
  setMirrorKeyHeld(held: boolean): void {
    this.mirrorKeyHeld = held;
    this.filling = held && this.drawKeyHeld && !this.isDrawing;
  }

  /** Mirrors the view around the middle of the screen: from left to right or from top to bottom, as seen. */
  mirrorView(direction: "leftRight" | "topBottom"): void {
    this.mirrorViewAcross(direction === "leftRight" ? 90 : 0);
  }

  /** Puts the view back the right way and straight: no mirror, 0°. */
  uprightView(): void {
    // `R(a) · M` on the screen: the mirror across the line at a/2 of the screen leaves `R(a − a)`, exactly
    if (this._camera.mirror) this.mirrorViewAcross(this._camera.angle / 2);
    else this.straightenView();
  }

  /** Mirrors the view across the line of the screen through its middle at `lineAngle` degrees (see `mirrorAt`). */
  private mirrorViewAcross(lineAngle: number): void {
    const middle = { x: this._viewport.width / 2, y: this._viewport.height / 2 };
    this._camera = mirrorAt(this._camera, this._viewport, middle, lineAngle);
    if (this.recorder) this.rope.mirrored(middle, lineAngle); // the end of the stroke stays on the drawing
    this.viewChanged();
  }

  /**
   * The pointer moved to `p` with the turning key held: the view turns by the angle it swept around the middle of
   * the screen, or to the nearest step with `steps`. The angle swept is added up, so that slow moves still reach
   * the next step.
   */
  private turnByPointer(p: ScreenPoint, steps: boolean): void {
    const turning = this.turning;
    if (turning === null) return;
    if (turning.at !== this._camera.angle) {
      // the view was turned some other way since (a quarter turn, a reset...): start again from there
      turning.start = this._camera.angle;
      turning.swept = 0;
    }
    const middle = { x: this._viewport.width / 2, y: this._viewport.height / 2 };
    const from = { x: this.last.x - middle.x, y: this.last.y - middle.y };
    const to = { x: p.x - middle.x, y: p.y - middle.y };
    if (Math.hypot(from.x, from.y) >= TURN_DEAD_ZONE_PIXELS && Math.hypot(to.x, to.y) >= TURN_DEAD_ZONE_PIXELS) {
      turning.swept += shortestAngle(((Math.atan2(to.y, to.x) - Math.atan2(from.y, from.x)) * 180) / Math.PI);
      const wanted = turning.start + turning.swept;
      const target = steps ? Math.round(wanted / TURN_STEP_DEGREES) * TURN_STEP_DEGREES : wanted;
      this.turnView(shortestAngle(target - this._camera.angle));
    }
    turning.at = this._camera.angle;
  }

  /** While Space is held, the primary button moves the view instead of drawing. */
  setSpaceHeld(held: boolean): void {
    this.spaceHeld = held;
  }

  resize(viewport: Viewport): void {
    // the centre of the view stays at the middle of the screen, so the drawing shifts by half the change
    const dx = (viewport.width - this._viewport.width) / 2;
    const dy = (viewport.height - this._viewport.height) / 2;
    this._viewport = viewport;
    if (this.recorder) this.rope.shifted(dx, dy);
  }

  /**
   * Puts back a saved drawing when the page opens, with nothing to undo. Objects drawn before it came back are
   * kept, after its own: nothing is lost if it comes late. Its view is shown, unless a stroke is being drawn.
   */
  restore(drawing: Drawing): void {
    this.interruptHold();
    this.setItems([...drawing.items, ...this.finished]);
    this.history.length = 0;
    if (!this.isDrawing) {
      this._camera = drawing.view;
      this.zoomAnimation = null;
    }
    this._background = drawing.background ?? DEFAULT_BACKGROUND;
    this.pageTint = tintOf(this._background);
  }

  /**
   * Adds the objects of a drawing where they were drawn, and shows its view. `undo` removes them all at once
   * (and leaves the view). Returns `false`, doing nothing, while a stroke is being drawn.
   */
  addDrawing(drawing: Drawing): boolean {
    if (this.isBusy) return false;
    this.interruptHold();
    if (drawing.items.length > 0) {
      this.commit([...this.finished, ...drawing.items]);
      this.select(drawing.items); // ready to be placed
    }
    this._camera = drawing.view;
    this.zoomAnimation = null;
    return true;
  }

  /** Removes every object; `undo` brings them all back. Returns `false`, doing nothing, while a stroke is being drawn. */
  clear(): boolean {
    if (this.isBusy) return false;
    this.interruptHold();
    if (this.finished.length > 0) this.commit([]);
    return true;
  }

  /**
   * Undoes the last action: a stroke, an added drawing, a clear, a deletion, a grouping or an ungrouping. While
   * the drawing key is held, that is the last stroke; afterwards, the whole object drawn during the hold. The
   * view stays where it is, and the selection keeps only the objects still there. Does nothing while drawing.
   */
  undo(): void {
    if (this.isBusy) return;
    const previous = this.history.pop();
    if (previous === undefined) return;
    this.setItems(previous);
    if (this.hold && this.hold.count > 0) this.hold.count -= 1;
  }

  private commit(items: readonly Item[]): void {
    this.history.push(this.finished);
    this.setItems(items);
  }

  /** Replaces the objects of the drawing; the selection keeps only the objects still there. */
  private setItems(items: readonly Item[]): void {
    this.finished = items;
    if (this._selection.size === 0) return;
    const present = new Set(items);
    const kept = [...this._selection].filter((item) => present.has(item));
    // not another selection: what a gesture replaced is selected again just after, with the same pivot
    if (kept.length < this._selection.size) this.select(kept, true);
  }

  /** Goes back to the starting view: the world origin at the middle of the screen, at the starting zoom. */
  resetView(): void {
    this._camera = createCamera();
    this.zoomAnimation = null;
    this.viewChanged();
  }
}
