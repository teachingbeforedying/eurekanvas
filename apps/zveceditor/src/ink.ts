/**
 * The inks of zveceditor: the colours that `C` + wheel goes through, as in the old version, and what one notch of the
 * wheel does to a colour or an opacity with the other keys of the ink: `X` turns the hue, `W` changes the lightness,
 * `V` the opacity.
 */

import type { Ink } from "@eurekanvas/engine";

export interface NamedColor {
  readonly name: string;
  /** `#rrggbb` in lowercase, or `transparent`. */
  readonly color: string;
}

/**
 * The colours of `C` + wheel, in order, as in the old version; green and purple are lighter than there (40 % instead
 * of 25 %), so that `W` does not take them to black in three notches.
 */
export const INK_COLORS: readonly NamedColor[] = [
  { name: "lime", color: "#00ff00" },
  { name: "red", color: "#ff0000" },
  { name: "green", color: "#00cc00" },
  { name: "blue", color: "#0000ff" },
  { name: "white", color: "#ffffff" },
  { name: "black", color: "#000000" },
  { name: "orange", color: "#ffa500" },
  { name: "purple", color: "#cc00cc" },
  { name: "yellow", color: "#ffff00" },
  { name: "transparent", color: "transparent" },
];

/** Where black is in `INK_COLORS`: the ink to start with. */
export const BLACK_INDEX = 5;

/** The colours of the page, for `B` + `C` + wheel: those of the ink, but transparent. */
export const PAGE_COLORS: readonly NamedColor[] = INK_COLORS.filter((each) => each.color !== "transparent");

/** Where white is in `PAGE_COLORS`: the page to start with. */
export const WHITE_INDEX = 4;

/** How far one notch of `X` turns the hue, in degrees: 24 notches make a whole turn. */
export const HUE_STEP_DEGREES = 15;

/** How much one notch of `W` changes the lightness, and one notch of `V` the opacity. */
export const INK_STEP = 0.1;

/** The index `notches` further in a list of `length`, going round. */
export function stepped(index: number, notches: number, length: number): number {
  return (((index + notches) % length) + length) % length;
}

/** A colour by its hue (degrees), saturation and lightness (from 0 to 1). */
interface Hsl {
  readonly h: number;
  readonly s: number;
  readonly l: number;
}

function toHsl(color: string): Hsl {
  const [r, g, b] = channelsOf(color).map((channel) => channel / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s, l };
}

function fromHsl({ h, s, l }: Hsl): string {
  const turn = ((h % 360) + 360) % 360;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const x = chroma * (1 - Math.abs(((turn / 60) % 2) - 1));
  const m = l - chroma / 2;
  const sector = Math.floor(turn / 60);
  const [r, g, b] = [
    [chroma, x, 0],
    [x, chroma, 0],
    [0, chroma, x],
    [0, x, chroma],
    [x, 0, chroma],
    [chroma, 0, x],
  ][sector] as [number, number, number];
  const hex = (channel: number): string => Math.round(Math.min(1, Math.max(0, channel + m)) * 255).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/**
 * The hue (degrees) and the saturation (from 0 to 1) of a colour, kept beside an ink: white and black have neither,
 * so a colour made lighter up to white, or darker down to black, comes back from them with its tint.
 */
export interface Tint {
  readonly hue: number;
  readonly saturation: number;
}

/** The tint of a colour: none (a saturation of 0) for a grey, white, black or transparent. */
export function tintOf(color: string): Tint {
  if (color === "transparent") return { hue: 0, saturation: 0 };
  const { h, s } = toHsl(color);
  return { hue: h, saturation: s };
}

/**
 * The colour with its hue turned by `notches` steps of `HUE_STEP_DEGREES`. A colour without a hue (black, white, a
 * grey, transparent) becomes the colour of its tint at half lightness, when the tint has one, turned by the notches;
 * otherwise it first becomes the pure red, then turns with the notches left.
 */
export function turnedHue(color: string, notches: number, tint?: Tint): string {
  if (notches === 0) return color;
  const hsl = color === "transparent" ? null : toHsl(color);
  if (hsl === null || hsl.s === 0) {
    if (tint !== undefined && tint.saturation > 0) return fromHsl({ h: tint.hue + HUE_STEP_DEGREES * notches, s: tint.saturation, l: 0.5 });
    return fromHsl({ h: HUE_STEP_DEGREES * (notches - Math.sign(notches)), s: 1, l: 0.5 });
  }
  return fromHsl({ ...hsl, h: hsl.h + HUE_STEP_DEGREES * notches });
}

/** How far, in lightness, a colour may be from a tenth and still count as on it: the rounding of its channels to 8 bits. */
const LIGHTNESS_ROUNDING = 0.004;

/**
 * The colour lighter by `notches` steps of `INK_STEP` (darker when negative), from black to white. A lightness that
 * only the rounding to 8 bits keeps off a tenth starts from that tenth: going up and down as many notches comes back
 * to the same colour. With a tint, the hue and the saturation are those of the tint: from white or black, the colour
 * comes back to its own rather than to a grey. Transparent stays.
 */
export function lighter(color: string, notches: number, tint?: Tint): string {
  if (color === "transparent" || notches === 0) return color;
  const hsl = toHsl(color);
  const tenth = Math.round(hsl.l * 10) / 10;
  const from = Math.abs(hsl.l - tenth) < LIGHTNESS_ROUNDING ? tenth : hsl.l;
  const [h, s] = tint === undefined ? [hsl.h, hsl.s] : [tint.hue, tint.saturation];
  return fromHsl({ h, s, l: Math.min(1, Math.max(0, from + INK_STEP * notches)) });
}

/** The channels of a colour `#rrggbb`, from 0 to 255. */
function channelsOf(color: string): [number, number, number] {
  const value = Number.parseInt(color.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/**
 * How far apart two inks are, from 0 (the same) to 1 (black and white, or opaque and transparent): the larger of the
 * distance between their colours, red, green and blue together, and the difference of their opacities. A transparent
 * ink takes the colour of the other one with no opacity, as when they are mixed (`mixInks`).
 */
export function inkGap(a: Ink, b: Ink): number {
  if (a.color === "transparent" || b.color === "transparent") {
    const opacityOf = (ink: Ink): number => (ink.color === "transparent" ? 0 : ink.opacity);
    return Math.abs(opacityOf(a) - opacityOf(b));
  }
  const [p, q] = [channelsOf(a.color), channelsOf(b.color)];
  const colors = Math.hypot(...p.map((channel, i) => channel - (q[i] as number))) / (255 * Math.sqrt(3));
  return Math.max(colors, Math.abs(a.opacity - b.opacity));
}

/** The opacity more opaque by `notches` steps of `INK_STEP` (less when negative), from 0 to 1. */
export function moreOpaque(opacity: number, notches: number): number {
  return Math.min(1, Math.max(0, Math.round((opacity + INK_STEP * notches) * 1e9) / 1e9));
}

/** The name of a colour of the lists, or the colour itself. */
export function colorName(color: string): string {
  return INK_COLORS.find((each) => each.color === color)?.name ?? color;
}

/** An ink in a few words, for a message: `red, 100%`. */
export function describeInk(ink: Ink): string {
  return `${colorName(ink.color)}, ${Math.round(ink.opacity * 100)}%`;
}
