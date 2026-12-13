import {
  type Area,
  type Camera,
  DEFAULT_MIN_PIXELS,
  type Item,
  type PathCommand,
  type PlacedSection,
  type PlacedStroke,
  type ScreenPoint,
  type Viewport,
  fillOutline,
  isArea,
  localToScreen,
  projectSection,
  selectDrawableSections,
} from "@eurekanvas/engine";
import type { Shape } from "./bucket-exact";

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

/** A stroke or an area of the drawing as it is on the screen, for the bucket, from its placed sections. */
export function shapeOf(leaf: Item, sections: readonly PlacedSection[], camera: Camera, viewport: Viewport): Shape {
  const [line, radii]: [ScreenPoint[], number[]] = [[], []];
  if (!isArea(leaf)) {
    for (const placed of sections) {
      const projection = projectSection(placed, camera, viewport);
      if (projection === null) continue;
      for (const point of placed.section.points) {
        line.push(localToScreen(projection, point));
        radii.push((point.width / 2) * projection.scale);
      }
    }
  }
  const fill = (leaf as PlacedStroke | Area).fill;
  const polygons = fill !== undefined && fill.opacity > 0 ? polygonsOf(fillOutline(sections, camera, viewport)) : [];
  const xs = polygons.flat().map((p) => p.x);
  const ys = polygons.flat().map((p) => p.y);
  const seen = polygons.length > 0 && Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) >= DEFAULT_MIN_PIXELS;
  const drawn = seen || (line.length > 0 && selectDrawableSections(sections, camera, viewport).length > 0);
  return { line, radii, fill: polygons, drawn };
}

/** Where the bucket puts its area: in the group at `path` of the top-level object `root` (the drawing itself when `null`), at index `at`. */
export interface BucketPlace {
  readonly root: number | null;
  readonly path: readonly number[];
  readonly at: number;
}

/**
 * Where an area goes in the drawing, from where its shapes are (`[top-level index, ...path]`, in drawing order): in the
 * deepest group that holds its source (what gives it its colour, `null` for the page), its borders and its details,
 * just above the child of it that holds the source; and whether a border is under it there (`covered`).
 */
export function bucketPlace(places: readonly (readonly number[])[], source: number | null, borders: readonly number[], details: readonly number[]): BucketPlace & { readonly covered: boolean } {
  if (source === null) return { root: null, path: [], at: 0, covered: false };
  const members = [source, ...borders, ...details].map((i) => places[i] as readonly number[]);
  // the common start of their places, short of the deepest one that is a stroke or an area
  let depth = Math.min(...members.map((place) => place.length - 1));
  const own = places[source] as readonly number[];
  for (const place of members) {
    let common = 0;
    while (common < depth && place[common] === own[common]) common++;
    depth = common;
  }
  const child = own.slice(0, depth + 1);
  const inChild = (place: readonly number[]): boolean => child.every((index, k) => place[k] === index);
  const last = places.reduce((found, place, i) => (inChild(place) ? i : found), source);
  const covered = borders.some((i) => i <= last);
  const at = (own[depth] as number) + 1;
  return depth === 0 ? { root: null, path: [], at, covered } : { root: own[0] as number, path: own.slice(1, depth), at, covered };
}
