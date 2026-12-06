# Drawing format: `eurekanvas/drawing`, version 3

A drawing is a list of objects, together with the view it was saved with and the colour of its page. An object is a stroke, or a group of objects handled as one, and any object may carry a transform that places it (turned, scaled, mirrored, moved). Each stroke is a complete `eurekanvas/stroke` document, specified in [stroke-format.md](./stroke-format.md), which keeps the coordinates it was drawn with; this document only adds the envelope, the groups, the transforms and the ink of the strokes around them.

The reference implementation is `drawingToJSON` / `drawingFromJSON` in [`packages/engine/src/drawing.ts`](../packages/engine/src/drawing.ts). zveceditor writes these documents in files ending with `.zvec.json`.

Version 3 has not been published yet and has no known reader outside this project, so it may still change before the first release.

## Example

```json
{
  "format": "eurekanvas/drawing",
  "version": 3,
  "view": {
    "center": { "x": "3/2^-4", "y": "-5/2^700" },
    "zLevel": 12,
    "factor": 1.5,
    "angle": 30,
    "mirror": false
  },
  "background": "#ffffff",
  "items": [
    { "format": "eurekanvas/stroke", "version": 1, "sections": ["..."], "color": "#ff0000", "opacity": 0.5 },
    {
      "transform": {
        "origin": { "x": "51/2^0", "y": "-3/2^1" },
        "position": { "x": "51/2^0", "y": "-3/2^1" },
        "zLevel": 0,
        "factor": 1,
        "angle": 90,
        "mirror": false
      },
      "group": [
        { "format": "eurekanvas/stroke", "version": 1, "sections": ["..."] },
        { "group": [{ "format": "eurekanvas/stroke", "version": 1, "sections": ["..."] }] }
      ]
    }
  ]
}
```

(The `"..."` stands for the sections of each stroke. Real documents contain them in full.)

## Fields

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `format` | string | Always `"eurekanvas/drawing"`. |
| `version` | integer | `3`. A reader must reject any version it does not know (see "Earlier versions" below). |
| `view.center` | object | The exact world point shown at the middle of the screen. `x` and `y` are dyadic strings, as in a stroke (`"<n>/2^<e>"`). |
| `view.zLevel` | integer | The integer part of the zoom, as in a stroke. |
| `view.factor` | number | The rest of the zoom: a positive, finite double. |
| `view.angle` | number | Optional, `0` when absent: how far the view is turned, in degrees. A finite double. |
| `view.mirror` | boolean | Optional, `false` when absent: whether the view shows the drawing in a mirror. |
| `background` | string | Optional, `"#ffffff"` when absent: the colour of the page, `"#rrggbb"` (hexadecimal digits in either case; a writer writes them in lowercase). |
| `items` | array | The objects, in drawing order: a later object is drawn over an earlier one. May be empty. |
| an object | object | Either a stroke, a valid `eurekanvas/stroke` document (it has a `format` field), or a group: an object with a `group` field and no `format` field. |
| `color` | string | Optional, on a stroke, `"#000000"` when absent: the colour of its ink, `"#rrggbb"` (as `background`) or `"transparent"`. |
| `opacity` | number | Optional, on a stroke, `1` when absent: the opacity of its ink, from 0 (invisible) to 1. |
| `inks` | array | Optional, on a stroke: where its ink changes along it. Each entry is `[section, point, color, opacity]`: from that point of that section on, the ink is this one (`color` and `opacity` as above). `color` and `opacity` then give the ink of the first point. The entries follow the stroke: a later section, or a later point of the same section. |
| `fill` | object | Optional, on a stroke: the ink of its inside, `{ "color": ..., "opacity": ... }` (`color` and `opacity` as above). |
| `group` | array | The objects of the group, in drawing order: at least one. Groups can be nested. |
| `transform` | object | Optional, on any object (stroke or group): where the object is placed. Without it, the object is where it was drawn. |
| `transform.origin` | object | The pivot: an exact point, in the coordinates the object was drawn with. `x` and `y` are dyadic strings. |
| `transform.position` | object | Where the pivot lands: an exact world point. `x` and `y` are dyadic strings. |
| `transform.zLevel` | integer | The integer part of the scale (see below). |
| `transform.factor` | number | The rest of the scale: a positive, finite double. |
| `transform.angle` | number | How far the object is turned, clockwise on the screen, in degrees. A finite double. |
| `transform.mirror` | boolean | Whether the object is mirrored, before it is turned. |

A reader ignores unknown extra fields, in the envelope, in groups and in strokes. Any change that is not backward compatible increases `version`.

## Meaning

- The view shows `scale = 2^zLevel * factor` screen pixels per world unit, with `view.center` at the middle of the screen. The size of the screen is not stored: a reader shows the same centre at the same scale on whatever screen it has.
- A writer writes `factor` in [1, 2). A reader accepts any positive, finite `factor` and brings it into [1, 2) by halving or doubling it while adding 1 to or subtracting 1 from `zLevel`. This keeps the scale unchanged and loses nothing, since a power of two is exact in a double.
- The view turns the drawing clockwise on the screen by `angle` degrees, around the middle of the screen: a world offset `(dx, dy)` from `view.center` appears at `(cos a · dx - sin a · dy, sin a · dx + cos a · dy) · scale` from the middle (the y axis points down, in the world as on the screen). A writer writes `angle` in [0, 360); a reader accepts any finite angle and brings it into [0, 360). Quarter turns (0, 90, 180, 270) use the exact values 0 and ±1 for the cosine and the sine. A reader of an earlier implementation ignores `angle` and shows the view straight, which loses no object: `angle` came in version 2 without changing it.
- With `mirror` true, the view also shows the drawing in a mirror: a world offset `(dx, dy)` first becomes `(dx, −dy)`, then is turned by `angle` as above, as in a transform (below). A view mirrored from left to right, its top still at the top, has an `angle` of 180. A reader of an earlier implementation ignores `mirror` and shows the view without it, which loses no object: `mirror` came in version 3 without changing it.
- A stroke with a `fill` has its inside drawn with that ink, under its line: its points, every section in order, make one polygon, closed by a segment from its last point to its first; a point is inside when a ray from it crosses that polygon an odd number of times (the even-odd rule). Its inside is placed as exactly as its line, at any depth. A reader that does not know `fill` ignores it, as an unknown field: the stroke is drawn without its inside.
- Where the ink of a stroke changes along it (`inks`), it is the ink of each point between two points, mixed in a straight line from the ink of one to the ink of the next: red, green, blue and opacity each (a transparent end has the colour of the other one, with no opacity). A writer gives the ink of every point of a glide, so that the mixing between two points is small.
- The page is filled with `background`. Each stroke is then filled with its `color` at its `opacity`, as one layer: where its own capsules or sections overlap, it gets no darker. Strokes are painted in drawing order, each over the ones before. A stroke whose colour is `transparent` or whose opacity is 0 is not seen, but it is still there (it can be selected). A reader of an earlier implementation ignores `background`, `color` and `opacity`, and draws black strokes on a white page, which loses no object: they came in version 3 without changing it.
- A group says that its objects are handled as one (selected, moved, copied together). Without a transform, it does not change how they are drawn: the drawing order of all strokes is the order in which they appear when the groups are flattened.
- A transform places a point `p` of its object at `position + 2^zLevel · factor · R(angle) · M · (p − origin)`, where `R(a) = [cos a, −sin a; sin a, cos a]` turns clockwise on the screen (as for the view), and `M` is `(x, y) → (x, −y)` when `mirror` is true, the identity otherwise. Only the difference `p − origin` is turned and scaled: a writer puts the pivot near the object, so that the rounding of the cosine and the sine stays relative to the size of the object, at any depth. Quarter turns use the exact values 0 and ±1. A writer writes `factor` in [1, 2) and `angle` in [0, 360); a reader brings them there as for the view.
- The transform of a group applies to its objects after their own transforms: a stroke inside groups is placed by its own transform, then by the one of its group, and so on outwards.
- World coordinates, local units and stroke geometry are defined in [stroke-format.md](./stroke-format.md).

## Rules

1. A reader must reject the document if any type in the table is wrong (a transform included), if a colour does not have the form given there, if an opacity is not between 0 and 1, if a `fill` is not an object with a colour and an opacity of these forms, if an entry of `inks` is not a point of its stroke or does not come after the one before, if a group is empty, or if any stroke is not a valid `eurekanvas/stroke` document under the rules of its own specification. A `color`, an `opacity` or `inks` on a group is an unknown field: it is ignored.
2. Strokes are independent: a stroke does not refer to another one.

## Earlier versions

- Version 2 had no transforms: its objects are where they were drawn. A reader of version 3 reads it as it is. A reader of version 2 would ignore the transforms of version 3 and draw the objects in the wrong place: that is why the version changed.
- Version 1 had no groups: instead of `items`, it had `strokes`, an array of stroke documents. A reader of version 3 should also read version 1, each stroke becoming an object of its own. zveceditor does.
