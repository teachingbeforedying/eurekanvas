# renderer-webgl

Draws eurekanvas drawings with WebGL 2, multisampled: where two shapes meet (an area and the ink along it, two areas,
two pieces of a gradient), every sample of the edge is in one or the other, so nothing of the page shows through. The
2D canvas smooths each shape on its own and lets up to a quarter of the page show there.

`WebGLRenderer` implements the engine's `Renderer` interface, plus `pixels(scene)` (the drawing alone, for the
bucket), `drawnSections`, `busy` and `stats`:

- the ink of a section is cut into convex polygons by the engine (`strokePolygons`: a quadrilateral between the
  tangents of each pair of discs, and at each point what those leave of its disc, its arcs replaced by chords within
  1/8 pixel), for each level of precision (a power of two of its scale), and placed on the screen by a matrix; a
  section that reaches more than 2^20 pixels away is cut to the screen first by the engine (`farOutline`), since the
  graphics card computes with single precision floats;
- the triangles of each section and level are kept on the graphics card (`meshes.ts`): an image sends it almost
  nothing. A mesh not drawn for 600 images, or drawn only in the image it was made for (a stroke being drawn), is
  taken off the card; its triangles stay in memory. When the view zooms, a section whose level is not made yet is
  drawn from the nearest one made (up to 2 coarser, 3 finer); `render` then makes the right ones for up to 4 ms after
  the image (`refine`), and `busy` says that another image will be better. `pixels` always draws every section at its
  own level;
- `stats` gives the time of an image, on the processor and on the card (when it can tell), averaged over 30 images,
  and the triangles, draw calls, vertices sent and meshes kept of the last one;
- `Painter` (`gl.ts`) draws in a multisampled buffer with as many samples as the card allows. The low 7 bits of the
  stencil number the objects: a sample is painted once per object, so a translucent stroke does not get darker where
  its pieces overlap, and the pieces of a stroke whose ink changes along it (`pieces.ts`) are drawn from the last,
  each covering the ones before, in one call (each vertex carries its paint). The high bit fills insides by the
  even-odd rule. Only translucent paints are blended: an opaque one covers every sample it touches, which is about
  three times as fast where much ink overlaps;
- an area with copies of ink (the ink of its borders, see the engine's `InkCopy`) sets the even-odd bit under its
  contours, clears it under each copy that cuts, then paints where it is still set (or only under the copies that
  add, if it has some). A copy is drawn from the very triangles of its stroke (the same points, the same level, the
  same pieces when the ink changes along it, the same matrix), so the area meets the stroke sample for sample: no
  page between them, and nothing of the area under a translucent stroke;
- the selected ink gets a ring of the selection colour, under the first selected stroke.

Then come the marks (`marks.ts`), in pixels of the screen: what a fill would fill, the frames of the selection and of
its groups, the marks of a held key, the rectangle being dragged, the brush and the swatch, and the band that marks a
background. Their straight lines lie on whole pixels and are a whole number of pixels thick, so that they stay sharp on
a dense screen.

Without WebGL 2, the constructor throws `WebGL2Unavailable`. When the graphics card is lost, `render` draws nothing and
`pixels` returns `null` until it comes back; then the renderer makes its buffers again and calls `onRestored`.

## Tests

`npm test` runs the tests in a headless Chromium (vitest's browser mode, with Playwright), where WebGL runs on the
processor (SwiftShader, 4 samples). The browser is kept in `node_modules`; after a fresh install, get it with
`npm run browsers -w @eurekanvas/renderer-webgl` (about 300 MB).
