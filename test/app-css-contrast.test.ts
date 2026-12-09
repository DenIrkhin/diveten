import { describe, expect, test } from "bun:test";

// WCAG 2.2 contrast of the colour pairs the stylesheet's accessibility fixes rely on, in both
// colour schemes. The values come from the custom properties in web/public/app.css.
const CSS = await Bun.file(new URL("../web/public/app.css", import.meta.url)).text();

type Palette = Record<string, string>;

function customProperties(block: string | undefined, where: string): Palette {
  if (block === undefined) throw new Error(`app.css has no ${where} block`);
  const palette: Palette = {};
  for (const [, name, value] of block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    palette[name] = value.trim();
  }
  return palette;
}

const LIGHT = customProperties(CSS.match(/^:root\s*\{([^}]*)\}/m)?.[1], "light :root");
const DARK: Palette = {
  ...LIGHT,
  ...customProperties(
    CSS.match(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([^}]*)\}/)?.[1],
    "dark :root",
  ),
};

function luminance(hex: string): number {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (match === null) throw new Error(`not a #rrggbb colour: ${hex}`);
  const [r, g, b] = match.slice(1).map((part) => {
    const c = Number.parseInt(part, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(palette: Palette, fg: string, bg: string): number {
  const colour = (name: string): string => {
    const value = palette[name];
    if (value === undefined) throw new Error(`app.css does not define ${name}`);
    return value;
  };
  const a = luminance(colour(fg));
  const b = luminance(colour(bg));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const PAIRS = [
  { what: "focus ring on the page", fg: "--link", bg: "--bg", min: 3 },
  { what: "focus ring on a card", fg: "--link", bg: "--surface", min: 3 },
  { what: "focus ring on the rail", fg: "--rail-indicator", bg: "--rail-bg", min: 3 },
  { what: "first-place medal text", fg: "--medal-1-text", bg: "--medal-1-bg", min: 4.5 },
  { what: "penalty on a phone dive card", fg: "--danger", bg: "--surface", min: 4.5 },
  { what: "input and select border", fg: "--control-border", bg: "--bg", min: 3 },
  { what: "pressed follow star on its fill", fg: "--star", bg: "--star-bg", min: 3 },
  { what: "pressed follow star on a card", fg: "--star", bg: "--surface", min: 3 },
  { what: "follow toggle label on its pressed fill", fg: "--text", bg: "--star-bg", min: 4.5 },
  { what: "follow toggle border on a card", fg: "--control-border", bg: "--surface", min: 3 },
  { what: "selected language on the settings switch", fg: "--rail-text", bg: "--rail-bg", min: 3 },
] as const;

const SCHEMES = [
  ["light", LIGHT],
  ["dark", DARK],
] as const;

for (const [scheme, palette] of SCHEMES) {
  describe(`app.css ${scheme} scheme`, () => {
    for (const { what, fg, bg, min } of PAIRS) {
      test(`${what}: ${fg} on ${bg} is at least ${min}:1`, () => {
        const ratio = contrast(palette, fg, bg);
        console.log(`${scheme}  ${what}  ${fg} on ${bg}  ${ratio.toFixed(2)}:1  (min ${min}:1)`);
        expect(ratio).toBeGreaterThanOrEqual(min);
      });
    }
  });
}
