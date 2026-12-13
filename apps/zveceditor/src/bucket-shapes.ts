import {
  type Area,
  type Camera,
  DEFAULT_INK,
  DEFAULT_MIN_PIXELS,
  type Group,
  type InkCopy,
  type Item,
  type PathCommand,
  type PlacedContour,
  type PlacedCopy,
  type PlacedSection,
  type PlacedStroke,
  type ScreenPoint,
  type Section,
  type Transform,
  type Viewport,
  composeTransforms,
  contourPlace,
  fillOutline,
  isArea,
  isGroup,
  localToScreen,
  placeSection,
  placedAlone,
  projectSection,
  selectDrawableSections,
  shift,
  sub,
  toNumber,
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

/** What an area makes of a detail with the bucket with holes: ink to take away, and holes at its own place. */
export interface DetailHoles {
  readonly copies: readonly InkCopy[];
  readonly contours: readonly PlacedContour[];
  /** How many points they copy. */
  readonly points: number;
}

/**
 * The holes that the detail at the end of `path` in `root` makes in an area put where the world is: a copy of the ink
 * of all of a stroke, taken away; and, when its inside is all in the area (`inside`), a hole at its inside, placed
 * where it is: the middle line of a filled stroke, or the contours of an area. An area that adds ink (made in a thick
 * ink) makes a hole of that ink.
 */
export function detailHoles(root: Item, path: readonly number[], inside: boolean): DetailHoles {
  let leaf = root;
  for (const index of path) leaf = (leaf as Group).items[index] as Item;
  const placed = transformAt(root, path);
  const placedBy = (own: Transform | undefined): Transform | undefined =>
    placed === undefined ? own : own === undefined ? placed : composeTransforms(placed, own);
  let copies: InkCopy[] = [];
  let contours: PlacedContour[] = [];
  if (isArea(leaf)) {
    const adds = areaCopies(root, path).filter((copy) => copy.add === true);
    if (adds.length > 0) copies = adds.map(({ add: _, ...cut }) => cut);
    else if (inside) {
      contours = leaf.contours.map((contour) => {
        const { transform, ...own } = contourPlace(leaf as Area, contour);
        const t = placedBy(transform);
        return { ...own, ...(t && { transform: t }) };
      });
    }
  } else if (!isGroup(leaf)) {
    const runs = leaf.sections.map((section, s) => ({ section: s, from: 0, to: section.points.length - 1 }));
    copies = inkCopies(root, path, runs);
    const fill = leaf.fill;
    if (inside && fill !== undefined && fill.opacity > 0) {
      const contour = insideContour(leaf.sections);
      const t = placed;
      if (contour !== null) contours = [{ ...contour, ...(t && { transform: t }) }];
    }
  }
  const points = [...copies.map((copy) => copy.section.points.length), ...contours.map((contour) => contour.points.length)].reduce((a, b) => a + b, 0);
  return { copies, contours, points };
}

/**
 * The inside of a stroke as one contour: all the points of its sections, in order, as the inside is filled, measured
 * from the anchor of its deepest section in its local units (exact differences of anchors, then floats: as precise as
 * each section itself). `null` with fewer than 3 points.
 */
function insideContour(sections: readonly Section[]): PlacedContour | null {
  const deepest = sections.reduce((a, b) => (b.zLevel > a.zLevel ? b : a));
  const points = sections.flatMap((section) => {
    const [dx, dy] = [sub(section.anchor.x, deepest.anchor.x), sub(section.anchor.y, deepest.anchor.y)].map((d) => toNumber(shift(d, deepest.zLevel))) as [number, number];
    const k = 2 ** (deepest.zLevel - section.zLevel);
    return section.points.map((p) => ({ x: dx + p.x * k, y: dy + p.y * k }));
  });
  return points.length < 3 ? null : { anchor: deepest.anchor, zLevel: deepest.zLevel, points };
}

/** Copies of ink placed where they are drawn, for an area put where the world is. */
export function placedInkCopies(copies: readonly InkCopy[]): PlacedCopy[] {
  return copies.map(({ section, inks, add, transform }) => ({
    placed: transform === undefined ? placedAlone(section, DEFAULT_INK, section, inks) : placeSection(section, transform, DEFAULT_INK, section, inks),
    add: add === true,
  }));
}
