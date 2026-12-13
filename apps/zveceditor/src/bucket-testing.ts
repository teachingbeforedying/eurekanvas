import {
  type Ink,
  type Scene,
  type ScreenPoint,
  fillOutline,
  insideDrawnFill,
  localToScreen,
  projectSection,
} from "@eurekanvas/engine";
import type { Raster } from "./bucket";

/** For the tests of the bucket: the pixels of a scene, drawn by hand, as a renderer would give them. */

/** Whether `q` is in the ink of a line through `points`, `radii` thick. */
export function inLine(points: readonly ScreenPoint[], radii: readonly number[], q: ScreenPoint): boolean {
  return points.some((a, i) => {
    const b = points[i + 1] ?? a;
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = Math.min(1, Math.max(0, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(a.x + dx * t - q.x, a.y + dy * t - q.y) <= (radii[i] as number);
  });
}

/** The scene drawn on a white page, without smoothing, each ink over what is under it at its opacity. */
export function rendered(scene: Scene): Raster {
  const { width, height } = scene.viewport;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const paint = (ink: Ink, covers: (q: ScreenPoint) => boolean): void => {
    const rgb = [1, 3, 5].map((k) => Number.parseInt(ink.color.slice(k, k + 2), 16));
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!covers({ x: x + 0.5, y: y + 0.5 })) continue;
        const at = (y * width + x) * 4;
        for (let c = 0; c < 3; c++) data[at + c] = Math.round((data[at + c] as number) * (1 - ink.opacity) + (rgb[c] as number) * ink.opacity);
      }
    }
  };
  for (const placed of scene.sections) {
    if (placed.fill !== undefined) {
      // the ink its copies take away too, as the renderer does
      const commands = fillOutline([placed], scene.camera, scene.viewport);
      paint(placed.fill, (q) => insideDrawnFill(commands, placed.copies, scene.camera, scene.viewport, q));
    }
    if (placed.area) continue;
    const projection = projectSection(placed, scene.camera, scene.viewport);
    if (projection === null) continue;
    const points = placed.section.points.map((point) => localToScreen(projection, point));
    const radii = placed.section.points.map((point) => (point.width / 2) * projection.scale);
    paint(placed.ink, (q) => inLine(points, radii, q));
  }
  return { width, height, data, scale: 1 };
}

