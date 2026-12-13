import { type Drawing, type ScreenPoint, type Viewport, drawingFromJSON, drawingToJSON, log2Scale } from "@eurekanvas/engine";
import { colorName, describeInk } from "./ink";
import { type RenderStats, WebGL2Unavailable, WebGLRenderer } from "@eurekanvas/renderer-webgl";
import { buttonChanges, describePen, drawingFileName, nextPen, parseStoredBrushWidth, parseStoredBucket, parseStoredInk, parseStoredPen, parseStoredTint, stepPen } from "./controls";
import { Editor, type FillReport, type InkKey, type Modifiers, type Pen, type SelectionReport } from "./editor";
import { keepUnreadable, loadAutosave, saveAutosave } from "./storage";
import type { TileJob, TileResult } from "./bucket-tile";
import { showUnsupported } from "./unsupported";

const canvas = document.getElementById("canvas") as HTMLCanvasElement | null;
const hud = document.getElementById("hud");
const message = document.getElementById("message");
if (!canvas || !hud || !message) throw new Error("the page is missing #canvas, #hud or #message");

function windowViewport(): Viewport {
  return { width: Math.max(1, window.innerWidth), height: Math.max(1, window.innerHeight) };
}

const editor = new Editor(windowViewport());
// the drawing and its marks; without WebGL 2, a message instead of the page, and nothing else starts
let renderer: WebGLRenderer;
try {
  renderer = new WebGLRenderer(canvas, editor.viewport, { onRestored: () => invalidate() });
} catch (error) {
  if (error instanceof WebGL2Unavailable) showUnsupported(document);
  throw error;
}
// the bucket finds its zones on the pixels of the drawing, drawn alone; the whole scene is drawn again right after
editor.setPixelSource((scene) => renderer.pixels(scene));

// The pen: smooth by default, and the choice is remembered by the browser (the page works without it).
const PEN_STORAGE_KEY = "zveceditor.pen";
function storedPen(): Pen {
  try {
    return parseStoredPen(localStorage.getItem(PEN_STORAGE_KEY));
  } catch {
    return parseStoredPen(null);
  }
}
function choosePen(pen: Pen): void {
  editor.setPen(pen);
  showMessage(describePen(editor.pen));
  try {
    localStorage.setItem(PEN_STORAGE_KEY, JSON.stringify(editor.pen));
  } catch {
    // not remembered, that is all
  }
}
editor.setPen(storedPen());

// The thickness of the brush is remembered the same way.
const BRUSH_STORAGE_KEY = "zveceditor.brushWidth";
try {
  editor.setBrushWidth(parseStoredBrushWidth(localStorage.getItem(BRUSH_STORAGE_KEY)));
} catch {
  // not remembered: the default one
}
function brushChanged(): void {
  showMessage(`brush ${Number(editor.brushWidth.toFixed(1))} px`);
  try {
    localStorage.setItem(BRUSH_STORAGE_KEY, String(editor.settledBrushWidth));
  } catch {
    // not remembered, that is all
  }
}

// How the wheel zooms, at once or animated, is remembered the same way.
const ZOOM_MODE_STORAGE_KEY = "zveceditor.zoomMode";
try {
  if (localStorage.getItem(ZOOM_MODE_STORAGE_KEY) === "animated") editor.setZoomMode("animated");
} catch {
  // not remembered: at once
}

// The tolerances of the bucket are remembered the same way.
const BUCKET_STORAGE_KEY = "zveceditor.bucket";
try {
  const { gap, colour } = parseStoredBucket(localStorage.getItem(BUCKET_STORAGE_KEY));
  editor.setBucketGap(gap);
  editor.setBucketColour(colour);
} catch {
  // not remembered: the defaults
}

// The ink of the brush, and the general ink, are remembered the same way.
const INK_STORAGE_KEY = "zveceditor.ink";
const GENERAL_INK_STORAGE_KEY = "zveceditor.generalInk";
try {
  const [stored, storedGeneral] = [localStorage.getItem(INK_STORAGE_KEY), localStorage.getItem(GENERAL_INK_STORAGE_KEY)];
  editor.setInk(parseStoredInk(stored), parseStoredTint(stored));
  editor.setGeneralInk(parseStoredInk(storedGeneral), parseStoredTint(storedGeneral));
} catch {
  // not remembered: black
}
function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // not remembered, that is all
  }
}
function brushInkChanged(): void {
  showMessage(`brush ink: ${describeInk(editor.ink)}`);
  remember(INK_STORAGE_KEY, JSON.stringify({ ...editor.ink, ...editor.inkTint }));
}
function generalInkChanged(): void {
  showMessage(`ink: ${describeInk(editor.generalInk)}`);
  remember(GENERAL_INK_STORAGE_KEY, JSON.stringify({ ...editor.generalInk, ...editor.generalTint }));
}

// The page shows nothing but the drawing. A message appears at the bottom for a moment; a warning that
// something may be lost stays until it is clicked or Escape is pressed.
const MESSAGE_DURATION = 3000; // milliseconds
let messageTimer: ReturnType<typeof setTimeout> | undefined;
function showMessage(text: string, kind: "info" | "warning" = "info"): void {
  clearTimeout(messageTimer);
  message!.textContent = text;
  message!.className = kind;
  message!.hidden = false;
  if (kind === "info") messageTimer = setTimeout(hideMessage, MESSAGE_DURATION);
}
function hideMessage(): void {
  clearTimeout(messageTimer);
  message!.hidden = true;
}
message.addEventListener("click", hideMessage);
function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function objects(count: number): string {
  return count === 1 ? "1 object" : `${count} objects`;
}
function bringsBack(count: number): string {
  return count === 1 ? "Ctrl+Z brings it back" : "Ctrl+Z brings them back";
}
function showSelected(report: SelectionReport): void {
  const hidden = report.notVisible > 0 ? ` (${report.notVisible} not visible)` : "";
  showMessage(`${objects(report.count)} selected${hidden}`);
}

// The panel at the top left (zoom, statistics, pen, help) is hidden unless H shows it; the choice is remembered.
const PANEL_STORAGE_KEY = "zveceditor.panel";
function showPanel(shown: boolean): void {
  hud!.hidden = !shown;
  try {
    localStorage.setItem(PANEL_STORAGE_KEY, shown ? "shown" : "hidden");
  } catch {
    // not remembered, that is all
  }
  invalidate();
}
try {
  hud.hidden = localStorage.getItem(PANEL_STORAGE_KEY) !== "shown";
} catch {
  hud.hidden = true;
}

function drawingText(): string {
  return JSON.stringify(drawingToJSON({ items: editor.items, view: editor.camera, background: editor.background }));
}

// The automatic save, in the browser: the drawing and its view come back when the page opens again. Nothing is
// saved before the saved drawing has been read, or the empty page would overwrite it.
const AUTOSAVE_DELAY = 500; // milliseconds after the last change
let autosave: "loading" | "on" | "off" = "loading";
let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
let lastSaved: string | null = null;

/** The strokes or the view changed: save them once the changes stop for a moment. */
function changed(): void {
  if (autosave !== "on") return;
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(saveNow, AUTOSAVE_DELAY);
}

function saveNow(): void {
  clearTimeout(autosaveTimer);
  if (autosave !== "on") return;
  const text = drawingText();
  if (text === lastSaved) return;
  saveAutosave(text).then(
    () => void (lastSaved = text),
    (error: unknown) => {
      autosave = "off";
      showMessage(`automatic save stopped: ${reason(error)}. Save a file with Ctrl+S.`, "warning");
    },
  );
}

async function restoreAutosave(): Promise<void> {
  let text: string | null;
  try {
    text = await loadAutosave();
  } catch (error) {
    autosave = "off"; // no IndexedDB: the page works without the automatic save
    showMessage(`no automatic save in this browser (${reason(error)}): save a file with Ctrl+S.`, "warning");
    return;
  }
  if (text !== null) {
    try {
      editor.restore(drawingFromJSON(JSON.parse(text)));
      lastSaved = text;
    } catch (error) {
      try {
        const key = await keepUnreadable(text, new Date());
        showMessage(`the saved drawing could not be read (${reason(error)}): it is kept aside as "${key}".`, "warning");
      } catch {
        autosave = "off"; // never overwrite a drawing that could not be kept aside
        showMessage(`the saved drawing could not be read (${reason(error)}): automatic save stopped, so as not to overwrite it.`, "warning");
        return;
      }
    }
  }
  autosave = "on";
  changed(); // strokes drawn while the saved drawing was loading
  invalidate();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveNow();
});

// Files: Ctrl+S downloads a copy of the drawing, Ctrl+O adds the strokes of a file to the drawing.
function saveFile(): void {
  const name = drawingFileName(new Date());
  const url = URL.createObjectURL(new Blob([drawingText()], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link); // older Firefox only follows a link that is in the page
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // once the download has surely started
  showMessage(`saved ${name} (${objects(editor.items.length)})`);
}

function openText(name: string, text: string): void {
  let drawing: Drawing;
  try {
    drawing = drawingFromJSON(JSON.parse(text));
  } catch (error) {
    showMessage(`could not open ${name}: ${reason(error)}`);
    return;
  }
  if (!editor.addDrawing(drawing)) {
    showMessage(`could not open ${name} while drawing: release the button, then open it again`);
    return;
  }
  showMessage(`opened ${name}: ${objects(drawing.items.length)} added (Ctrl+Z removes them)`);
  changed();
  invalidate();
}

const fileInput = document.createElement("input");
fileInput.type = "file";
fileInput.accept = ".json,application/json";
fileInput.hidden = true;
document.body.append(fileInput);
fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  fileInput.value = ""; // so that the same file can be opened again
  if (!file) return;
  file.text().then(
    (text) => openText(file.name, text),
    (error: unknown) => showMessage(`could not read ${file.name}: ${reason(error)}`),
  );
});

// The clipboard of the system, in the format of the drawings. A browser only gives it without asking in these events,
// which is why pasting into a group (Ctrl+Alt+V, which is not one of them) takes the last copy made in this page.
document.addEventListener("copy", (event) => {
  const copy = editor.copySelection();
  if (copy === null) return; // nothing selected: the clipboard stays as it is
  event.clipboardData?.setData("text/plain", JSON.stringify(drawingToJSON(copy)));
  event.preventDefault();
  showMessage(`copied ${objects(copy.items.length)}`);
});

document.addEventListener("cut", (event) => {
  const copy = editor.cutSelection();
  if (copy === null) return;
  event.clipboardData?.setData("text/plain", JSON.stringify(drawingToJSON(copy)));
  event.preventDefault();
  showMessage(`cut ${objects(copy.items.length)} (${bringsBack(copy.items.length)})`);
  changed();
  invalidate();
});

document.addEventListener("paste", (event) => {
  let drawing: Drawing;
  try {
    drawing = drawingFromJSON(JSON.parse(event.clipboardData?.getData("text/plain") ?? ""));
  } catch {
    showMessage("the clipboard holds no drawing");
    return;
  }
  const count = editor.pasteDrawing(drawing);
  if (count === 0) {
    showMessage("nothing to paste now: release the button, then paste again");
    return;
  }
  showMessage(`pasted ${objects(count)} (Ctrl+Z removes ${count === 1 ? "it" : "them"})`);
  changed();
  invalidate();
});

function pasteIntoGroup(): void {
  const result = editor.pasteIntoGroup();
  if (result === "nothingCopied") {
    showMessage("nothing was copied in this page yet");
  } else if (result === "noGroup") {
    showMessage("select a group or a part to paste into");
  } else if (result > 0) {
    showMessage(`pasted ${objects(result)} into the group (Ctrl+Z removes ${result === 1 ? "it" : "them"})`);
    changed();
    invalidate();
  }
}

// The zone of the bucket grows beyond the screen tile after tile: each tile is drawn here, in a frame (the screen is
// drawn again just after), and found by the worker, beside the page, which stays smooth.
const bucketWorker = new Worker(new URL("./bucket-worker.ts", import.meta.url), { type: "module" });
let tileRunning = false;
function growTiles(): void {
  if (tileRunning || !editor.growing) return;
  const job: TileJob | null = editor.growthJob();
  if (job !== null) {
    tileRunning = true;
    bucketWorker.postMessage(job, [job.raster.data.buffer]);
    return;
  }
  const stopped = editor.takeFillReport(); // the drawing changed, or its pixels could not be had
  if (stopped !== null) showMessage(fillMessage(stopped));
}
bucketWorker.onmessage = (event: MessageEvent<TileResult>) => {
  tileRunning = false;
  const report = editor.growthResult(event.data);
  if (report !== null) {
    editor.takeFillReport(); // told here
    showMessage(fillMessage(report));
  } else if (editor.growing) showMessage(growingMessage());
  changed();
  invalidate();
};
bucketWorker.onerror = (event) => {
  tileRunning = false;
  console.error("the bucket worker failed", event);
  editor.cancel();
  const stopped = editor.takeFillReport();
  if (stopped !== null) showMessage(fillMessage(stopped), "warning");
  invalidate();
};

// Frames are drawn at most once per animation frame, and only when something changed.
let frameRequested = false;
function invalidate(): void {
  if (frameRequested) return;
  frameRequested = true;
  requestAnimationFrame((now) => {
    frameRequested = false;
    const glided = editor.isZoomAnimating;
    const gliding = editor.tick(now); // the view gliding to the zoom of the notches, when it is animated
    growTiles();
    const scene = editor.scene;
    renderer.render(scene);
    updateCursor();
    if (!hud!.hidden) updateHud();
    if (gliding || renderer.busy) invalidate(); // the ink of some sections is still being made at their level
    else if (glided) changed(); // the view where the glide ended, saved
  });
}

// The cursor shows when the left button would take an object. `pointer` is where the pointer is over the
// canvas, or `null` when it is outside.
let pointer: ScreenPoint | null = null;
function updateCursor(): void {
  const over = buttonsDown === 0 && pointer !== null && editor.pointsAtObject(pointer);
  canvas!.style.cursor = editor.isCarrying ? "grabbing" : over ? "pointer" : "";
}

/** How fast the last images were drawn: by the processor and the graphics card, and how much. */
function describeSpeed(speed: RenderStats, busy: boolean): string {
  const gpu = speed.gpu === null ? "graphics card: cannot tell" : `graphics card ${speed.gpu.toFixed(1)} ms`;
  const thousands = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : `${n}`);
  return `image: processor ${speed.cpu.toFixed(1)} ms · ${gpu} (average of 30) · ${thousands(Math.round(speed.triangles))} triangles in ${speed.draws} draws · ${thousands(speed.uploaded)} vertices sent · ${speed.meshes} meshes kept${busy ? " · refining" : ""}`;
}

function updateHud(): void {
  const { camera } = editor;
  const stats = editor.stats;
  hud!.textContent = [
    `zoom 2^${log2Scale(camera).toFixed(2)}   (level ${camera.zLevel}, factor ${camera.factor.toFixed(3)})   angle ${Number(camera.angle.toFixed(2))}°${camera.mirror ? "   mirrored" : ""}`,
    `objects ${editor.items.length} · selected ${editor.selection.size} · strokes ${stats.strokes} · sections ${stats.sections} · points ${stats.points} · drawn sections ${renderer.drawnSections} · ${renderer.samples} samples a pixel`,
    describeSpeed(renderer.stats, renderer.busy),
    describePen(editor.pen, editor.ropeNow),
    `brush: ${Number(editor.brushWidth.toFixed(1))} px   (hold ² and B, turn the wheel; tap S while drawing: for this stroke only)`,
    `brush ink: ${describeInk(editor.ink)}   ink: ${describeInk(editor.generalInk)}   page: ${colorName(editor.background)}`,
    `automatic save in this browser: ${autosave}`,
    ``,
    `draw: hold ² (the key left of 1), then the left button; the strokes drawn while ² stays held make one object`,
    `select: left button (Shift: add or remove, Ctrl: the object below)    deselect: Escape or a click on empty space`,
    `alter a part of a group without breaking it: Alt + click goes one level down, Shift + Alt + click one level up; then move, turn, scale or delete it`,
    `move: drag an object, or the arrows (Shift: 10 pixels; nothing selected: the view)    Escape while dragging: everything back    the wheel while holding carries it in depth (Shift: by powers of 2)`,
    `change the scale of the selection: hold S and turn the wheel, or S + left button, away from its middle or towards it (Shift: by 2)`,
    `hold R, S or F with a selection: marks show what they do    F + left button on a double arrow: mirror the selection along it`,
    `fill: hold ², then F (the preview shows what would be filled), left button: the closed stroke around the pointer takes the ink of the brush (transparent: no fill)    the wheel: the fill tool`,
    `  bucket (².F, then the wheel): left button: an area of the zone around the pointer, as seen on the screen, over everything    B + wheel: the widest gap closed (0 to 32 px), C + wheel: how far a colour may be (by 5 %)`,
    `rectangle: drag from empty space, or Shift + drag from anywhere (it adds); left to right takes what is inside, right to left what it touches`,
    `select all: Ctrl+A    what touches the screen: Space + Ctrl+A    delete: Delete    group: Shift+G    ungroup: Shift+B`,
    `zoom: wheel (also while drawing; Shift: by exactly 2; M: at once or animated)    move the view: right or middle button, or Space + left button`,
    `turn the view: with nothing selected, hold R and move the mouse around the middle (Shift: 15° steps)    R+Shift+H / R+Shift+G, or R+H / R+G with nothing selected: a quarter turn    R + release Space: straight`,
    `turn the selection: R + left button, around its middle (Shift: 15° steps)    R+H / R+G: a quarter turn    R + release Space: each object straight on the screen`,
    `mirror the selection: F+H (left and right)    F+V (top and bottom)    F + release Space: each object the right way and straight`,
    `mirror the view: F+Shift+H / F+Shift+V, or F+H / F+V with nothing selected    F + release Space: the right way and straight`,
    `copy, cut, paste: Ctrl+C, Ctrl+X, Ctrl+V    paste the last copy into the selected group: Ctrl+Alt+V`,
    `ink: hold C (colours), X (hue), W (lightness) or V (opacity) and turn the wheel    tap C: take the ink under the pointer`,
    `  with ² held: the ink of the brush (while drawing, the stroke goes on with the new ink); without: the general ink, given to the selection, or else to the object under the pointer`,
    `  C + right button: give the general ink to the object under the pointer (on the bare page: to the page)    page: hold B, then C, X or W, and turn the wheel`,
    `undo: Ctrl+Z (while ² is held: the last stroke)  reset the view: 0    clear: K (Ctrl+Z brings it back)`,
    `save a file: Ctrl+S    open a file (adds to the drawing): Ctrl+O    show or hide this panel: H`,
  ].join("\n");
}

function position(event: MouseEvent): ScreenPoint {
  const box = canvas!.getBoundingClientRect();
  return { x: event.clientX - box.left, y: event.clientY - box.top };
}

// Which buttons were down at the last pointer event. A second mouse button pressed while another is down
// does not send a `pointerdown`, only a `pointermove` with another `buttons` mask: so the buttons are
// compared at every pointer event.
let buttonsDown = 0;
function syncButtons(buttons: number, p: ScreenPoint, time: number, modifiers: Modifiers = {}): void {
  for (const change of buttonChanges(buttonsDown, buttons)) {
    if (change.pressed) {
      editor.pointerDown(p, change.button, time, modifiers);
    } else {
      const report = editor.pointerUp(change.button);
      if (report) showSelected(report); // a rectangle was released
    }
  }
  buttonsDown = buttons;
}

canvas.addEventListener("pointerdown", (event) => {
  event.preventDefault();
  if (inkKeyHeld()) inkKeyUsed = true; // a button pressed: releasing C is not a tap
  try {
    // keeps the events coming when the pointer leaves the window; it throws if the pointer is already gone
    canvas.setPointerCapture(event.pointerId);
  } catch {
    // drawing still works without the capture
  }
  syncButtons(event.buttons, position(event), event.timeStamp, { shift: event.shiftKey, alt: event.altKey, ctrl: event.ctrlKey || event.metaKey });
  const mirrored = editor.takeMirror(); // F + left button on a double arrow
  if (mirrored !== null) showMessage(mirroredMessage(mirrored));
  const filled = editor.takeFillReport(); // ² + F + left button
  if (filled !== null) {
    showMessage(fillMessage(filled));
    changed();
  }
  if (event.altKey && editor.selection.size > 0 && editor.depth.levels > 1) showMessage(`level ${editor.depth.level} of ${editor.depth.levels}`);
  invalidate();
});

canvas.addEventListener("pointermove", (event) => {
  // the browser merges the pointer positions of one frame: ask for all of them to draw a finer stroke
  const events = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
  for (const each of events.length > 0 ? events : [event]) {
    const p = position(each);
    syncButtons(each.buttons, p, each.timeStamp);
    editor.pointerMove(p, each.timeStamp, { shift: each.shiftKey });
  }
  const gesture = editor.selectionGesture; // the angle or the scale, while the pointer turns or scales the selection
  if (gesture !== null) showMessage(gesture);
  pointer = position(event);
  if (editor.isMovingView || editor.isTurningView) changed();
  invalidate();
});

canvas.addEventListener("pointerleave", () => {
  pointer = null;
  editor.pointerLeft();
  updateCursor();
  invalidate();
});

function release(event: PointerEvent): void {
  if (canvas!.hasPointerCapture(event.pointerId)) canvas!.releasePointerCapture(event.pointerId);
  syncButtons(event.type === "pointercancel" ? 0 : event.buttons, position(event), event.timeStamp);
  changed();
  invalidate();
}
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);

canvas.addEventListener("contextmenu", (event) => event.preventDefault());

canvas.addEventListener(
  "wheel",
  (event) => {
    event.preventDefault();
    // a notch is about 100 pixels; Firefox may report lines (about 3 per notch) or pages
    const unit = event.deltaMode === 1 ? 100 / 3 : event.deltaMode === 2 ? 800 : 1;
    // with Shift, browsers may turn the wheel into a sideways scroll
    const delta = event.shiftKey && event.deltaY === 0 ? event.deltaX : event.deltaY;
    const width = editor.brushWidth;
    const { ink, generalInk, background } = editor;
    if (inkKeyHeld()) inkKeyUsed = true; // the wheel turned: releasing C is not a tap
    editor.wheel(position(event), delta * unit, { shift: event.shiftKey });
    if (editor.isFilling) {
      showMessage(fillToolMessage());
      remember(BUCKET_STORAGE_KEY, JSON.stringify({ gap: editor.bucketGap, colour: editor.bucketColour }));
    }
    if (editor.brushWidth !== width) brushChanged();
    if (editor.ink !== ink) brushInkChanged();
    if (editor.generalInk !== generalInk) generalInkChanged();
    if (editor.background !== background) showMessage(`page: ${colorName(editor.background)}`);
    changed();
    invalidate();
  },
  { passive: false },
);

// Space and A are followed for Space + Ctrl+A (selects what touches the screen), pressed in any order. R is the
// turning key: while it is held, the mouse turns the view, and H, G and Space do something else. F is the
// mirror key: with H or V, it mirrors the selection, or the view; with Space, it puts them back the right way.
let spaceDown = false;
let aDown = false;
let rDown = false;
let fDown = false;

// The keys of the ink, read by their place: C, X and V are at the same place on French and English keyboards, and
// the key on the left of X (W on a French keyboard, Z on an English one) changes the lightness. A tap on C, with
// nothing else during the press, is the pipette.
const INK_KEY_CODES: Readonly<Record<string, InkKey>> = { KeyC: "color", KeyX: "hue", KeyV: "opacity", KeyZ: "lightness" };
const inkKeysDown = new Set<string>();
let inkKeyUsed = false;
function inkKeyHeld(): boolean {
  return inkKeysDown.size > 0;
}

/** The objects changed: save them and draw them again. */
/** What the fill tool is, and what it does. */
function fillToolMessage(): string {
  if (editor.fillTool === "stroke") return "fill: stroke   (left button: fill the closed stroke around the pointer)";
  const tolerances = `gaps ${editor.bucketGap} px, colours ${Math.round(editor.bucketColour * 100)} %`;
  if (editor.fillTool === "holes") {
    return `fill: bucket with holes   ${tolerances}   (left button: an area of the zone around the pointer, with holes where the details in it are; B + wheel: gaps, C + wheel: colours)`;
  }
  return `fill: bucket   ${tolerances}   (left button: an area of the zone around the pointer; B + wheel: gaps, C + wheel: colours)`;
}

/** What the bucket says while its zone grows beyond the screen. */
function growingMessage(): string {
  const tiles = editor.grownTiles;
  return `area: growing beyond the screen${tiles > 0 ? `, ${tiles} screen${tiles === 1 ? "" : "s"} so far` : ""} (Escape stops it, Ctrl+Z removes it)`;
}

/** What the bucket says of a zone that grew beyond the screen. */
function grownMessage(grown: { readonly tiles: number; readonly pixelTiles: number; readonly beyond: boolean; readonly stopped: boolean }): string {
  const over = `, over ${grown.tiles} screen${grown.tiles === 1 ? "" : "s"}`;
  const pixels = grown.pixelTiles === 0 ? "" : `, ${grown.pixelTiles} of them with its edge along the pixels`;
  const beyond = grown.beyond ? ", cut where it leaves the drawing (it would go on forever)" : "";
  const stopped = grown.stopped ? ", stopped before its end" : "";
  return `${over}${pixels}${beyond}${stopped}`;
}

/** How many holes the bucket with holes made; how many points it copied, when that is a lot. */
function holesMessage(holes: { readonly details: number; readonly points: number } | undefined): string {
  if (holes === undefined) return "";
  const made = `, ${holes.details === 0 ? "no detail in it" : holes.details === 1 ? "a hole for 1 detail" : `holes for ${holes.details} details`}`;
  return holes.points > HEAVY_HOLES_POINTS ? `${made} (${holes.points.toLocaleString("en")} points of their ink copied)` : made;
}

/** Above that many points copied for its holes, the bucket with holes says it. */
const HEAVY_HOLES_POINTS = 10_000;

/** What a fill says. */
function fillMessage(report: FillReport): string {
  switch (report.kind) {
    case "bucket": {
      if (report.grown === undefined && editor.growing) return growingMessage();
      const edge =
        report.grown === undefined
          ? `${report.exact ? "" : ", its edge along the pixels"}${report.cut ? ", cut at the edge of the screen" : ""}`
          : grownMessage(report.grown);
      return `area: ${describeInk(report.ink)}${edge}${holesMessage(report.holes)} (Ctrl+Z removes it)`;
    }
    case "transparent":
      return "the brush is transparent: the bucket would make an invisible area";
    case "filled":
      return `filled: ${describeInk(report.ink)} (Ctrl+Z empties it)`;
    case "emptied":
      return "fill removed (a transparent brush empties)";
    case "notClosed":
      return `not closed: its ends are ${Math.round(report.gap)} px apart`;
    case "nothing":
      return "no stroke around the pointer to fill";
  }
}

/** What a mirror of the selection says. */
function mirroredMessage(direction: "leftRight" | "topBottom"): string {
  return direction === "leftRight" ? "mirrored from left to right" : "mirrored from top to bottom";
}

function edited(count: number): void {
  if (count === 0) return;
  changed();
  invalidate();
}

function select(report: SelectionReport): void {
  showSelected(report);
  invalidate();
}

window.addEventListener("keydown", (event) => {
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
  const ctrl = event.ctrlKey || event.metaKey;
  if (event.key.toLowerCase() === "a") aDown = true;
  // anything else pressed while a key of the ink is held: releasing C is not a tap
  if (!event.repeat && inkKeyHeld()) inkKeyUsed = true;
  const inkKey = INK_KEY_CODES[event.code];
  if (inkKey !== undefined && plain && !(fDown && inkKey === "opacity")) {
    // (F + V mirrors from top to bottom)
    if (!event.repeat) {
      if (!inkKeyHeld()) inkKeyUsed = false;
      inkKeysDown.add(event.code);
      editor.setInkKeyHeld(inkKey, true);
      invalidate(); // the disc of ink appears around the pointer
    }
    return;
  }
  if (event.code === "Backquote") {
    // the drawing key, read by its place (² on a French keyboard, ` on an English one)
    event.preventDefault();
    if (!event.repeat) {
      editor.setDrawKeyHeld(true);
      invalidate(); // the brush appears around the pointer
    }
  } else if (event.ctrlKey && event.altKey && event.code === "KeyV") {
    event.preventDefault(); // read by its place: AltGr, on a French keyboard, is reported as Ctrl+Alt
    if (!event.repeat) pasteIntoGroup();
  } else if (event.key === "Escape") {
    hideMessage();
    editor.cancel();
    const stopped = editor.takeFillReport(); // a zone growing beyond the screen, stopped
    if (stopped !== null) showMessage(fillMessage(stopped));
    changed(); // a selection being turned is put back
    invalidate();
  } else if (event.key === "Alt") {
    event.preventDefault(); // Alt+click goes into a group: Alt must not open the menu bar (Firefox) or focus the browser menu
  } else if (!ctrl && !event.shiftKey && event.key.toLowerCase() === "b") {
    if (!event.repeat) {
      editor.setWidthKeyHeld(true);
      invalidate(); // the brush appears around the pointer
    }
  } else if (!ctrl && event.code === "KeyS") {
    // the scale key, read by its place
    if (!event.repeat) {
      editor.setCraneKeyHeld(true);
      invalidate(); // its marks appear around the selection
    }
  } else if (plain && event.key.startsWith("Arrow")) {
    event.preventDefault(); // instead of scrolling the page
    const step = event.shiftKey ? 10 : 1;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    if (editor.selection.size > 0) {
      edited(editor.moveSelection(dx, dy));
    } else {
      editor.moveCamera(dx, dy);
      edited(1);
    }
  } else if (!ctrl && event.key.toLowerCase() === "r") {
    if (!event.repeat) {
      rDown = true;
      editor.setTurnKeyHeld(true);
      invalidate(); // its marks appear around the selection
    }
  } else if (rDown && (event.key.toLowerCase() === "h" || event.key.toLowerCase() === "g")) {
    // a quarter turn, H clockwise, G the other way: of the selection; of the view with Shift, or without a selection
    if (!event.repeat) {
      const degrees = event.key.toLowerCase() === "h" ? 90 : -90;
      if (event.shiftKey || editor.selection.size === 0) {
        editor.turnView(degrees);
        edited(1);
      } else {
        edited(editor.turnSelection(degrees));
      }
    }
  } else if (!ctrl && event.key.toLowerCase() === "f") {
    if (!event.repeat) {
      fDown = true;
      editor.setMirrorKeyHeld(true);
      if (editor.isFilling) showMessage(fillToolMessage());
      invalidate(); // its marks appear around the selection, or the preview of the fill
    }
  } else if (fDown && !editor.isFilling && (event.key.toLowerCase() === "h" || event.key.toLowerCase() === "v")) {
    // a mirror as seen on the screen, H from left to right, V from top to bottom: of the selection; of the view with
    // Shift, or without a selection
    if (!event.repeat) {
      const direction = event.key.toLowerCase() === "h" ? "leftRight" : "topBottom";
      if (event.shiftKey || editor.selection.size === 0) {
        editor.mirrorView(direction);
        showMessage(editor.camera.mirror ? "view mirrored (F + release Space: back the right way)" : "view no longer mirrored");
        edited(1);
      } else {
        const count = editor.mirrorSelection(direction);
        if (count > 0) showMessage(mirroredMessage(direction));
        edited(count);
      }
    }
  } else if (event.code === "Space") {
    editor.setSpaceHeld(true);
    spaceDown = true;
    event.preventDefault();
    if (!event.repeat && ctrl && aDown) select(editor.selectOnScreen());
  } else if (ctrl && event.key.toLowerCase() === "a") {
    event.preventDefault(); // instead of selecting the text of the page
    if (!event.repeat) select(spaceDown ? editor.selectOnScreen() : editor.selectAll());
  } else if (plain && (event.key === "Delete" || event.key === "Backspace")) {
    event.preventDefault(); // older browsers go back to the previous page on Backspace
    const count = editor.deleteSelection();
    if (count > 0) {
      showMessage(`deleted ${objects(count)} (${bringsBack(count)})`);
      changed();
      invalidate();
    }
  } else if (plain && event.shiftKey && event.key.toLowerCase() === "g") {
    const count = editor.groupSelection();
    if (count > 0) {
      showMessage(`grouped ${objects(count)}`);
      changed();
      invalidate();
    } else if (!editor.isDrawing) {
      showMessage("select at least two objects to group them");
    }
  } else if (plain && event.shiftKey && event.key.toLowerCase() === "b" && !event.repeat) {
    const count = editor.ungroupSelection();
    if (count > 0) {
      showMessage(count === 1 ? "ungrouped 1 group" : `ungrouped ${count} groups`);
      changed();
      invalidate();
    }
  } else if (ctrl && event.key.toLowerCase() === "z") {
    editor.undo();
    event.preventDefault();
    changed();
    invalidate();
  } else if (ctrl && event.key.toLowerCase() === "s") {
    event.preventDefault(); // instead of saving the page
    saveFile();
  } else if (ctrl && event.key.toLowerCase() === "o") {
    event.preventDefault(); // instead of opening a file in the browser
    fileInput.click();
  } else if (plain && event.key.toLowerCase() === "k") {
    const count = editor.items.length;
    if (editor.clear() && count > 0) {
      showMessage(`cleared ${objects(count)} (${bringsBack(count)})`);
      changed();
      invalidate();
    }
  } else if (plain && event.key.toLowerCase() === "h") {
    showPanel(hud.hidden !== false); // `hidden` may also be "until-found"
  } else if (plain && event.key === "0") {
    editor.resetView();
    changed();
    invalidate();
  } else if (plain && event.key.toLowerCase() === "m") {
    const mode = editor.zoomMode === "animated" ? "instant" : "animated";
    editor.setZoomMode(mode);
    remember(ZOOM_MODE_STORAGE_KEY, mode);
    showMessage(mode === "animated" ? "zoom: animated   (M: at once)" : "zoom: at once   (M: animated)");
    invalidate();
  } else if (plain && event.key.toLowerCase() === "p") {
    choosePen(nextPen(editor.pen));
    invalidate();
  } else if (event.key === "[" || event.key === "]") {
    // no `plain` here: some keyboards (French AZERTY) type them with AltGr, which the browser reports as Ctrl+Alt
    choosePen(stepPen(editor.pen, event.key === "[" ? -1 : 1));
    invalidate();
  }
});

window.addEventListener("keyup", (event) => {
  if (event.key.toLowerCase() === "a") aDown = false;
  const inkKey = INK_KEY_CODES[event.code];
  if (inkKey !== undefined && inkKeysDown.delete(event.code)) {
    const picked = inkKey === "color" && !inkKeyUsed && inkKeysDown.size === 0 ? editor.pickInk() : null; // B may have come first
    editor.setInkKeyHeld(inkKey, false);
    if (picked === "brush") brushInkChanged();
    if (picked === "general") generalInkChanged();
    if (picked !== null) changed(); // a stroke may have been cut
    invalidate();
  }
  if (event.key === "Alt") event.preventDefault(); // Firefox opens its menu bar when Alt is released
  if (event.code === "KeyS") {
    editor.setCraneKeyHeld(false);
    invalidate();
  }
  if (event.key.toLowerCase() === "b") {
    editor.setWidthKeyHeld(false);
    invalidate();
  }
  if (!event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "r") {
    rDown = false;
    editor.setTurnKeyHeld(false);
    invalidate();
  }
  if (!event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "f") {
    fDown = false;
    editor.setMirrorKeyHeld(false);
    invalidate();
  }
  if (event.code === "Space") {
    editor.setSpaceHeld(false);
    spaceDown = false;
    // F + Space: each selected object, or else the view, the right way and straight on the screen. R + Space: each
    // selected object looks straight on the screen; without a selection, the view turns back straight
    if (fDown && editor.selection.size > 0) {
      edited(editor.uprightSelection());
    } else if (fDown) {
      editor.uprightView();
      edited(1);
    } else if (rDown && editor.selection.size > 0) {
      edited(editor.alignSelection());
    } else if (rDown) {
      editor.straightenView();
      edited(1);
    }
  }
  if (event.code === "Backquote") {
    editor.setDrawKeyHeld(false); // the strokes of the hold become one object
    changed();
    invalidate();
  }
});

// A key released while the page does not have the focus sends no `keyup`: losing the focus releases them.
window.addEventListener("blur", () => {
  editor.setSpaceHeld(false);
  editor.setDrawKeyHeld(false);
  editor.setTurnKeyHeld(false);
  editor.setMirrorKeyHeld(false);
  editor.setCraneKeyHeld(false);
  editor.setWidthKeyHeld(false);
  for (const code of inkKeysDown) editor.setInkKeyHeld(INK_KEY_CODES[code] as InkKey, false);
  inkKeysDown.clear();
  rDown = false;
  fDown = false;
  spaceDown = false;
  aDown = false;
  changed();
});

window.addEventListener("resize", () => {
  editor.resize(windowViewport());
  renderer.resize(editor.viewport);
  invalidate();
});

// For tests in the browser: the editor can be driven from the console (`window.zveceditor.editor`), and a
// file opened without the file picker (`window.zveceditor.openText(name, text)`).
(window as unknown as { zveceditor: unknown }).zveceditor = { editor, renderer, invalidate, openText };

invalidate();
void restoreAutosave();
