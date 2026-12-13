# renderer-webgl

Draws eurekanvas drawings with WebGL 2, multisampled: where two shapes meet (an area and the ink along it, two areas,
two pieces of a gradient), every sample of the edge is in one or the other, so nothing of the page shows through. The
2D canvas smooths each shape on its own and lets up to a quarter of the page show there.

`WebGLRenderer` implements the engine's `Renderer` interface, plus `pixels(scene)` (the drawing alone, for the
bucket) and `drawnSections`:

- the ink of a section is cut into convex polygons by the engine (`strokePolygons`: one per capsule, its round ends
  replaced by chords within 1/16 pixel), kept with the section for each level of precision (a power of two of its
  scale), and placed on the screen by a matrix; a section that reaches more than 2^20 pixels away is cut to the screen
  first by the engine (`farOutline`), since the graphics card computes with single precision floats;
- `Painter` (`gl.ts`) draws in a multisampled buffer with as many samples as the card allows. The low 7 bits of the
  stencil number the objects: a sample is painted once per object, so a translucent stroke does not get darker where
  its capsules overlap, and the pieces of a stroke whose ink changes along it (`pieces.ts`) are drawn from the last,
  each covering the ones before. The high bit fills insides by the even-odd rule;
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
