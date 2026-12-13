# Drawing format: `eurekanvas/drawing`, version 5

A drawing is a list of objects, together with the view it was saved with and the colour of its page. An object is a stroke, an area (a zone filled with one ink, without a line), or a group of objects handled as one, and any object may carry a transform that places it (turned, scaled, mirrored, moved). Each stroke is a complete `eurekanvas/stroke` document, specified in [stroke-format.md](./stroke-format.md), which keeps the coordinates it was drawn with; this document only adds the envelope, the areas, the groups, the transforms and the ink of the strokes around them.

The reference implementation is `drawingToJSON` / `drawingFromJSON` in [`packages/engine/src/drawing.ts`](../packages/engine/src/drawing.ts). zveceditor writes these documents in files ending with `.zvec.json`.

Versions 3 and 4 have not been published yet and have no known reader outside this project, so they may still change before the first release.

## Example

```json
{
  "format": "eurekanvas/drawing",
  "version": 5,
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
      "area": {
        "anchor": { "x": "-200/2^0", "y": "5/2^3" },
        "zLevel": 3,
        "contours": [
          [[0, 0], [160, 0], [160, 160], [0, 160]],
          { "anchor": { "x": "-150/2^0", "y": "7/2^0" }, "zLevel": 4, "points": [[0, 0], [120, 0], [60, 120]] }
        ],
        "copies": [
          { "anchor": { "x": "-41/2^0", "y": "5/2^3" }, "zLevel": 3, "points": [[0, 12, 4], [3, 40, 4.5], [1, 70, 4]] },
          {
            "anchor": { "x": "-200/2^0", "y": "-1/2^0" },
            "zLevel": 2,
            "points": [[10, 0, 6], [40, 0, 6]],
            "inks": [[0, "#000000", 1], [1, "#333333", 1]]
          }
        ]
      },
      "fill": { "color": "#cc3366", "opacity": 0.8 }
    },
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
| `version` | integer | `5`. A reader must reject any version it does not know (see "Earlier versions" below). |
| `view.center` | object | The exact world point shown at the middle of the screen. `x` and `y` are dyadic strings, as in a stroke (`"<n>/2^<e>"`). |
| `view.zLevel` | integer | The integer part of the zoom, as in a stroke. |
| `view.factor` | number | The rest of the zoom: a positive, finite double. |
| `view.angle` | number | Optional, `0` when absent: how far the view is turned, in degrees. A finite double. |
| `view.mirror` | boolean | Optional, `false` when absent: whether the view shows the drawing in a mirror. |
| `background` | string | Optional, `"#ffffff"` when absent: the colour of the page, `"#rrggbb"` (hexadecimal digits in either case; a writer writes them in lowercase). |
| `items` | array | The objects, in drawing order: a later object is drawn over an earlier one. May be empty. |
| an object | object | A stroke, a valid `eurekanvas/stroke` document (it has a `format` field); an area: an object with an `area` field and no `format` field; or a group: an object with a `group` field and neither `format` nor `area`. |
| `color` | string | Optional, on a stroke, `"#000000"` when absent: the colour of its ink, `"#rrggbb"` (as `background`) or `"transparent"`. |
| `opacity` | number | Optional, on a stroke, `1` when absent: the opacity of its ink, from 0 (invisible) to 1. |
| `inks` | array | Optional, on a stroke: where its ink changes along it. Each entry is `[section, point, color, opacity]`: from that point of that section on, the ink is this one (`color` and `opacity` as above). `color` and `opacity` then give the ink of the first point. The entries follow the stroke: a later section, or a later point of the same section. |
| `fill` | object | Optional, on a stroke: the ink of its inside, `{ "color": ..., "opacity": ... }` (`color` and `opacity` as above). |
| `area.anchor` | object | Where the points of the area are measured from: an exact point. `x` and `y` are dyadic strings. |
| `area.zLevel` | integer | The level whose local units the points are in, as in a section of a stroke: a local unit is `2^-zLevel` world units. |
| `area.contours` | array | At least one contour; each contour is an array of at least 3 points `[x, y]`, finite numbers: offsets from `area.anchor`, in local units; or an object `{ "anchor", "zLevel", "points", "transform"? }`, the same array of points measured from its own anchor, in the local units of its own level, and placed by its own transform when it has one. |
| `area.copies` | array | Optional: copies of pieces of the ink of strokes (see "Meaning"), not empty. Each one is an object with `anchor` (an exact point), `zLevel` (an integer) and `points`, at least one point `[x, y, width]`, finite, the width positive, as the points of a section of a stroke; but its first point need not be at its anchor. |
| `area.copies[].inks` | array | Optional: where the ink of the stroke changes along the copy, as entries `[point, color, opacity]`: the first at point 0, each at a point after the one before, from that point on. |
| `area.copies[].add` | boolean | Optional: `true`, or absent. |
| `area.copies[].transform` | object | Optional: where the copy is put inside the area, as the `transform` of an object. |
| `fill` | object | Required, on an area: its ink, as the `fill` of a stroke. |
| `group` | array | The objects of the group, in drawing order: at least one. Groups can be nested. |
| `transform` | object | Optional, on any object (stroke, area or group): where the object is placed. Without it, the object is where it was drawn. |
| `transform.origin` | object | The pivot: an exact point, in the coordinates the object was drawn with. `x` and `y` are dyadic strings. |
| `transform.position` | object | Where the pivot lands: an exact world point. `x` and `y` are dyadic strings. |
| `transform.zLevel` | integer | The integer part of the scale (see below). |
| `transform.factor` | number | The rest of the scale: a positive, finite double. |
| `transform.angle` | number | How far the object is turned, clockwise on the screen, in degrees. A finite double. |
| `transform.mirror` | boolean | Whether the object is mirrored, before it is turned. |

A reader ignores unknown extra fields, in the envelope, in groups, in areas and in strokes. Any change that is not backward compatible increases `version`.

## Meaning

- The view shows `scale = 2^zLevel * factor` screen pixels per world unit, with `view.center` at the middle of the screen. The size of the screen is not stored: a reader shows the same centre at the same scale on whatever screen it has.
- A writer writes `factor` in [1, 2). A reader accepts any positive, finite `factor` and brings it into [1, 2) by halving or doubling it while adding 1 to or subtracting 1 from `zLevel`. This keeps the scale unchanged and loses nothing, since a power of two is exact in a double.
- The view turns the drawing clockwise on the screen by `angle` degrees, around the middle of the screen: a world offset `(dx, dy)` from `view.center` appears at `(cos a · dx - sin a · dy, sin a · dx + cos a · dy) · scale` from the middle (the y axis points down, in the world as on the screen). A writer writes `angle` in [0, 360); a reader accepts any finite angle and brings it into [0, 360). Quarter turns (0, 90, 180, 270) use the exact values 0 and ±1 for the cosine and the sine. A reader of an earlier implementation ignores `angle` and shows the view straight, which loses no object: `angle` came in version 2 without changing it.
- With `mirror` true, the view also shows the drawing in a mirror: a world offset `(dx, dy)` first becomes `(dx, −dy)`, then is turned by `angle` as above, as in a transform (below). A view mirrored from left to right, its top still at the top, has an `angle` of 180. A reader of an earlier implementation ignores `mirror` and shows the view without it, which loses no object: `mirror` came in version 3 without changing it.
- A stroke with a `fill` has its inside drawn with that ink, under its line: its points, every section in order, make one polygon, closed by a segment from its last point to its first; a point is inside when a ray from it crosses that polygon an odd number of times (the even-odd rule). Its inside is placed as exactly as its line, at any depth. A reader that does not know `fill` ignores it, as an unknown field: the stroke is drawn without its inside.
- An area is drawn with its `fill`, as one layer, in its place in the drawing order: each contour is closed by a segment from its last point to its first, and a point is inside when a ray from it crosses the contours an odd number of times (the even-odd rule): a contour inside another makes a hole, two contours apart make two islands. Its point `(x, y)` is at `anchor + 2^-zLevel · (x, y)` exactly, as a point of a section, before its transform. It has no line: it is selected by its inside only. A contour with its own `anchor` and `zLevel` has its point `(x, y)` at `anchor + 2^-zLevel · (x, y)` with those, placed by its own `transform` if it has one (with the same fields as the transform of an object), then by the transforms of its area: a hole that follows the inside of a stroke in a turned group is placed as that stroke is.
- The copies of an area take the ink of the strokes along its edge away from it: the area is not painted where the ink of a copy without `add` is. If some copies have `add`, the area is painted only where the ink of one of them is (and inside its contours, and not under a copy without `add`). The ink of a copy is that of a section with its points, drawn as a stroke is (capsules from point to point, the width going evenly from one to the next), placed by its `transform` and then by the transforms of its area: a copy of the points of a stroke, from the same anchor at the same level, covers exactly what that piece of the stroke covers, at any depth, so the area meets the stroke without a gap. A copy of a stroke whose ink changes along it gives where it changes (`inks`), so that a reader that cuts such a stroke into pieces of one ink cuts the copy as it cuts the stroke; the colours themselves are not drawn. Copies are not drawn themselves, and are not selected.
- Where the ink of a stroke changes along it (`inks`), it is the ink of each point between two points, mixed in a straight line from the ink of one to the ink of the next: red, green, blue and opacity each (a transparent end has the colour of the other one, with no opacity). A writer gives the ink of every point of a glide, so that the mixing between two points is small.
- The page is filled with `background`. Each stroke is then filled with its `color` at its `opacity`, as one layer: where its own capsules or sections overlap, it gets no darker. Strokes are painted in drawing order, each over the ones before. A stroke whose colour is `transparent` or whose opacity is 0 is not seen, but it is still there (it can be selected). A reader of an earlier implementation ignores `background`, `color` and `opacity`, and draws black strokes on a white page, which loses no object: they came in version 3 without changing it.
- A group says that its objects are handled as one (selected, moved, copied together). Without a transform, it does not change how they are drawn: the drawing order of all strokes is the order in which they appear when the groups are flattened.
- A transform places a point `p` of its object at `position + 2^zLevel · factor · R(angle) · M · (p − origin)`, where `R(a) = [cos a, −sin a; sin a, cos a]` turns clockwise on the screen (as for the view), and `M` is `(x, y) → (x, −y)` when `mirror` is true, the identity otherwise. Only the difference `p − origin` is turned and scaled: a writer puts the pivot near the object, so that the rounding of the cosine and the sine stays relative to the size of the object, at any depth. Quarter turns use the exact values 0 and ±1. A writer writes `factor` in [1, 2) and `angle` in [0, 360); a reader brings them there as for the view.
- The transform of a group applies to its objects after their own transforms: a stroke inside groups is placed by its own transform, then by the one of its group, and so on outwards.
- World coordinates, local units and stroke geometry are defined in [stroke-format.md](./stroke-format.md).

## Rules

1. A reader must reject the document if any type in the table is wrong (a transform included), if a colour does not have the form given there, if an opacity is not between 0 and 1, if a `fill` is not an object with a colour and an opacity of these forms, if an entry of `inks` is not a point of its stroke or does not come after the one before, if an area has no contour, a contour of fewer than 3 points, a point that is not two finite numbers, or no `fill`, if its `copies` is empty or a copy has no point, a point that is not three finite numbers with a positive width, an `add` other than `true`, or `inks` that do not start at point 0 or do not go forward along its points, if a group is empty, or if any stroke is not a valid `eurekanvas/stroke` document under the rules of its own specification. A `color`, an `opacity` or `inks` on a group is an unknown field: it is ignored.
2. Objects are independent: a stroke or an area does not refer to another one.

## Earlier versions

- Version 4 had neither copies of ink nor contours with their own anchor. A reader of version 5 reads it as it is (and ignores `copies` there, an unknown field then). A reader of version 4 would reject a contour that is an object, and paint an area over the ink of its borders: that is why the version changed.
- Version 3 had no areas. A reader of version 4 reads it as it is. A reader of version 3 would take an area for an invalid stroke and reject the whole document: that is why the version changed.
- Version 2 had no transforms: its objects are where they were drawn. A reader of version 3 reads it as it is. A reader of version 2 would ignore the transforms of version 3 and draw the objects in the wrong place: that is why the version changed.
- Version 1 had no groups: instead of `items`, it had `strokes`, an array of stroke documents. A reader of version 3 should also read version 1, each stroke becoming an object of its own. zveceditor does.
