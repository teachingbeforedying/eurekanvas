/**
 * What the renderer keeps of the ink between images: its triangles for each level of precision, in the memory of the
 * processor, and on the graphics card while they are drawn.
 */
import type { Mesh, Painter } from "./gl";

/** Triangles kept for a level of a section: in the memory of the processor, and on the card once drawn. */
export interface Kept {
  readonly triangles: Float32Array;
  /** Whether each vertex carries its paint (`paintedTriangles`). */
  readonly painted: boolean;
  mesh: Mesh | null;
  /** The frame (see `MeshCache.frame`) the mesh was put on the card in, and the last one it was drawn in. */
  born: number;
  used: number;
}

export function kept(triangles: Float32Array, painted = false): Kept {
  return { triangles, painted, mesh: null, born: 0, used: 0 };
}

/**
 * The meshes of kept triangles on the graphics card. Those not drawn for `maxAge` frames are taken off it (the ink of
 * an erased stroke, or of one far from the screen), and those drawn only in the frame they were made in, as soon as
 * the next one is over (the ink of a stroke being drawn, made again at each move of the pointer); their triangles stay
 * with their section, ready to go back.
 */
export class MeshCache {
  private readonly uploaded = new Set<Kept>();
  private frameCount = 0;
  /** The meshes made in the last frame, and in the one before it. */
  private made: Kept[] = [];
  private madeBefore: Kept[] = [];

  constructor(
    private readonly maxAge: number,
    private readonly sweepEvery: number,
  ) {}

  /** The frame being drawn, counted from the first. */
  get frame(): number {
    return this.frameCount;
  }

  /** How many meshes are on the card. */
  get size(): number {
    return this.uploaded.size;
  }

  /** The mesh of kept triangles, put on the card if it is not yet, drawn in this frame. */
  meshOf(painter: Painter, kept: Kept): Mesh {
    if (kept.mesh === null) {
      kept.mesh = painter.upload(kept.triangles, kept.painted);
      kept.born = this.frameCount;
      this.uploaded.add(kept);
      this.made.push(kept);
    }
    kept.used = this.frameCount;
    return kept.mesh;
  }

  /** Starts a frame; now and then, takes off the card the meshes that were not drawn for long. */
  nextFrame(painter: Painter): void {
    this.frameCount += 1;
    for (const each of this.madeBefore) {
      if (each.mesh !== null && each.used === each.born) this.takeOff(painter, each);
    }
    [this.madeBefore, this.made] = [this.made, []];
    if (this.frameCount % this.sweepEvery !== 0) return;
    for (const each of this.uploaded) {
      if (this.frameCount - each.used > this.maxAge) this.takeOff(painter, each);
    }
  }

  private takeOff(painter: Painter, kept: Kept): void {
    painter.deleteMesh(kept.mesh as Mesh);
    kept.mesh = null;
    this.uploaded.delete(kept);
  }

  /** Forgets every mesh: the graphics card was lost, and they with it. */
  forget(): void {
    for (const each of this.uploaded) each.mesh = null;
    this.uploaded.clear();
    [this.made, this.madeBefore] = [[], []];
  }

  /** Takes every mesh off the card. */
  dispose(painter: Painter): void {
    for (const each of this.uploaded) painter.deleteMesh(each.mesh as Mesh);
    this.forget();
  }
}

/**
 * Things made for each level of precision of a key (a section): `level` is that of the largest scale it is made for,
 * `2^level` (see `levelOf` in the renderer).
 */
export class Levels<K extends object, V> {
  private readonly byKey = new WeakMap<K, Map<number, V>>();

  get(key: K, level: number): V | undefined {
    return this.byKey.get(key)?.get(level);
  }

  set(key: K, level: number, value: V): void {
    let known = this.byKey.get(key);
    if (known === undefined) {
      known = new Map();
      this.byKey.set(key, known);
    }
    known.set(level, value);
  }

  /**
   * What was made at a level near `level`, while it is not made yet, the nearest first, and of two as near, the finer:
   * up to `coarser` levels below (chords up to `2^coarser` times farther from the arcs, for a few frames) and `finer`
   * above (more triangles than needed).
   */
  near(key: K, level: number, coarser: number, finer: number): V | undefined {
    const known = this.byKey.get(key);
    if (known === undefined) return undefined;
    for (let gap = 1; gap <= Math.max(coarser, finer); gap++) {
      const above = gap <= finer ? known.get(level + gap) : undefined;
      if (above !== undefined) return above;
      const below = gap <= coarser ? known.get(level - gap) : undefined;
      if (below !== undefined) return below;
    }
    return undefined;
  }
}
