# renderer-fabric

Draws eurekanvas strokes with [fabric.js](https://fabricjs.com) 7.

`FabricRenderer` implements the engine's `Renderer` interface on a fabric `StaticCanvas`:

- each section of a stroke becomes one fabric `Path`, built from the section's outline
  (`strokeOutline` in the engine) in the section's own local units;
- the path is kept for as long as the section object lives, and only its transformation changes with the
  camera (`util.applyTransformToObject`);
- which sections are drawn is decided by the engine (`selectDrawableSections`): see the precision limit of the
  browser's canvas in [docs/noyau.md](../../docs/noyau.md);
- each stroke is filled with its ink; a translucent stroke of several sections is drawn on a layer of its own
  first, so that it does not get darker where its sections overlap;
- a stroke whose ink changes along it is drawn in pieces, with a gradient along each capsule between two inks; when
  its opacity changes, as two opaque layers put on with "multiply" and "lighter", so that the opacities of
  overlapping pieces do not add up;
- the selected ink gets a ring of the selection colour, drawn under it, and the page has the colour of the scene.

The selection comes with the scene: fabric's own selection and controls are not used.
