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

The marks (selection frame, handles, rectangle, brush, previews) are still drawn by `renderer-fabric`, on a
transparent canvas over this one.

## Tests

`npm test` runs the tests in a headless Chromium (vitest's browser mode, with Playwright), where WebGL runs on the
processor (SwiftShader, 4 samples). The browser is kept in `node_modules`; after a fresh install, get it with
`npm run browsers -w @eurekanvas/renderer-webgl` (about 300 MB).
