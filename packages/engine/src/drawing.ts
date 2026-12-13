import { type Camera, type Point, createCamera } from "./camera";
import { dyadicFromString, dyadicToString } from "./dyadic";
import { type LocalPoint, STROKE_FORMAT, type Section, type Stroke, type StrokeJSON, strokeFromJSON, strokeToJSON } from "./stroke";
import { type Transform, createTransform } from "./transform";

export const DRAWING_FORMAT = "eurekanvas/drawing";
export const DRAWING_FORMAT_VERSION = 5;

/** Objects handled as one: a group has at least one object, and groups can be nested. */
export interface Group {
  readonly items: readonly Item[];
  /** Where the group puts its objects (see `Transform`); without one, they stay where they are. */
  readonly transform?: Transform;
}

/** How a stroke is drawn: its colour, `#rrggbb` in lowercase or `transparent`, and its opacity, from 0 to 1. */
export interface Ink {
  readonly color: string;
  readonly opacity: number;
}

/** The ink of a stroke that does not say: black, fully opaque. */
export const DEFAULT_INK: Ink = { color: "#000000", opacity: 1 };

/** The colour of the page when a drawing does not say. */
export const DEFAULT_BACKGROUND = "#ffffff";

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Whether a value is a colour of a page: `#rrggbb`, in either case. */
export function isPageColor(value: unknown): value is string {
  return typeof value === "string" && HEX_COLOR.test(value);
}

/** Whether a value is a colour of ink: a colour of a page, or `transparent`. */
export function isInkColor(value: unknown): value is string {
  return value === "transparent" || isPageColor(value);
}

/** Whether a value is an opacity: a number from 0 to 1. */
export function isOpacity(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= 1;
}

/**
 * A stroke as an object of a drawing: it keeps the coordinates it was drawn with, its transform places it, and its
 * ink says how it is drawn (`DEFAULT_INK` without one). When the ink changes along the stroke, `inks` gives the ink of
 * each point of each section, and `ink` is the one of its first point. `fill`, when there is one, is the ink of its
 * inside: its line closed by a segment from its last point to its first, inside by the even-odd rule.
 */
export type PlacedStroke = Stroke & {
  readonly transform?: Transform;
  readonly ink?: Ink;
  readonly inks?: readonly (readonly Ink[])[];
  readonly fill?: Ink;
};

/** The ink of a stroke; of its first point when the ink changes along it. */
export function inkOf(stroke: PlacedStroke): Ink {
  return stroke.ink ?? DEFAULT_INK;
}

export function sameInk(a: Ink, b: Ink): boolean {
  return a.color === b.color && a.opacity === b.opacity;
}

/** The same stroke with its inside filled with `fill`; without a fill when it is `undefined`. */
export function withFill(stroke: PlacedStroke, fill: Ink | undefined): PlacedStroke {
  const { fill: _, ...unfilled } = stroke;
  return fill === undefined ? unfilled : { ...unfilled, fill };
}

/** The same stroke with one ink all along. */
export function withInk(stroke: PlacedStroke, ink: Ink): PlacedStroke {
  const { inks: _, ...uniform } = stroke;
  return { ...uniform, ink };
}

/**
 * The same stroke with an ink at each point of each section (given in the same order as the points); with a single
 * ink when they are all the same.
 */
export function withPointInks(stroke: PlacedStroke, inks: readonly (readonly Ink[])[]): PlacedStroke {
  const first = inks[0]?.[0] ?? inkOf(stroke);
  const varies = inks.some((section) => section.some((ink) => !sameInk(ink, first)));
  return varies ? { ...withInk(stroke, first), inks } : withInk(stroke, first);
}

function channels(color: string): [number, number, number] {
  const value = Number.parseInt(color.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/**
 * The ink between `a` (at `t` = 0) and `b` (at `t` = 1), mixed directly: its red, its green, its blue and its opacity
 * each go in a straight line. A transparent end has the colour of the other one, with no opacity.
 */
export function mixInks(a: Ink, b: Ink, t: number): Ink {
  if (t <= 0) return a;
  if (t >= 1) return b;
  if (a.color === "transparent" && b.color === "transparent") return a;
  const [from, fromOpacity] = a.color === "transparent" ? [b.color, 0] : [a.color, a.opacity];
  const [to, toOpacity] = b.color === "transparent" ? [a.color, 0] : [b.color, b.opacity];
  const [p, q] = [channels(from), channels(to)];
  const hex = p.map((channel, i) => Math.round(channel + ((q[i] as number) - channel) * t).toString(16).padStart(2, "0")).join("");
  return { color: `#${hex}`, opacity: fromOpacity + (toOpacity - fromOpacity) * t };
}

/** A point of the contour of an area: an offset from its anchor, in its local units. */
export interface AreaPoint {
  readonly x: number;
  readonly y: number;
}

/**
 * A contour of an area measured from its own anchor, at its own level, instead of those of its area; and placed by
 * its own transform after that of its area, when it has one (a hole at the line of a stroke in a turned group, see
 * `InkCopy`).
 */
export interface PlacedContour {
  readonly anchor: Point;
  /** Integer. */
  readonly zLevel: number;
  /** At least 3 points, finite. */
  readonly points: readonly AreaPoint[];
  readonly transform?: Transform;
}

/** A contour of an area: its points, from the anchor of its area at its level, or from its own (`PlacedContour`). */
export type AreaContour = readonly AreaPoint[] | PlacedContour;

/**
 * A copy of a piece of the ink of a stroke, carried by an area: the area does not paint under it (`add` absent), or
 * paints only under the copies that add (`add`), so that its edge is exactly the edge of that ink, at any depth. Its
 * section is a run of points of a section of the stroke, as they are, from the same anchor at the same level (so its
 * first point is not at its anchor); drawn from the same numbers, the copy covers exactly what the stroke covers.
 */
export interface InkCopy {
  readonly section: Section;
  /** The ink of each point, when the ink of the stroke changes along it: it decides how its ink is cut into pieces. */
  readonly inks?: readonly Ink[];
  /** The area is only where a copy that adds is (and in its contours), instead of not where this one is. */
  readonly add?: true;
  /** Where the copy is put, inside the area: where the stroke was put, when it was not put as the area is. */
  readonly transform?: Transform;
}

/**
 * An area: a zone filled with one ink, without a line (what the bucket makes). Its contours are closed polygons, each
 * closed from its last point to its first; a point is inside when a ray from it crosses them an odd number of times
 * (even-odd), so a contour inside another makes a hole. Like a section, its points are small floats from an exact
 * anchor, in local units of `2^-zLevel` world units; its transform places it. Its copies of ink (`InkCopy`) take the
 * ink of its borders away from it.
 */
export interface Area {
  readonly anchor: Point;
  /** Integer. */
  readonly zLevel: number;
  /** At least one contour, each of at least 3 points, finite. */
  readonly contours: readonly AreaContour[];
  readonly fill: Ink;
  /** Never empty when present. */
  readonly copies?: readonly InkCopy[];
  readonly transform?: Transform;
}

/** The points of a contour, and where they are measured from. */
export function contourPlace(area: Area, contour: AreaContour): PlacedContour {
  return "points" in contour ? contour : { anchor: area.anchor, zLevel: area.zLevel, points: contour };
}

/** An object of a drawing: a stroke, an area, or a group of objects. */
export type Item = PlacedStroke | Area | Group;

export function isGroup(item: Item): item is Group {
  return "items" in item;
}

export function isArea(item: Item): item is Area {
  return "contours" in item;
}

/** The same area with another ink. */
export function withAreaFill(area: Area, fill: Ink): Area {
  return { ...area, fill };
}

/** The same object with another transform; `undefined` leaves it where it was drawn. */
export function withTransform<T extends Item>(item: T, transform: Transform | undefined): T {
  return { ...item, transform };
}

/** The strokes of an object, in drawing order (an area has none). */
export function itemStrokes(item: Item): Stroke[] {
  return isGroup(item) ? item.items.flatMap(itemStrokes) : isArea(item) ? [] : [item];
}

/** A whole drawing: its objects, in drawing order, the view it was saved with, and the colour of its page. */
export interface Drawing {
  readonly items: readonly Item[];
  readonly view: Camera;
  /** `#rrggbb` in lowercase; `DEFAULT_BACKGROUND` without one. */
  readonly background?: string;
}

/** The plain-data form of a transform: exact points as text, as in a stroke. */
export interface TransformJSON {
  readonly origin: { readonly x: string; readonly y: string };
  readonly position: { readonly x: string; readonly y: string };
  readonly zLevel: number;
  readonly factor: number;
  readonly angle: number;
  readonly mirror: boolean;
}

/** Where the ink of a stroke changes: `[section, point, color, opacity]`, from that point on. */
export type InkChangeJSON = readonly [number, number, string, number];

/** A contour of an area: its points `[x, y]`, or the same with its own anchor and level. */
export type AreaContourJSON =
  | readonly (readonly [number, number])[]
  | {
      readonly anchor: { readonly x: string; readonly y: string };
      readonly zLevel: number;
      readonly points: readonly (readonly [number, number])[];
      readonly transform?: TransformJSON;
    };

/** A copy of ink carried by an area (`InkCopy`): where its ink changes is `[point, color, opacity]`, from that point on. */
export interface InkCopyJSON {
  readonly anchor: { readonly x: string; readonly y: string };
  readonly zLevel: number;
  /** Each point is `[x, y, width]`. */
  readonly points: readonly (readonly [number, number, number])[];
  readonly inks?: readonly (readonly [number, string, number])[];
  readonly add?: true;
  readonly transform?: TransformJSON;
}

/**
 * The plain-data form of an object: a stroke document with its ink (and where it changes along the stroke), an area,
 * or a group, any of them with an optional transform.
 */
export type ItemJSON = (
  | (StrokeJSON & {
      readonly color?: string;
      readonly opacity?: number;
      readonly inks?: readonly InkChangeJSON[];
      readonly fill?: { readonly color: string; readonly opacity: number };
    })
  | {
      readonly area: {
        readonly anchor: { readonly x: string; readonly y: string };
        readonly zLevel: number;
        readonly contours: readonly AreaContourJSON[];
        readonly copies?: readonly InkCopyJSON[];
      };
      readonly fill: { readonly color: string; readonly opacity: number };
    }
  | { readonly group: readonly ItemJSON[] }
) & {
  readonly transform?: TransformJSON;
};

/** The plain-data form of a drawing, ready for `JSON.stringify`. Specified in docs/drawing-format.md. */
export interface DrawingJSON {
  readonly format: typeof DRAWING_FORMAT;
  readonly version: typeof DRAWING_FORMAT_VERSION;
  readonly view: {
    readonly center: { readonly x: string; readonly y: string };
    readonly zLevel: number;
    readonly factor: number;
    /** Degrees in [0, 360). Optional when read: 0 by default. */
    readonly angle: number;
    /** Optional when read: `false` by default. */
    readonly mirror: boolean;
  };
  readonly items: readonly ItemJSON[];
  /** Optional when read: white by default. */
  readonly background?: string;
}

function pointToJSON(p: Point): { x: string; y: string } {
  return { x: dyadicToString(p.x), y: dyadicToString(p.y) };
}

function transformToJSON(t: Transform): TransformJSON {
  const { zLevel, factor, angle, mirror } = t;
  return { origin: pointToJSON(t.origin), position: pointToJSON(t.position), zLevel, factor, angle, mirror };
}

const pairs = (points: readonly AreaPoint[]): (readonly [number, number])[] => points.map((p): readonly [number, number] => [p.x, p.y]);

function copyToJSON(copy: InkCopy): InkCopyJSON {
  const { section, inks, add, transform } = copy;
  let json: InkCopyJSON = {
    anchor: pointToJSON(section.anchor),
    zLevel: section.zLevel,
    points: section.points.map((p): readonly [number, number, number] => [p.x, p.y, p.width]),
  };
  if (inks !== undefined) {
    const changes: (readonly [number, string, number])[] = [];
    inks.forEach((ink, p) => {
      if (p === 0 || !sameInk(ink, inks[p - 1] as Ink)) changes.push([p, ink.color, ink.opacity]);
    });
    json = { ...json, inks: changes };
  }
  if (add === true) json = { ...json, add };
  return transform === undefined ? json : { ...json, transform: transformToJSON(transform) };
}

function itemToJSON(item: Item): ItemJSON {
  let json: ItemJSON;
  if (isGroup(item)) {
    json = { group: item.items.map(itemToJSON) };
  } else if (isArea(item)) {
    const contours = item.contours.map((contour): AreaContourJSON =>
      "points" in contour
        ? {
            anchor: pointToJSON(contour.anchor),
            zLevel: contour.zLevel,
            points: pairs(contour.points),
            ...(contour.transform && { transform: transformToJSON(contour.transform) }),
          }
        : pairs(contour),
    );
    const copies = item.copies === undefined ? {} : { copies: item.copies.map(copyToJSON) };
    json = {
      area: { anchor: pointToJSON(item.anchor), zLevel: item.zLevel, contours, ...copies },
      fill: { color: item.fill.color, opacity: item.fill.opacity },
    };
  } else {
    const ink = item.ink;
    json = ink === undefined ? strokeToJSON(item) : { ...strokeToJSON(item), color: ink.color, opacity: ink.opacity };
    if (item.inks !== undefined) {
      const changes: InkChangeJSON[] = [];
      let previous = inkOf(item);
      item.inks.forEach((section, s) =>
        section.forEach((each, p) => {
          if (!sameInk(each, previous)) changes.push([s, p, each.color, each.opacity]);
          previous = each;
        }),
      );
      json = { ...json, inks: changes };
    }
    if (item.fill !== undefined) json = { ...json, fill: { color: item.fill.color, opacity: item.fill.opacity } };
  }
  return item.transform === undefined ? json : { ...json, transform: transformToJSON(item.transform) };
}

export function drawingToJSON(drawing: Drawing): DrawingJSON {
  const { center, zLevel, factor, angle, mirror } = drawing.view;
  const json: DrawingJSON = {
    format: DRAWING_FORMAT,
    version: DRAWING_FORMAT_VERSION,
    view: { center: { x: dyadicToString(center.x), y: dyadicToString(center.y) }, zLevel, factor, angle, mirror },
    items: drawing.items.map(itemToJSON),
  };
  return drawing.background === undefined ? json : { ...json, background: drawing.background };
}

function fail(message: string): never {
  throw new SyntaxError(`invalid drawing: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStroke(raw: unknown, name: string): PlacedStroke {
  let stroke: Stroke;
  try {
    stroke = strokeFromJSON(raw);
  } catch (error) {
    return fail(`${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const fill = isRecord(raw) && raw["fill"] !== undefined ? readFill(raw["fill"], name) : undefined;
  return withFill(readInks(stroke, raw, name), fill);
}

/** The ink of the inside of a stroke: `{ "color": "#rrggbb" or "transparent", "opacity": 0 to 1 }`. */
function readFill(raw: unknown, name: string): Ink {
  if (!isRecord(raw)) fail(`the fill of ${name} must be an object`);
  const { color, opacity } = raw;
  if (!isInkColor(color)) fail(`the fill of ${name} needs a color "#rrggbb" or "transparent"`);
  if (!isOpacity(opacity)) fail(`the fill of ${name} needs an opacity from 0 to 1`);
  return { color: color.toLowerCase(), opacity };
}

/** The ink of a stroke read from its plain-data form, and where it changes along it. */
function readInks(stroke: Stroke, raw: unknown, name: string): PlacedStroke {
  if (!isRecord(raw) || (raw["color"] === undefined && raw["opacity"] === undefined && raw["inks"] === undefined)) return stroke;
  const color = raw["color"] ?? DEFAULT_INK.color;
  const opacity = raw["opacity"] ?? DEFAULT_INK.opacity;
  if (!isInkColor(color)) fail(`the color of ${name} must be "#rrggbb" or "transparent"`);
  if (!isOpacity(opacity)) fail(`the opacity of ${name} must be a number from 0 to 1`);
  const ink = { color: color.toLowerCase(), opacity };
  const rawChanges = raw["inks"];
  if (rawChanges === undefined) return withInk(stroke, ink);
  if (!Array.isArray(rawChanges)) fail(`the inks of ${name} must be an array`);
  // each change: [section, point, color, opacity], after the one before along the stroke
  let [lastSection, lastPoint] = [0, 0];
  const changes = (rawChanges as unknown[]).map((change, k) => {
    const where = `change ${k} of the inks of ${name}`;
    if (!Array.isArray(change) || change.length !== 4) fail(`${where} must be [section, point, color, opacity]`);
    const [section, point, changeColor, changeOpacity] = change as unknown[];
    if (!Number.isInteger(section) || !Number.isInteger(point)) fail(`${where} needs whole numbers for its section and its point`);
    const [s, p] = [section as number, point as number];
    // after the one before (or the first point, whose ink is the one of the stroke): never before the stroke
    if (s < lastSection || (s === lastSection && p <= lastPoint)) fail(`${where} must come after the one before, along the stroke`);
    if (p >= (stroke.sections[s]?.points.length ?? 0)) fail(`${where} is not a point of the stroke`); // a section that is not there has no point
    [lastSection, lastPoint] = [s, p];
    if (!isInkColor(changeColor)) fail(`${where} needs a color "#rrggbb" or "transparent"`);
    if (!isOpacity(changeOpacity)) fail(`${where} needs an opacity from 0 to 1`);
    return { s, p, ink: { color: changeColor.toLowerCase(), opacity: changeOpacity } };
  });
  let current = ink;
  let next = 0;
  const inks = stroke.sections.map((section, s) =>
    section.points.map((_, p) => {
      const change = changes[next];
      if (change !== undefined && change.s === s && change.p === p) {
        current = change.ink;
        next += 1;
      }
      return current;
    }),
  );
  return withPointInks(withInk(stroke, ink), inks);
}

function readLevel(raw: unknown, name: string): number {
  if (typeof raw !== "number" || !Number.isInteger(raw)) fail(`${name} needs an integer zLevel`);
  return raw;
}

/** The points of a contour: at least 3, each `[x, y]`, finite. */
function readContourPoints(raw: unknown, name: string): AreaPoint[] {
  if (!Array.isArray(raw) || raw.length < 3) fail(`${name} needs at least 3 points`);
  return (raw as unknown[]).map((point, p) => {
    if (!Array.isArray(point) || point.length !== 2 || !point.every((value) => typeof value === "number" && Number.isFinite(value))) {
      fail(`point ${p} of ${name} must be [x, y], finite numbers`);
    }
    return { x: point[0] as number, y: point[1] as number };
  });
}

/** A contour: `[[x, y], ...]`, or `{ "anchor", "zLevel", "points" }` (version 5). */
function readContour(raw: unknown, name: string, version: number): AreaContour {
  if (!isRecord(raw) || version < 5) return readContourPoints(raw, name);
  const contour: PlacedContour = { anchor: readPoint(raw["anchor"], `the anchor of ${name}`), zLevel: readLevel(raw["zLevel"], name), points: readContourPoints(raw["points"], name) };
  return raw["transform"] === undefined ? contour : { ...contour, transform: readTransform(raw["transform"], name) };
}

/** A copy of ink: `{ "anchor", "zLevel", "points", "inks"?, "add"?, "transform"? }`. */
function readCopy(raw: unknown, name: string): InkCopy {
  if (!isRecord(raw)) fail(`${name} must be an object`);
  const anchor = readPoint(raw["anchor"], `the anchor of ${name}`);
  const zLevel = readLevel(raw["zLevel"], name);
  const rawPoints = raw["points"];
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) fail(`${name} needs at least one point`);
  const points = (rawPoints as unknown[]).map((point, p): LocalPoint => {
    const [x, y, width] = Array.isArray(point) && point.length === 3 ? (point as unknown[]) : [];
    if (typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || ![x, y, width].every(Number.isFinite) || width <= 0) {
      fail(`point ${p} of ${name} must be [x, y, width], finite, with a positive width`);
    }
    return { x, y, width };
  });
  let copy: InkCopy = { section: { anchor, zLevel, points } };
  const rawInks = raw["inks"];
  if (rawInks !== undefined) {
    if (!Array.isArray(rawInks) || rawInks.length === 0) fail(`the inks of ${name} must be a non-empty array`);
    const inks: Ink[] = [];
    (rawInks as unknown[]).forEach((change, k) => {
      const where = `change ${k} of the inks of ${name}`;
      const [point, color, opacity] = Array.isArray(change) && change.length === 3 ? (change as unknown[]) : [];
      // the first at point 0, each after the one before, on a point of the copy
      const after = k === 0 ? point === 0 : Number.isInteger(point) && (point as number) >= inks.length;
      if (!after || (point as number) >= points.length) fail(`${where} must be [point, color, opacity], from point 0, each after the one before`);
      if (!isInkColor(color)) fail(`${where} needs a color "#rrggbb" or "transparent"`);
      if (!isOpacity(opacity)) fail(`${where} needs an opacity from 0 to 1`);
      while (inks.length < (point as number)) inks.push(inks[inks.length - 1] as Ink);
      inks.push({ color: color.toLowerCase(), opacity });
    });
    while (inks.length < points.length) inks.push(inks[inks.length - 1] as Ink);
    copy = { ...copy, inks };
  }
  const add = raw["add"];
  if (add !== undefined && add !== true) fail(`the add of ${name} must be true, or absent`);
  if (add === true) copy = { ...copy, add };
  return raw["transform"] === undefined ? copy : { ...copy, transform: readTransform(raw["transform"], name) };
}

/** An area: `{ "area": { "anchor", "zLevel", "contours", "copies"? }, "fill" }`. */
function readArea(raw: Record<string, unknown>, name: string, version: number): Area {
  const area = raw["area"];
  if (!isRecord(area)) fail(`the area of ${name} must be an object`);
  const anchor = readPoint(area["anchor"], `the anchor of ${name}`);
  const zLevel = readLevel(area["zLevel"], name);
  const contours = area["contours"];
  if (!Array.isArray(contours) || contours.length === 0) fail(`${name} needs at least one contour`);
  const read = (contours as unknown[]).map((contour, c) => readContour(contour, `contour ${c} of ${name}`, version));
  const result: Area = { anchor, zLevel, contours: read, fill: readFill(raw["fill"], name) };
  const copies = area["copies"];
  if (copies === undefined || version < 5) return result;
  if (!Array.isArray(copies) || copies.length === 0) fail(`the copies of ${name} must be a non-empty array`);
  return { ...result, copies: (copies as unknown[]).map((copy, k) => readCopy(copy, `copy ${k} of ${name}`)) };
}

function readPoint(raw: unknown, name: string): Point {
  if (!isRecord(raw) || typeof raw["x"] !== "string" || typeof raw["y"] !== "string") fail(`${name} needs text coordinates x and y`);
  return { x: dyadicFromString(raw["x"]), y: dyadicFromString(raw["y"]) };
}

function readTransform(raw: unknown, name: string): Transform {
  if (!isRecord(raw)) fail(`the transform of ${name} must be an object`);
  const origin = readPoint(raw["origin"], `the origin of the transform of ${name}`);
  const position = readPoint(raw["position"], `the position of the transform of ${name}`);
  const { zLevel, factor, angle, mirror } = raw;
  if (typeof zLevel !== "number" || !Number.isInteger(zLevel)) fail(`the transform of ${name} needs an integer zLevel`);
  if (typeof factor !== "number" || !(Number.isFinite(factor) && factor > 0)) fail(`the transform of ${name} needs a positive, finite factor`);
  if (typeof angle !== "number" || !Number.isFinite(angle)) fail(`the transform of ${name} needs a finite angle`);
  if (typeof mirror !== "boolean") fail(`the transform of ${name} needs a mirror that is true or false`);
  return createTransform({ origin, position, zLevel, factor, angle, mirror }); // brings the factor into [1, 2), the angle into [0, 360)
}

/**
 * A stroke document has a `format`; an area has an `area`, a group has a `group`, and neither has a `format`. Any may
 * have a `transform`.
 */
function readItem(raw: unknown, name: string, version: number): Item {
  let item: Item;
  if (isRecord(raw) && raw["format"] !== STROKE_FORMAT && "area" in raw) {
    item = readArea(raw, name, version);
  } else if (!isRecord(raw) || raw["format"] === STROKE_FORMAT || !("group" in raw)) {
    item = readStroke(raw, name);
  } else {
    const members = raw["group"];
    if (!Array.isArray(members) || members.length === 0) fail(`${name} must be a group of at least one object`);
    item = { items: (members as unknown[]).map((member, index) => readItem(member, `${name}.${index}`, version)) };
  }
  return isRecord(raw) && raw["transform"] !== undefined ? withTransform(item, readTransform(raw["transform"], name)) : item;
}

/**
 * Reads the plain-data form (for instance the result of `JSON.parse`), in version 5, 4 (areas without copies of
 * ink, every contour from the anchor of its area), 3 (without areas), 2 (without
 * transforms) or 1, whose strokes become objects of their own. Strict: anything that does not match the format throws a
 * `SyntaxError`. Unknown extra fields are ignored.
 */
export function drawingFromJSON(json: unknown): Drawing {
  if (!isRecord(json)) fail("expected an object");
  if (json["format"] !== DRAWING_FORMAT) fail(`format must be "${DRAWING_FORMAT}"`);
  const version = json["version"];
  if (version !== 1 && version !== 2 && version !== 3 && version !== 4 && version !== 5) fail(`unsupported version ${String(version)}`);

  const view = json["view"];
  if (!isRecord(view)) fail("view must be an object");
  const center = view["center"];
  if (!isRecord(center) || typeof center["x"] !== "string" || typeof center["y"] !== "string") {
    fail("the view needs a center with text coordinates x and y");
  }
  const zLevel = view["zLevel"];
  if (typeof zLevel !== "number" || !Number.isInteger(zLevel)) fail("the view needs an integer zLevel");
  const factor = view["factor"];
  if (typeof factor !== "number" || !(Number.isFinite(factor) && factor > 0)) fail("the view needs a positive, finite factor");
  const angle = view["angle"] ?? 0;
  if (typeof angle !== "number" || !Number.isFinite(angle)) fail("the angle of the view must be a finite number");
  const mirror = view["mirror"] ?? false;
  if (typeof mirror !== "boolean") fail("the mirror of the view must be true or false");
  const background = json["background"];
  if (background !== undefined && !isPageColor(background)) fail('the background must be "#rrggbb"');

  let items: Item[];
  if (version === 1) {
    const rawStrokes = json["strokes"];
    if (!Array.isArray(rawStrokes)) fail("strokes must be an array");
    items = (rawStrokes as unknown[]).map((raw, index) => readStroke(raw, `stroke ${index}`));
  } else {
    const rawItems = json["items"];
    if (!Array.isArray(rawItems)) fail("items must be an array");
    items = (rawItems as unknown[]).map((raw, index) => readItem(raw, `item ${index}`, version));
  }

  const exactCenter = { x: dyadicFromString(center["x"]), y: dyadicFromString(center["y"]) };
  const camera = createCamera({ center: exactCenter, zLevel, factor, angle, mirror }); // brings the factor into [1, 2), the angle into [0, 360)
  return background === undefined ? { items, view: camera } : { items, view: camera, background: background.toLowerCase() };
}
