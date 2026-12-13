import {
  type Area,
  type Camera,
  DEFAULT_INK,
  DEFAULT_MIN_PIXELS,
  type Group,
  type InkCopy,
  type Item,
  type PlacedCopy,
  type PathCommand,
  type PlacedSection,
  type PlacedStroke,
  type ScreenPoint,
  type Transform,
  type Viewport,
  composeTransforms,
  fillOutline,
  isArea,
  localToScreen,
  placeSection,
  placedAlone,
  projectSection,
  selectDrawableSections,
} from "@eurekanvas/engine";
import type { InkLine, InkRun, Shape } from "./bucket-exact";

/**
 * The drawing as the bucket sees it: each stroke and area as it is on the screen (a `Shape`), and where an area goes
 * in the drawing.
 */

/** The polygons of path commands. */
export function polygonsOf(commands: readonly PathCommand[]): ScreenPoint[][] {
  const polygons: ScreenPoint[][] = [];
  for (const command of commands) {
    if (command.type === "M") polygons.push([{ x: command.x, y: command.y }]);
    else if (command.type === "L") polygons[polygons.length - 1]?.push({ x: command.x, y: command.y });
  }
  return polygons;
}

/** The ink of placed sections on the screen, as lines, each point with where it is: `[section, point]`. */
function inkLines(sections: readonly PlacedSection[], camera: Camera, viewport: Viewport): InkLine & { readonly at: (readonly [number, number])[] } {
  const [line, radii, at]: [ScreenPoint[], number[], [number, number][]] = [[], [], []];
  sections.forEach((placed, s) => {
    const projection = projectSection(placed, camera, viewport);
    if (projection === null) return;
    placed.section.points.forEach((point, k) => {
      line.push(localToScreen(projection, point));
      radii.push((point.width / 2) * projection.scale);
      at.push([s, k]);
    });
  });
  return { line, radii, at };
}

/** A stroke or an area of the drawing as it is on the screen, for the bucket, from its placed sections. */
export function shapeOf(leaf: Item, sections: readonly PlacedSection[], camera: Camera, viewport: Viewport): Shape {
  const { line, radii, at } = isArea(leaf) ? { line: [], radii: [], at: [] } : inkLines(sections, camera, viewport);
  const copies = sections[0]?.copies ?? [];
  const onScreen = (add: boolean): InkLine[] => copies.filter((copy) => copy.add === add).map((copy) => inkLines([copy.placed], camera, viewport));
  const fill = (leaf as PlacedStroke | Area).fill;
  const polygons = fill !== undefined && fill.opacity > 0 ? polygonsOf(fillOutline(sections, camera, viewport)) : [];
  const xs = polygons.flat().map((p) => p.x);
  const ys = polygons.flat().map((p) => p.y);
  const seen = polygons.length > 0 && Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) >= DEFAULT_MIN_PIXELS;
  const drawn = seen || (line.length > 0 && selectDrawableSections(sections, camera, viewport).length > 0);
  return { line, radii, at, fill: polygons, cuts: onScreen(false), adds: onScreen(true), drawn };
}

/** Where the bucket puts its area: in the group at `path` of the top-level object `root` (the drawing itself when `null`), at index `at`. */
export interface BucketPlace {
  readonly root: number | null;
  readonly path: readonly number[];
  readonly at: number;
}

/**
 * Where an area goes in the drawing, from where its shapes are (`[top-level index, ...path]`, in drawing order): in the
 * deepest group that holds its source (what gives it its colour, `null` for the page) and its details, just above the
 * child of it that holds the source. Its borders do not count: their ink is taken away from it (see `InkCopy`), so
 * they may be under it or over it.
 */
export function bucketPlace(places: readonly (readonly number[])[], source: number | null, details: readonly number[]): BucketPlace {
  if (source === null) return { root: null, path: [], at: 0 };
  const members = [source, ...details].map((i) => places[i] as readonly number[]);
  // the common start of their places, short of the deepest one that is a stroke or an area
  let depth = Math.min(...members.map((place) => place.length - 1));
  const own = places[source] as readonly number[];
  for (const place of members) {
    let common = 0;
    while (common < depth && place[common] === own[common]) common++;
    depth = common;
  }
  const at = (own[depth] as number) + 1;
  return depth === 0 ? { root: null, path: [], at } : { root: own[0] as number, path: own.slice(1, depth), at };
}

/** The transform that places the object at the end of `path` in `root`, with those of the groups around it, composed as `placedSections` does. */
export function transformAt(root: Item, path: readonly number[]): Transform | undefined {
  let [item, t] = [root, root.transform];
  for (const index of path) {
    item = (item as Group).items[index] as Item;
    const own = item.transform;
    t = t === undefined ? own : own === undefined ? t : composeTransforms(t, own);
  }
  return t;
}

/**
 * The copies of the ink of the stroke at the end of `path` in `root`, for an area put where the world is (without a
 * transform of its own): each run of points from its section as it is (the same anchor, the same level, the same
 * numbers), with the inks of these points when its ink changes along it, placed where the stroke is.
 */
export function inkCopies(root: Item, path: readonly number[], runs: readonly InkRun[], add = false): InkCopy[] {
  let stroke = root;
  for (const index of path) stroke = (stroke as Group).items[index] as Item;
  if (!("sections" in stroke)) return [];
  const transform = transformAt(root, path);
  return runs.map(({ section: s, from, to }) => {
    const section = stroke.sections[s] as InkCopy["section"];
    const inks = stroke.inks?.[s]?.slice(from, to + 1);
    return {
      section: { anchor: section.anchor, zLevel: section.zLevel, points: section.points.slice(from, to + 1) },
      ...(inks && { inks }),
      ...(add && { add: true as const }),
      ...(transform && { transform }),
    };
  });
}

/**
 * The copies of ink of the area at the end of `path` in `root`, for an area put where the world is: an area that goes
 * along its contours (outside the ink it holds, in the middle of the ink it takes away) holds and takes away that ink
 * too.
 */
export function areaCopies(root: Item, path: readonly number[]): InkCopy[] {
  let area = root;
  for (const index of path) area = (area as Group).items[index] as Item;
  if (!isArea(area)) return [];
  const placed = transformAt(root, path);
  return (area.copies ?? []).map((copy) => {
    const transform = placed === undefined ? copy.transform : copy.transform === undefined ? placed : composeTransforms(placed, copy.transform);
    const { transform: _, ...rest } = copy;
    return { ...rest, ...(transform && { transform }) };
  });
}

/** Copies of ink placed where they are drawn, for an area put where the world is. */
export function placedInkCopies(copies: readonly InkCopy[]): PlacedCopy[] {
  return copies.map(({ section, inks, add, transform }) => ({
    placed: transform === undefined ? placedAlone(section, DEFAULT_INK, section, inks) : placeSection(section, transform, DEFAULT_INK, section, inks),
    add: add === true,
  }));
}
