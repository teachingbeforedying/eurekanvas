import { describe, expect, it } from "vitest";
import {
  BLACK_INDEX,
  HUE_STEP_DEGREES,
  INK_COLORS,
  PAGE_COLORS,
  WHITE_INDEX,
  colorName,
  describeInk,
  inkGap,
  lighter,
  moreOpaque,
  stepped,
  tintOf,
  turnedHue,
} from "./ink";

describe("the lists of colours", () => {
  it("are those of the old version, starting from black ink on a white page", () => {
    expect(INK_COLORS.map((each) => each.name)).toEqual(["lime", "red", "green", "blue", "white", "black", "orange", "purple", "yellow", "transparent"]);
    expect(INK_COLORS[BLACK_INDEX]?.color).toBe("#000000");
    expect(PAGE_COLORS).toHaveLength(9);
    expect(PAGE_COLORS.some((each) => each.color === "transparent")).toBe(false);
    expect(PAGE_COLORS[WHITE_INDEX]?.color).toBe("#ffffff");
  });

  it("go round, both ways", () => {
    expect(stepped(5, 1, 10)).toBe(6);
    expect(stepped(9, 1, 10)).toBe(0);
    expect(stepped(0, -1, 10)).toBe(9);
    expect(stepped(3, -23, 10)).toBe(0);
  });
});

describe("turnedHue", () => {
  it("turns by 15 degrees a notch, both ways, and comes back after 24 notches", () => {
    expect(HUE_STEP_DEGREES).toBe(15);
    expect(turnedHue("#ff0000", 1)).toBe("#ff4000");
    expect(turnedHue("#ff0000", -1)).toBe("#ff0040");
    expect(turnedHue("#ff0000", 4)).toBe("#ffff00");
    expect(turnedHue("#0000ff", 1)).toBe("#4000ff");
    expect(turnedHue("#ff0000", 24)).toBe("#ff0000");
    expect(turnedHue("#ff0000", 0)).toBe("#ff0000");
  });

  it("keeps the saturation and the lightness", () => {
    expect(turnedHue("#800000", 4)).toBe("#808000"); // a dark red becomes a dark yellow
    expect(turnedHue("#ff8080", 8)).toBe("#80ff80"); // a light red becomes a light green
  });

  it("makes a colour without a hue the pure red at the first notch, whichever the way, then turns", () => {
    for (const color of ["#000000", "#ffffff", "#808080", "transparent"]) {
      expect(turnedHue(color, 1)).toBe("#ff0000");
      expect(turnedHue(color, -1)).toBe("#ff0000");
    }
    expect(turnedHue("#808080", 2)).toBe("#ff4000");
    expect(turnedHue("#000000", -2)).toBe("#ff0040");
    expect(turnedHue("transparent", 0)).toBe("transparent");
  });
});

describe("lighter", () => {
  it("changes the lightness by a tenth a notch, from black to white", () => {
    expect(lighter("#ff0000", 1)).toBe("#ff3333");
    expect(lighter("#ff0000", -1)).toBe("#cc0000");
    expect(lighter("#000000", 1)).toBe("#1a1a1a");
    expect(lighter("#000000", -1)).toBe("#000000");
    expect(lighter("#ffffff", 1)).toBe("#ffffff");
    expect(lighter("#404040", 2)).toBe("#737373"); // a lightness far from a tenth is kept as it is
    let color = "#000000";
    for (let i = 0; i < 10; i++) color = lighter(color, 1);
    expect(color).toBe("#ffffff");
    for (let i = 0; i < 10; i++) color = lighter(color, -1);
    expect(color).toBe("#000000");
  });

  it("leaves transparent as it is", () => {
    expect(lighter("transparent", 1)).toBe("transparent");
  });
});

describe("the tint of a colour", () => {
  it("is its hue and saturation, or none for a grey, white, black or transparent", () => {
    expect(tintOf("#ff0000")).toEqual({ hue: 0, saturation: 1 });
    expect(tintOf("#0000ff")).toEqual({ hue: 240, saturation: 1 });
    expect(tintOf("#ff8080").saturation).toBe(1);
    expect(tintOf("#bf4040").saturation).toBeCloseTo(0.5, 2);
    for (const color of ["#000000", "#ffffff", "#808080", "transparent"]) expect(tintOf(color).saturation).toBe(0);
  });

  it("brings lighter back from white or black to the colour, not to a grey", () => {
    const red = tintOf("#ff0000");
    expect(lighter("#ffffff", -5, red)).toBe("#ff0000");
    expect(lighter("#000000", 2, red)).toBe("#660000");
    expect(lighter("#ffffff", -5)).toBe("#808080");
    const pale = tintOf("#bf4040"); // half saturated
    expect(lighter("#ffffff", -5, pale)).toBe("#bf4040");
    expect(lighter("transparent", 1, red)).toBe("transparent");
  });

  it("turns the hue from white, black or a grey to the pure colour of the tint, when it has one", () => {
    const blue = tintOf("#0000ff");
    expect(turnedHue("#ffffff", 1, blue)).toBe("#4000ff");
    expect(turnedHue("#000000", -1, blue)).toBe("#0040ff");
    expect(turnedHue("#000000", 1, tintOf("#bf4040"))).toBe("#bf6040");
    expect(turnedHue("#ffffff", 1, tintOf("#ffffff"))).toBe("#ff0000"); // no tint: the pure red
    expect(turnedHue("#ffffff", 0, blue)).toBe("#ffffff");
    expect(turnedHue("#ff0000", 1, blue)).toBe("#ff4000"); // a colour turns from its own hue
  });
});

describe("how far apart two inks are", () => {
  it("goes from 0 for the same ink to 1 for black and white", () => {
    const ink = (color: string, opacity = 1) => ({ color, opacity });
    expect(inkGap(ink("#ff0000"), ink("#ff0000"))).toBe(0);
    expect(inkGap(ink("#000000"), ink("#ffffff"))).toBe(1);
    expect(inkGap(ink("#ffffff"), ink("#000000"))).toBe(1);
    expect(inkGap(ink("#000000"), ink("#ff0000"))).toBeCloseTo(1 / Math.sqrt(3), 9);
    expect(inkGap(ink("#00ff00"), ink("#ff0000"))).toBeCloseTo(Math.sqrt(2 / 3), 9);
    expect(inkGap(ink("#ff0000"), ink("#00ff00"))).toBeCloseTo(Math.sqrt(2 / 3), 9);
  });

  it("is the difference of the opacities when it is larger", () => {
    expect(inkGap({ color: "#ff0000", opacity: 1 }, { color: "#ff0000", opacity: 0.2 })).toBeCloseTo(0.8, 9);
    expect(inkGap({ color: "#000000", opacity: 1 }, { color: "#ff0000", opacity: 0 })).toBe(1);
    expect(inkGap({ color: "#000000", opacity: 0.1 }, { color: "#ffffff", opacity: 0.2 })).toBe(1);
  });

  it("gives a transparent ink the colour of the other one with no opacity", () => {
    const transparent = { color: "transparent", opacity: 1 };
    expect(inkGap(transparent, { color: "#ff0000", opacity: 0.5 })).toBe(0.5);
    expect(inkGap({ color: "#ffffff", opacity: 1 }, transparent)).toBe(1);
    expect(inkGap({ color: "#000000", opacity: 1 }, transparent)).toBe(1);
    expect(inkGap(transparent, { color: "#000000", opacity: 1 })).toBe(1);
    expect(inkGap(transparent, { color: "#ffffff", opacity: 0 })).toBe(0);
    expect(inkGap(transparent, { color: "transparent", opacity: 0.3 })).toBe(0);
  });
});

describe("moreOpaque", () => {
  it("changes the opacity by a tenth a notch, from 0 to 1, exactly", () => {
    expect(moreOpaque(1, -1)).toBe(0.9);
    expect(moreOpaque(0.7, -1)).toBe(0.6);
    expect(moreOpaque(0.95, 1)).toBe(1);
    expect(moreOpaque(0.05, -1)).toBe(0);
    let opacity = 1;
    for (let i = 0; i < 10; i++) opacity = moreOpaque(opacity, -1);
    expect(opacity).toBe(0);
    for (let i = 0; i < 3; i++) opacity = moreOpaque(opacity, 1);
    expect(opacity).toBe(0.3);
  });
});

describe("the name of an ink", () => {
  it("is the name of its colour in the list, or the colour itself, and its opacity", () => {
    expect(colorName("#ffa500")).toBe("orange");
    expect(colorName("#123456")).toBe("#123456");
    expect(describeInk({ color: "#ff0000", opacity: 0.5 })).toBe("red, 50%");
    expect(describeInk({ color: "transparent", opacity: 1 })).toBe("transparent, 100%");
    expect(describeInk({ color: "#123456", opacity: 1 })).toBe("#123456, 100%");
  });
});
