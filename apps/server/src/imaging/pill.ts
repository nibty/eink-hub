/**
 * How the labels on a picture look. Kept per Canvas, in its config, and part of the render hash:
 * only what differs from the defaults is set, so renders made before an option existed stay valid.
 */
export interface PillStyle {
  /** Missing: a veil that darkens the bottom of the picture. "chips": a solid chip per piece of data. */
  style?: 'chips';
  /** "black", "white", or "auto" to pick from the picture under the label. Chips also take a "#rrggbb". */
  bg: string;
  /** Text colour, "#rrggbb", for chips with a colour of their own. */
  text?: string;
  /** How dark and tall the veil is. Missing: normal. */
  strength?: 'subtle' | 'strong';
  /** Size of the chips. Missing: compact. */
  size?: 'normal';
}

/** A black veil with white text, like a TV's ambient mode. */
export const DEFAULT_PILL: PillStyle = { bg: 'black' };

/** The background value that asks for a colour picked from the picture. */
export const AUTO = 'auto';

/** Text on a white or light background. */
export const INK = '#1d1c1a';

const HEX = /^#[0-9a-f]{6}$/i;

const isHex = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);
const isPreset = (v: unknown): v is string => v === 'black' || v === 'white' || v === AUTO;

/** Text that reads on a background: dark on light ones, white on dark ones. */
export const textOn = (bg: string) => (luminance(hexRgb(bg)) < 0.18 ? '#ffffff' : INK);

/**
 * What was saved, without what is invalid or equal to the defaults. Canvases saved before the
 * veil kept a colour picker's "#rrggbb" (with a text colour and an opacity) and no style: for
 * the veil a dark one counts as black, a light one as white.
 */
export function resolvePill(saved?: { [K in keyof PillStyle]?: unknown } | null): PillStyle {
  const bg = saved?.bg;
  if (saved?.style === 'chips') {
    const out: PillStyle = { style: 'chips', bg: 'white' };
    if (isPreset(bg)) out.bg = bg;
    else if (isHex(bg)) {
      out.bg = bg.toLowerCase();
      out.text = isHex(saved.text) ? saved.text.toLowerCase() : textOn(bg);
    }
    if (saved.size === 'normal') out.size = 'normal';
    return out;
  }
  const out: PillStyle = { ...DEFAULT_PILL };
  if (isPreset(bg)) out.bg = bg;
  else if (isHex(bg)) out.bg = luminance(hexRgb(bg)) < 0.18 ? 'black' : 'white';
  if (saved?.strength === 'subtle' || saved?.strength === 'strong') out.strength = saved.strength;
  return out;
}

export const isDefaultPill = (p: PillStyle) => p.bg === DEFAULT_PILL.bg && !p.style && !p.strength;

type Rgb = [number, number, number];

const hexRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;

/** WCAG relative luminance of an sRGB colour, 0 (black) to 1 (white). */
export function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Hue of an sRGB colour in degrees, and its saturation (HSL), 0 to 1. */
function hueSat([r, g, b]: Rgb): { h: number; s: number } {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  if (d === 0) return { h: 0, s: 0 };
  const l = (max + min) / 2;
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === rn ? ((gn - bn) / d) % 6 : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return { h: (h * 60 + 360) % 360, s };
}

function hslRgb(h: number, s: number, l: number): Rgb {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r, g, b].map((v) => Math.round((v + m) * 255)) as Rgb;
}

export const rgbHex = (rgb: Rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');

/**
 * The veil's colour and the text's for the picture under the label (`mean`, its average colour).
 * Automatic: a dark veil in the picture's own hue with light text, or over a bright area (snow,
 * sand, sky) a light one with dark text. `plain` (panels the hub dithers to a palette, where a
 * tint turns into grain) keeps it to black or white.
 */
export function veilColours(style: PillStyle, mean: Rgb, plain: boolean): { veil: Rgb; text: string } {
  const light = style.bg === 'white' || (style.bg === AUTO && luminance(mean) >= 0.4);
  if (style.bg !== AUTO || plain) return light ? { veil: [255, 255, 255], text: INK } : { veil: [0, 0, 0], text: '#ffffff' };
  const { h, s } = hueSat(mean);
  // A grey area gets a neutral veil; a colourful one a tint of its hue.
  const tint = s === 0 ? 0 : Math.min(0.45, 0.1 + s * 0.6);
  return light ? { veil: hslRgb(h, tint, 0.94), text: INK } : { veil: hslRgb(h, tint, 0.12), text: '#ffffff' };
}

/**
 * Colours of the chips over the picture under them (`mean`, its average colour). Always solid,
 * and plain black or white unless the Canvas has its own: a tint turns into grain on colour
 * e-ink. Automatic goes the opposite way to the veil, light over dark areas and dark over light
 * ones (0.18 is where black and white contrast equally), so the chips stand out.
 */
export function chipColours(style: PillStyle, mean: Rgb): { bg: string; text: string } {
  if (isHex(style.bg)) return { bg: style.bg, text: style.text ?? textOn(style.bg) };
  const light = style.bg === 'white' || (style.bg === AUTO && luminance(mean) < 0.18);
  return light ? { bg: '#ffffff', text: INK } : { bg: '#000000', text: '#ffffff' };
}
