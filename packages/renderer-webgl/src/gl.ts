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

/** The stencil bits that number the objects (see `Painter.fill`), and the bit of the even-odd rule. */
const ID_BITS = 0x7f;
const PARITY_BIT = 0x80;

const VERTEX = `#version 300 es
in vec2 a_position;
uniform mat4 u_matrix;
out vec2 v_position;
void main() {
  v_position = a_position;
  gl_Position = u_matrix * vec4(a_position, 0.0, 1.0);
}`;

// the ink, or the gradient: where the point is along the axis, from 0 at `from` to 1 at `to`, then where that is along
// the ink (`range`), kept between 0 and 1; red, green, blue and opacity each go in a straight line, as in `mixInks`
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_position;
uniform bool u_gradient;
uniform vec4 u_ink;
uniform vec4 u_inkB;
uniform vec2 u_from;
uniform vec2 u_to;
uniform vec2 u_range;
out vec4 color;
void main() {
  vec4 ink = u_ink;
  if (u_gradient) {
    vec2 axis = u_to - u_from;
    float s = dot(v_position - u_from, axis) / dot(axis, axis);
    ink = mix(u_ink, u_inkB, clamp(mix(u_range.x, u_range.y, s), 0.0, 1.0));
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
 * once, however many of its shapes overlap there (a translucent stroke does not get darker where its capsules
 * overlap; of the pieces of a gradient drawn from the last, the last wins). The high bit is the even-odd rule:
 * `evenOdd` inverts it under each triangle of a fan, then paints where it is set and clears it.
 */
export class Painter {
  readonly gl: WebGL2RenderingContext;
  readonly samples: number;
  private readonly program: WebGLProgram;
  private readonly buffer: WebGLBuffer;
  private readonly vertices: WebGLVertexArrayObject;
  private readonly at: {
    readonly matrix: WebGLUniformLocation;
    readonly gradient: WebGLUniformLocation;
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
  private width = 0;
  private height = 0;
  private nextId = 1;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false });
    if (gl === null) throw new WebGL2Unavailable();
    this.gl = gl;
    const supported = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA8, gl.SAMPLES) as Int32Array | null;
    this.samples = Math.max(0, Math.min(gl.getParameter(gl.MAX_SAMPLES) as number, supported?.[0] ?? 0));

    const program = gl.createProgram() as WebGLProgram;
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.bindAttribLocation(program, 0, "a_position");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`the shaders do not link: ${gl.getProgramInfoLog(program)}`);
    this.program = program;
    const uniform = (name: string): WebGLUniformLocation => gl.getUniformLocation(program, name) as WebGLUniformLocation;
    this.at = { matrix: uniform("u_matrix"), gradient: uniform("u_gradient"), ink: uniform("u_ink"), inkB: uniform("u_inkB"), from: uniform("u_from"), to: uniform("u_to"), range: uniform("u_range") };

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
    gl.enable(gl.BLEND);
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
      gl.clear(gl.STENCIL_BUFFER_BIT);
      this.nextId = 1;
    }
    return this.nextId++;
  }

  /** From the coordinates of the next triangles to those of the buffer (-1 to 1): 16 numbers, column after column. */
  setMatrix(matrix: Float32Array): void {
    this.gl.uniformMatrix4fv(this.at.matrix, false, matrix);
  }

  private setPaint(paint: Paint): void {
    const gl = this.gl;
    if ("from" in paint) {
      gl.uniform1i(this.at.gradient, 1);
      gl.uniform4f(this.at.ink, ...paint.a);
      gl.uniform4f(this.at.inkB, ...paint.b);
      gl.uniform2f(this.at.from, paint.from.x, paint.from.y);
      gl.uniform2f(this.at.to, paint.to.x, paint.to.y);
      gl.uniform2f(this.at.range, paint.range[0], paint.range[1]);
    } else {
      gl.uniform1i(this.at.gradient, 0);
      gl.uniform4f(this.at.ink, ...paint);
    }
  }

  private draw(triangles: Float32Array): void {
    if (triangles.length === 0) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, triangles, gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, triangles.length / 2);
  }

  /** Paints the triangles where the samples do not have the number `id` yet, and gives them that number. */
  fill(triangles: Float32Array, paint: Paint, id: number): void {
    const gl = this.gl;
    gl.colorMask(true, true, true, true);
    gl.stencilMask(ID_BITS);
    gl.stencilFunc(gl.NOTEQUAL, id, ID_BITS);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
    this.setPaint(paint);
    this.draw(triangles);
  }

  /** Gives the samples under the triangles the number `id`, without painting them. */
  mark(triangles: Float32Array, id: number): void {
    const gl = this.gl;
    gl.colorMask(false, false, false, false);
    gl.stencilMask(ID_BITS);
    gl.stencilFunc(gl.ALWAYS, id, ID_BITS);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
    this.draw(triangles);
    gl.colorMask(true, true, true, true);
  }

  /**
   * Paints the inside of polygons by the even-odd rule: `fans` are the triangles of a fan from the first corner of each
   * polygon, whatever its shape, and `box` a rectangle around them all, as two triangles.
   */
  evenOdd(fans: Float32Array, box: Float32Array, paint: Paint): void {
    const gl = this.gl;
    gl.colorMask(false, false, false, false);
    gl.stencilMask(PARITY_BIT);
    gl.stencilFunc(gl.ALWAYS, 0, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.INVERT);
    this.draw(fans);
    gl.colorMask(true, true, true, true);
    gl.stencilFunc(gl.EQUAL, PARITY_BIT, PARITY_BIT);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.ZERO);
    this.setPaint(paint);
    this.draw(box);
  }

  /** The image, one sample a pixel, in the buffer that `show` and `read` take it from. */
  private resolve(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.multisampled);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.resolved);
    gl.blitFramebuffer(0, 0, this.width, this.height, 0, 0, this.width, this.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }

  /** Puts the image on the canvas. */
  show(): void {
    const gl = this.gl;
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
  }
}
