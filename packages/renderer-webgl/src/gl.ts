/**
 * What the renderer asks of WebGL 2: fill triangles with an ink or a gradient, in a multisampled buffer, using the
 * stencil for two things (see `Painter`), then show the result or read its pixels.
 */

/** A colour and its opacity, each from 0 to 1, not premultiplied. */
export type Rgba = readonly [number, number, number, number];

/** A linear gradient between two inks along an axis: `range` says where its ends are along the ink, from 0 to 1. */
export interface Gradient {
  readonly from: { readonly x: number; readonly y: number };
  readonly to: { readonly x: number; readonly y: number };
  readonly range: readonly [number, number];
  readonly a: Rgba;
  readonly b: Rgba;
}

export type Paint = Rgba | Gradient;

/** The browser has no WebGL 2 (too old, or the graphics card is turned off). */
export class WebGL2Unavailable extends Error {
  constructor() {
    super("this browser cannot draw with WebGL 2");
    this.name = "WebGL2Unavailable";
  }
}

/** Triangles kept on the graphics card, made by `Painter.upload`: drawing them sends nothing to it. */
export interface Mesh {
  readonly buffer: WebGLBuffer;
  readonly vertices: WebGLVertexArrayObject;
  /** How many vertices, three a triangle. */
  readonly count: number;
  /** Whether each vertex carries its paint (see `paintedTriangles`). */
  readonly painted: boolean;
}

/** Numbers a vertex of painted triangles: its position, its two inks, the axis and the range of its gradient. */
export const PAINTED_STRIDE = 16;

/**
 * Triangles that each carry their paint, to draw many shapes of different paints at once (`Painter.fillPainted`): for
 * each vertex, `x, y`, then the two inks (red, green, blue, opacity), the ends of the axis of the gradient, and its range
 * (an ink alone is a gradient from it to itself, of no axis).
 */
export function paintedTriangles(shapes: readonly { readonly triangles: Float32Array; readonly paint: Paint }[]): Float32Array {
  let count = 0;
  for (const { triangles } of shapes) count += triangles.length / 2;
  const out = new Float32Array(count * PAINTED_STRIDE);
  const vertex = new Float32Array(PAINTED_STRIDE);
  let k = 0;
  for (const { triangles, paint } of shapes) {
    // the paint, the same for every vertex of the shape
    const gradient = "from" in paint ? paint : null;
    vertex.set(gradient === null ? (paint as Rgba) : gradient.a, 2);
    vertex.set(gradient === null ? (paint as Rgba) : gradient.b, 6);
    vertex.set(gradient === null ? [0, 0, 0, 0, 0, 0] : [gradient.from.x, gradient.from.y, gradient.to.x, gradient.to.y, ...gradient.range], 10);
    for (let i = 0; i < triangles.length; i += 2) {
      out[k] = triangles[i] as number;
      out[k + 1] = triangles[i + 1] as number;
      for (let j = 2; j < PAINTED_STRIDE; j++) out[k + j] = vertex[j] as number;
      k += PAINTED_STRIDE;
    }
  }
  return out;
}

/** What the painter did since the start of the image. */
export interface PainterCounts {
  /** Calls to draw triangles. */
  readonly draws: number;
  /** Triangles drawn. */
  readonly triangles: number;
  /** Vertices sent to the graphics card. */
  readonly uploaded: number;
}

/**
 * Measures how long the graphics card takes to draw, when it can tell (`EXT_disjoint_timer_query_webgl2`): a measure
 * started before an image and stopped after it, whose result comes a frame or two later.
 */
class GpuTimer {
  private readonly ext: { readonly TIME_ELAPSED_EXT: number; readonly GPU_DISJOINT_EXT: number } | null;
  private readonly pending: WebGLQuery[] = [];
  private running: WebGLQuery | null = null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.ext = gl.getExtension("EXT_disjoint_timer_query_webgl2") as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  }

  get available(): boolean {
    return this.ext !== null;
  }

  start(): void {
    if (this.ext === null || this.running !== null || this.pending.length >= 4) return;
    const query = this.gl.createQuery();
    if (query === null) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query);
    this.running = query;
  }

  stop(): void {
    if (this.ext === null || this.running === null) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.running);
    this.running = null;
  }

  /** The measures the card has finished since the last call, in milliseconds; none of those it disturbed. */
  results(): number[] {
    const { gl, ext } = this;
    if (ext === null) return [];
    const out: number[] = [];
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    while (this.pending.length > 0) {
      const query = this.pending[0] as WebGLQuery;
      if (!(gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE) as boolean)) break;
      const nanoseconds = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;
      this.pending.shift();
      gl.deleteQuery(query);
      if (!disjoint) out.push(nanoseconds / 1e6);
    }
    return out;
  }

  dispose(): void {
    for (const query of this.pending) this.gl.deleteQuery(query);
    if (this.running !== null) this.gl.deleteQuery(this.running);
  }
}

/** The stencil bits that number the objects (see `Painter.fill`), and the bit of the even-odd rule. */
const ID_BITS = 0x7f;
const PARITY_BIT = 0x80;

// the paint of the vertices (`u_mode` 2) is passed on as is to the fragments
const VERTEX = `#version 300 es
in vec2 a_position;
in vec4 a_ink;
in vec4 a_inkB;
in vec4 a_axis;
in vec2 a_range;
uniform mat4 u_matrix;
out vec2 v_position;
flat out vec4 v_ink;
flat out vec4 v_inkB;
flat out vec4 v_axis;
flat out vec2 v_range;
void main() {
  v_position = a_position;
  v_ink = a_ink;
  v_inkB = a_inkB;
  v_axis = a_axis;
  v_range = a_range;
  gl_Position = u_matrix * vec4(a_position, 0.0, 1.0);
}`;

// the ink (`u_mode` 0), the gradient (1), or the paint of the vertices (2, a gradient when it has an axis): where the
// point is along the axis, from 0 at `from` to 1 at `to`, then where that is along the ink (`range`), kept between 0
// and 1; red, green, blue and opacity each go in a straight line, as in `mixInks`
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_position;
flat in vec4 v_ink;
flat in vec4 v_inkB;
flat in vec4 v_axis;
flat in vec2 v_range;
uniform int u_mode;
uniform vec4 u_ink;
uniform vec4 u_inkB;
uniform vec2 u_from;
uniform vec2 u_to;
uniform vec2 u_range;
out vec4 color;
void main() {
  bool painted = u_mode == 2;
  vec4 a = painted ? v_ink : u_ink;
  vec4 b = painted ? v_inkB : u_inkB;
  vec2 from = painted ? v_axis.xy : u_from;
  vec2 to = painted ? v_axis.zw : u_to;
  vec2 range = painted ? v_range : u_range;
  vec4 ink = a;
  if (u_mode == 1 || (painted && from != to)) {
    vec2 axis = to - from;
    float s = dot(v_position - from, axis) / dot(axis, axis);
    ink = mix(a, b, clamp(mix(range.x, range.y, s), 0.0, 1.0));
  }
  color = vec4(ink.rgb * ink.a, ink.a);
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type) as WebGLShader;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`a shader does not compile: ${gl.getShaderInfoLog(shader)}`);
  return shader;
}

/** The corners of convex polygons as triangles, each a fan from its first corner: `x, y` after `x, y`. */
export function fanTriangles(polygons: Iterable<readonly { readonly x: number; readonly y: number }[]>): Float32Array {
  let count = 0;
  const list = [...polygons];
  for (const polygon of list) count += Math.max(0, polygon.length - 2) * 3;
  const out = new Float32Array(count * 2);
  let k = 0;
  for (const polygon of list) {
    const first = polygon[0];
    if (first === undefined) continue;
    for (let i = 1; i + 1 < polygon.length; i++) {
      const [p, q] = [polygon[i] as { x: number; y: number }, polygon[i + 1] as { x: number; y: number }];
      out[k++] = first.x;
      out[k++] = first.y;
      out[k++] = p.x;
      out[k++] = p.y;
      out[k++] = q.x;
      out[k++] = q.y;
    }
  }
  return out;
}

/**
 * Draws in a multisampled buffer, `samples` samples a pixel (as many as the graphics card allows), then shows it on
 * the canvas or reads its pixels.
 *
 * The stencil of each sample does two things. Its low 7 bits number the objects: `fill` paints a sample only if it
 * does not have the number of the object yet, and gives it that number, so that every sample of an object is painted
 * once, however many of its shapes overlap there (a translucent stroke does not get darker where its pieces
 * overlap; of the pieces of a gradient drawn from the last, the last wins). The high bit is the even-odd rule:
 * `evenOdd` inverts it under each triangle of a fan, then paints where it is set and clears it; between the two, an
 * area clears it under the ink of its borders (`clearParity`), so as not to paint there.
 *
 * Triangles are given either as numbers, sent to the card for each call (what changes from an image to the next), or
 * as a `Mesh` kept on it.
 */
export class Painter {
  readonly gl: WebGL2RenderingContext;
  readonly samples: number;
  private readonly program: WebGLProgram;
  private readonly buffer: WebGLBuffer;
  private readonly vertices: WebGLVertexArrayObject;
  private readonly at: {
    readonly matrix: WebGLUniformLocation;
    readonly mode: WebGLUniformLocation;
    readonly ink: WebGLUniformLocation;
    readonly inkB: WebGLUniformLocation;
    readonly from: WebGLUniformLocation;
    readonly to: WebGLUniformLocation;
    readonly range: WebGLUniformLocation;
  };
  private readonly multisampled: WebGLFramebuffer;
  private readonly resolved: WebGLFramebuffer;
  private readonly color: WebGLRenderbuffer;
  private readonly stencil: WebGLRenderbuffer;
  private readonly single: WebGLRenderbuffer;
  private readonly timer: GpuTimer;
  private width = 0;
  private height = 0;
  private nextId = 1;
  /** What WebGL is set to, so as not to set it again: the vertex array bound, the stencil test, the paint. */
  private bound: WebGLVertexArrayObject | null = null;
  private stencilState = "";
  private paint: Paint | "vertices" | null = null;
  private blending = true;
  private draws = 0;
  private drawnTriangles = 0;
  private uploaded = 0;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false });
    if (gl === null) throw new WebGL2Unavailable();
    this.gl = gl;
    const supported = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA8, gl.SAMPLES) as Int32Array | null;
    this.samples = Math.max(0, Math.min(gl.getParameter(gl.MAX_SAMPLES) as number, supported?.[0] ?? 0));

    const program = gl.createProgram() as WebGLProgram;
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    ["a_position", "a_ink", "a_inkB", "a_axis", "a_range"].forEach((name, location) => gl.bindAttribLocation(program, location, name));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`the shaders do not link: ${gl.getProgramInfoLog(program)}`);
    this.program = program;
    const uniform = (name: string): WebGLUniformLocation => gl.getUniformLocation(program, name) as WebGLUniformLocation;
    this.at = { matrix: uniform("u_matrix"), mode: uniform("u_mode"), ink: uniform("u_ink"), inkB: uniform("u_inkB"), from: uniform("u_from"), to: uniform("u_to"), range: uniform("u_range") };

    this.buffer = gl.createBuffer() as WebGLBuffer;
    this.vertices = gl.createVertexArray() as WebGLVertexArrayObject;
    gl.bindVertexArray(this.vertices);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.multisampled = gl.createFramebuffer() as WebGLFramebuffer;
    this.resolved = gl.createFramebuffer() as WebGLFramebuffer;
    this.color = gl.createRenderbuffer() as WebGLRenderbuffer;
    this.stencil = gl.createRenderbuffer() as WebGLRenderbuffer;
    this.single = gl.createRenderbuffer() as WebGLRenderbuffer;
    this.timer = new GpuTimer(gl);
  }

  /** Whether the card can tell how long it takes to draw (see `startTimer`). */
  get timed(): boolean {
    return this.timer.available;
  }

  /** Starts measuring how long the card takes to draw what comes next, until `stopTimer`. */
  startTimer(): void {
    this.timer.start();
  }

  stopTimer(): void {
    this.timer.stop();
  }

  /** The measures of the card finished since the last call, in milliseconds. */
  timings(): number[] {
    return this.timer.results();
  }

  /** What the painter did since the start of the image. */
  get counts(): PainterCounts {
    return { draws: this.draws, triangles: this.drawnTriangles, uploaded: this.uploaded };
  }

  /**
   * Keeps triangles on the graphics card, to draw them as often as needed (until `deleteMesh`): `x, y` after `x, y`,
   * or `painted`, as made by `paintedTriangles`.
   */
  upload(triangles: Float32Array, painted = false): Mesh {
    const gl = this.gl;
    const buffer = gl.createBuffer() as WebGLBuffer;
    const vertices = gl.createVertexArray() as WebGLVertexArrayObject;
    gl.bindVertexArray(vertices);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, triangles, gl.STATIC_DRAW);
    const stride = painted ? PAINTED_STRIDE : 2;
    // the position, then (painted) the inks, the axis and the range
    const sizes = painted ? [2, 4, 4, 4, 2] : [2];
    let offset = 0;
    sizes.forEach((size, location) => {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride * 4, offset * 4);
      offset += size;
    });
    gl.bindVertexArray(this.bound);
    const count = triangles.length / stride;
    this.uploaded += count;
    return { buffer, vertices, count, painted };
  }

  deleteMesh(mesh: Mesh): void {
    const gl = this.gl;
    if (this.bound === mesh.vertices) {
      gl.bindVertexArray(this.vertices);
      this.bound = this.vertices;
    }
    gl.deleteVertexArray(mesh.vertices);
    gl.deleteBuffer(mesh.buffer);
  }

  /** The size of the canvas and of the buffers, in pixels of the screen. */
  resize(width: number, height: number): void {
    const gl = this.gl;
    const [w, h] = [Math.max(1, Math.round(width)), Math.max(1, Math.round(height))];
    if (w === this.width && h === this.height) return;
    [this.width, this.height] = [w, h];
    const canvas = gl.canvas as HTMLCanvasElement;
    canvas.width = w;
    canvas.height = h;
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.color);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.RGBA8, w, h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.stencil);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.DEPTH24_STENCIL8, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.multisampled);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.color);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, this.stencil);
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.single);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.resolved);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.single);
  }

  get size(): { readonly width: number; readonly height: number } {
    return { width: this.width, height: this.height };
  }

  /** Starts an image: the page of this colour, nothing numbered in the stencil. */
  begin(page: Rgba): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.multisampled);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vertices);
    this.bound = this.vertices;
    this.stencilState = "";
    this.paint = null;
    [this.draws, this.drawnTriangles, this.uploaded] = [0, 0, 0];
    gl.enable(gl.BLEND);
    this.blending = true;
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.STENCIL_TEST);
    gl.colorMask(true, true, true, true);
    gl.stencilMask(0xff);
    gl.clearColor(page[0], page[1], page[2], 1);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    this.nextId = 1;
  }

  /** A number for the next object; the numbers of the objects before are forgotten when there are none left. */
  newId(): number {
    if (this.nextId > ID_BITS) {
      const gl = this.gl;
      gl.stencilMask(0xff);
      this.stencilState = "";
      gl.clear(gl.STENCIL_BUFFER_BIT);
      this.nextId = 1;
    }
    return this.nextId++;
  }

  /** From the coordinates of the next triangles to those of the buffer (-1 to 1): 16 numbers, column after column. */
  setMatrix(matrix: Float32Array): void {
    this.gl.uniformMatrix4fv(this.at.matrix, false, matrix);
  }

  /**
   * Blends what is painted with what is under it, or not: an opaque paint covers it all (where it covers a sample, it
   * covers it wholly), and not blending is about three times as fast when much ink overlaps.
   */
  private blend(on: boolean): void {
    if (on === this.blending) return;
    this.blending = on;
    if (on) this.gl.enable(this.gl.BLEND);
    else this.gl.disable(this.gl.BLEND);
  }

  private setPaint(paint: Paint | "vertices", opaque = false): void {
    if (paint !== "vertices") opaque = "from" in paint ? paint.a[3] >= 1 && paint.b[3] >= 1 : paint[3] >= 1;
    this.blend(!opaque);
    if (paint === this.paint) return;
    this.paint = paint;
    const gl = this.gl;
    if (paint === "vertices") {
      gl.uniform1i(this.at.mode, 2);
    } else if ("from" in paint) {
      gl.uniform1i(this.at.mode, 1);
      gl.uniform4f(this.at.ink, ...paint.a);
      gl.uniform4f(this.at.inkB, ...paint.b);
      gl.uniform2f(this.at.from, paint.from.x, paint.from.y);
      gl.uniform2f(this.at.to, paint.to.x, paint.to.y);
      gl.uniform2f(this.at.range, paint.range[0], paint.range[1]);
    } else {
      gl.uniform1i(this.at.mode, 0);
      gl.uniform4f(this.at.ink, ...paint);
    }
  }

  private bind(vertices: WebGLVertexArrayObject): void {
    if (vertices === this.bound) return;
    this.gl.bindVertexArray(vertices);
    this.bound = vertices;
  }

  private draw(triangles: Float32Array | Mesh): void {
    const gl = this.gl;
    let count: number;
    if (triangles instanceof Float32Array) {
      count = triangles.length / 2;
      if (count === 0) return;
      this.bind(this.vertices);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, triangles, gl.STREAM_DRAW);
      this.uploaded += count;
    } else {
      count = triangles.count;
      if (count === 0) return;
      this.bind(triangles.vertices);
    }
    gl.drawArrays(gl.TRIANGLES, 0, count);
    this.draws += 1;
    this.drawnTriangles += count / 3;
  }

  /** Sets the stencil test for `fill` (`painting`) or `mark` with the number `id`, unless it is set already. */
  private numbering(painting: boolean, id: number): void {
    const state = `${painting ? "fill" : "mark"} ${id}`;
    if (state === this.stencilState) return;
    this.stencilState = state;
    const gl = this.gl;
    gl.colorMask(painting, painting, painting, painting);
    gl.stencilMask(ID_BITS);
    gl.stencilFunc(painting ? gl.NOTEQUAL : gl.ALWAYS, id, ID_BITS);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
  }

  /** Paints the triangles where the samples do not have the number `id` yet, and gives them that number. */
  fill(triangles: Float32Array | Mesh, paint: Paint, id: number): void {
    this.numbering(true, id);
    this.setPaint(paint);
    this.draw(triangles);
  }

  /**
   * `fill`, each vertex with its own paint: shapes drawn in one go, each painted where the ones before were not.
   * `opaque` if all their paints are.
   */
  fillPainted(mesh: Mesh, id: number, opaque: boolean): void {
    this.numbering(true, id);
    this.setPaint("vertices", opaque);
    this.draw(mesh);
  }

  /** Gives the samples under the triangles the number `id`, without painting them. */
  mark(triangles: Float32Array | Mesh, id: number): void {
    this.numbering(false, id);
    this.draw(triangles);
  }

  /** Sets the stencil to change the bit of the even-odd rule only, painting or not, unless it is set already. */
  private parity(state: "invert" | "clear" | "cover"): void {
    if (state === this.stencilState) return;
    this.stencilState = state;
    const gl = this.gl;
    const covering = state === "cover";
    gl.colorMask(covering, covering, covering, covering);
    gl.stencilMask(PARITY_BIT);
    gl.stencilFunc(covering ? gl.EQUAL : gl.ALWAYS, PARITY_BIT, PARITY_BIT);
    gl.stencilOp(gl.KEEP, gl.KEEP, state === "invert" ? gl.INVERT : gl.ZERO);
  }

  /** Inverts the bit of the even-odd rule under each triangle, without painting. */
  invertParity(triangles: Float32Array | Mesh): void {
    this.parity("invert");
    this.draw(triangles);
  }

  /** Clears the bit of the even-odd rule under the triangles, without painting. */
  clearParity(triangles: Float32Array | Mesh): void {
    this.parity("clear");
    this.draw(triangles);
  }

  /** Paints under the triangles where the bit of the even-odd rule is set, and clears it: each sample once. */
  coverParity(triangles: Float32Array | Mesh, paint: Paint): void {
    this.parity("cover");
    this.setPaint(paint);
    this.draw(triangles);
  }

  /**
   * Paints the inside of polygons by the even-odd rule: `fans` are the triangles of a fan from the first corner of each
   * polygon, whatever its shape, and `box` a rectangle around them all, as two triangles.
   */
  evenOdd(fans: Float32Array, box: Float32Array, paint: Paint): void {
    this.invertParity(fans);
    this.coverParity(box, paint);
  }

  /** The image, one sample a pixel, in the buffer that `show` and `read` take it from. */
  private resolve(): void {
    const gl = this.gl;
    gl.colorMask(true, true, true, true); // `mark` leaves it off
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.multisampled);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.resolved);
    gl.blitFramebuffer(0, 0, this.width, this.height, 0, 0, this.width, this.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }

  /** Puts the image on the canvas. */
  show(): void {
    const gl = this.gl;
    this.stencilState = "";
    this.resolve();
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.resolved);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    // cleared first: in Chrome, a canvas that has been shown and gets nothing but this copy until the next frame stays
    // black when nothing was drawn into the image (only its page cleared)
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.blitFramebuffer(0, 0, this.width, this.height, 0, 0, this.width, this.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }

  /** The pixels of the image, 4 bytes each (red, green, blue, alpha), row after row from the top. */
  read(): Uint8ClampedArray {
    const gl = this.gl;
    this.stencilState = "";
    this.resolve();
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.resolved);
    const [w, h] = [this.width, this.height];
    const bottomUp = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bottomUp);
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) out.set(bottomUp.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    return out;
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.program);
    gl.deleteBuffer(this.buffer);
    gl.deleteVertexArray(this.vertices);
    gl.deleteFramebuffer(this.multisampled);
    gl.deleteFramebuffer(this.resolved);
    for (const buffer of [this.color, this.stencil, this.single]) gl.deleteRenderbuffer(buffer);
    this.timer.dispose();
  }
}
