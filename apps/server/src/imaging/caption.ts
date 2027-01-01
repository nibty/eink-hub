import sharp, { type OverlayOptions } from 'sharp';
import { AUTO, chipColours, veilColours, type PillStyle } from './pill.js';
import { iconSvg, splitCaption } from './icons.js';
import { FONT_FILE, font, type FontWeight } from './fonts.js';

/**
 * What is written on a picture. Every source fills the parts it has; the layout follows from
 * them: with a title or a text it is a plate (title, text, details and credit stacked), otherwise
 * one line. Both sit in the bottom-left corner, over a fading veil or as solid chips.
 */
export interface Caption {
  /** "Pillars of Creation": the picture's name, from a source that has one. */
  title?: string | null;
  /** A few sentences about the picture, cut to fit. */
  text?: string | null;
  /** Date, place and weather joined by " · ", icons as tokens (lib/images.ts photoCaption). */
  details?: string | null;
  /** The same details one by one, for the chips. Missing: `details` is a single chip. */
  parts?: string[];
  /** Who made it and under which licence, e.g. "© NASA/ESA · CC BY-SA 4.0". */
  credit?: string | null;
}

export type CaptionLayout = 'pill' | 'plate';

const clean = (s: string | null | undefined) => s?.replace(/\s+/g, ' ').trim() || null;

/** The caption with empty parts left out, or null when nothing is left to draw. */
export function normalizeCaption(c: Caption | string | null | undefined): Caption | null {
  if (!c) return null;
  if (typeof c === 'string') return clean(c) ? { details: c.trim() } : null;
  const out: Caption = {};
  for (const k of ['title', 'text', 'credit'] as const) {
    const v = clean(c[k]);
    if (v) out[k] = v;
  }
  if (c.details?.trim()) out.details = c.details.trim();
  const parts = c.parts?.map((p) => p.trim()).filter(Boolean);
  if (parts?.length) out.parts = parts;
  return out.title || out.text || out.details || out.parts || out.credit ? out : null;
}

export const captionLayout = (c: Caption): CaptionLayout => (c.title || c.text ? 'plate' : 'pill');

/** The pill's single line: details, then the credit. */
const pillLine = (c: Caption) => [c.details, c.credit].filter(Boolean).join(' · ');

type Drawn = { data: Buffer; info: { width: number; height: number } };

const escapeMarkup = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Text drawn by Pango; with `width` it wraps at word boundaries. */
function textPiece(text: string, size: number, colour: string, o: { weight?: FontWeight; width?: number } = {}): Promise<Drawn> {
  return sharp({
    text: {
      text: `<span foreground="${colour}">${escapeMarkup(text)}</span>`,
      font: font(o.weight ?? 'Semi-Bold', size),
      fontfile: FONT_FILE,
      dpi: 72,
      rgba: true,
      ...(o.width ? { width: Math.max(1, Math.floor(o.width)), wrap: 'word' as const } : {}),
    },
  })
    .png()
    .toBuffer({ resolveWithObject: true });
}

/**
 * A piece of text as tall as any other of its size. Drawn text is cropped to its ink, so "2019"
 * comes out shorter than "agosto" and the two would not share a baseline side by side: draw it
 * with a tall and a deep letter after it, then cut those off.
 */
async function evenPiece(text: string, size: number, colour: string): Promise<Drawn> {
  const { width } = (await textPiece(text, size, colour)).info;
  const tall = await textPiece(`${text}   Ág`, size, colour);
  return cut(tall, width);
}

/**
 * A line of text and icons side by side, centred vertically, a third of the size apart. `even`:
 * the line's height doesn't depend on its letters (see evenPiece).
 */
async function iconLine(line: string, size: number, colour: string, weight?: FontWeight, even = false): Promise<Drawn> {
  const pieces = splitCaption(line);
  const textOf = (text: string) => (even ? evenPiece(text, size, colour) : textPiece(text, size, colour, { weight }));
  if (pieces.length === 1 && 'text' in pieces[0]) return textOf(pieces[0].text);
  const drawn = await Promise.all(
    pieces.map((p) =>
      'text' in p ? textOf(p.text) : sharp(iconSvg(p.icon, Math.round(size * 1.15), colour)).png().toBuffer({ resolveWithObject: true }),
    ),
  );
  const gap = Math.round(size * 0.3);
  const width = Math.max(1, drawn.reduce((sum, d) => sum + d.info.width, 0) + gap * (drawn.length - 1));
  const height = Math.max(1, ...drawn.map((d) => d.info.height));
  let left = 0;
  const layers = drawn.map((d) => {
    const layer = { input: d.data, left, top: Math.round((height - d.info.height) / 2) };
    left += d.info.width + gap;
    return layer;
  });
  return sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(layers)
    .png()
    .toBuffer({ resolveWithObject: true });
}

/** Cut a drawn line at `room` pixels wide. */
async function cut(l: Drawn, room: number): Promise<Drawn> {
  if (l.info.width <= room) return l;
  return sharp(l.data).extract({ left: 0, top: 0, width: Math.max(1, room), height: l.info.height }).png().toBuffer({ resolveWithObject: true });
}

/**
 * A wrapped paragraph of at most `lines` lines: when the whole text doesn't fit, the longest
 * run of words that does, followed by "…".
 */
export async function paragraph(text: string, size: number, colour: string, width: number, lines: number, weight: FontWeight = 'Regular'): Promise<Drawn> {
  const draw = (t: string) => textPiece(t, size, colour, { weight, width });
  const full = await draw(text);
  // The drawn text is cropped to its ink, so its height depends on the letters (accents,
  // descenders). Count lines by the line pitch instead: one line and two lines, drawn the same way.
  const one = (await draw('Ág')).info.height;
  const pitch = Math.max(1, (await draw('Ág\nÁg')).info.height - one);
  const fits = (d: Drawn) => 1 + Math.round((d.info.height - one) / pitch) <= lines;
  if (fits(full)) return full;
  const words = text.split(' ');
  let lo = 1;
  let hi = words.length - 1;
  let best: Drawn | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const d = await draw(`${words.slice(0, mid).join(' ').replace(/[\s,;:.–—-]+$/, '')}…`);
    if (fits(d)) {
      best = d;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best ?? draw('…');
}

/**
 * The veil's opacity where the text is, and how tall it fades above it: times the text block,
 * and at least this many times the text size. 55% of black is the least that keeps white text
 * readable (4.5:1) over a white picture.
 */
const STRENGTHS = {
  subtle: { opacity: 0.55, block: 1, lines: 2.5 },
  normal: { opacity: 0.75, block: 1.5, lines: 4 },
  strong: { opacity: 0.85, block: 2, lines: 5.5 },
};
const smooth = (t: number) => t * t * (3 - 2 * t);

/**
 * The veil behind the text: `w`×`reach`, clear at the top, at full strength after `fade`
 * pixels (a smoothstep) and flat from there to the bottom edge.
 */
function veil(w: number, reach: number, fade: number, [r, g, b]: [number, number, number], opacity: number): Buffer {
  const k = Math.min(1, fade / reach);
  const stops = Array.from({ length: 33 }, (_, i) => {
    const t = i / 32;
    return `<stop offset="${(t * k).toFixed(4)}" stop-color="rgb(${r},${g},${b})" stop-opacity="${(opacity * smooth(t)).toFixed(4)}"/>`;
  }).join('');
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${reach}"><defs><linearGradient id="v" x1="0" y1="0" x2="0" y2="1">${stops}<stop offset="1" stop-color="rgb(${r},${g},${b})" stop-opacity="${opacity}"/></linearGradient></defs><rect width="${w}" height="${reach}" fill="url(#v)"/></svg>`,
  );
}

/** The first lines that fit in `room` pixels of height, `gap` apart. */
function fitLines(lines: Drawn[], gap: number, room: number) {
  const parts: Drawn[] = [];
  let height = 0;
  for (const l of lines) {
    const next = height + (parts.length ? gap : 0) + l.info.height;
    if (next > room) break;
    parts.push(l);
    height = next;
  }
  return { parts, height, width: Math.max(0, ...parts.map((p) => p.info.width)) };
}

/** Average colour of an area of the picture. */
async function meanOf(img: Buffer, area: { left: number; top: number; width: number; height: number }): Promise<[number, number, number]> {
  const { channels } = await sharp(img).extract(area).removeAlpha().stats();
  return [channels[0].mean, channels[1].mean, channels[2].mean];
}

/**
 * Draw a caption on a picture of `w`×`h`, in the bottom-left corner, in the Canvas's style.
 * `plain`: the hub dithers to a palette, so an automatic veil stays black or white instead of a tint.
 */
export async function drawCaption(img: Buffer, caption: Caption | string, w: number, h: number, style: PillStyle, plain = false): Promise<Buffer> {
  const c = normalizeCaption(caption);
  if (!c) return img;
  return style.style === 'chips' ? drawChips(img, c, w, h, style) : drawVeil(img, c, w, h, style, plain);
}

/**
 * The text over a veil that darkens (or, in white, lightens) the bottom of the picture and fades
 * out above it. How far up it reaches follows the text: a one-line date takes a thin band, a
 * title and text more.
 */
async function drawVeil(img: Buffer, c: Caption, w: number, h: number, style: PillStyle, plain: boolean): Promise<Buffer> {
  const strength = STRENGTHS[style.strength ?? 'normal'];
  const short = Math.min(w, h);
  const margin = Math.round(short * 0.04);
  const room = w - 2 * margin;
  const text = captionLayout(c) === 'plate' ? await plateText(c, w, h, room) : await pillText(pillLine(c), short, room);
  let parts = await text.draw('#ffffff');
  // Lines that would run off the top are left out (a long text on a very short picture).
  let block = fitLines(parts, text.gap, h - 2 * margin);
  if (!block.parts.length) return img;
  // Full strength from a little above the first line down to the edge, then a fade above it.
  const solid = Math.min(h, block.height + margin + Math.round(text.size * 0.6));
  const fade = Math.max(Math.round(block.height * strength.block), Math.round(text.size * strength.lines));
  const reach = Math.min(h, solid + fade);
  const under = { left: 0, top: h - solid, width: Math.min(w, block.width + 2 * margin), height: solid };
  const mean: [number, number, number] = style.bg === AUTO ? await meanOf(img, under) : [0, 0, 0];
  const colours = veilColours(style, mean, plain);
  if (colours.text !== '#ffffff') {
    parts = await text.draw(colours.text);
    block = fitLines(parts, text.gap, h - 2 * margin);
  }
  const layers: OverlayOptions[] = [{ input: veil(w, reach, Math.min(fade, reach), colours.veil, strength.opacity), left: 0, top: h - reach }];
  let y = h - margin - block.height;
  for (const p of block.parts) {
    layers.push({ input: p.data, left: margin, top: y });
    y += p.info.height + text.gap;
  }
  return sharp(img).composite(layers).toBuffer();
}

/**
 * A solid chip per piece of data (date, place, weather, credit), side by side and on to another
 * row when they don't fit; the rest of the picture stays as it is. A title and text, too long
 * for a chip, go on a card above them, with the credit.
 */
async function drawChips(img: Buffer, c: Caption, w: number, h: number, style: PillStyle): Promise<Buffer> {
  const short = Math.min(w, h);
  const margin = Math.round(short * 0.04);
  const room = w - 2 * margin;
  const plate = captionLayout(c) === 'plate';
  const data = [...(c.parts ?? (c.details ? [c.details] : [])), ...(c.credit && !plate ? [c.credit] : [])];
  let size = Math.max(14, Math.round(short * (style.size === 'normal' ? 0.032 : 0.026)));
  const padOf = (s: number) => Math.round(s * 0.8);
  const lines = (colour: string) => Promise.all(data.map((d) => iconLine(d, size, colour, undefined, true)));
  let chips = await lines('#ffffff');
  // One chip wider than the picture: shrink the type of all of them, then cut what is still too long.
  const widest = Math.max(0, ...chips.map((d) => d.info.width));
  if (widest > room - 2 * padOf(size)) {
    size = Math.max(10, Math.floor((size * (room - 2 * padOf(size))) / widest));
    chips = await lines('#ffffff');
  }
  const padX = padOf(size);
  const chipH = Math.round(size * 2);
  const gap = Math.round(size * 0.45);
  const places: { left: number; row: number; width: number }[] = [];
  let left = 0;
  let row = 0;
  for (const d of chips) {
    const width = Math.min(room, d.info.width + 2 * padX);
    if (left && left + width > room) {
      left = 0;
      row++;
    }
    places.push({ left, row, width });
    left += width + gap;
  }
  const chipsH = places.length ? (row + 1) * chipH + row * gap : 0;

  // The card: its lines that fit above the chips, as wide as the widest of them.
  const cardSize = Math.max(14, Math.round(size * 1.05));
  const pad = Math.round(cardSize * 1.1);
  const inner = Math.min(room, Math.round(short * 0.95)) - 2 * pad;
  const text = plate ? await plateText({ ...c, details: null }, w, h, inner, cardSize) : null;
  const cardRoom = h - 2 * margin - 2 * pad - (chipsH ? chipsH + gap : 0);
  const cardIn = async (colour: string) => (text ? fitLines(await text.draw(colour), text.gap, cardRoom) : null);
  let card = await cardIn('#ffffff');
  const cardH = card?.parts.length ? card.height + 2 * pad : 0;
  const cardW = cardH && card ? card.width + 2 * pad : 0;

  const height = chipsH + cardH + (chipsH && cardH ? gap : 0);
  const width = Math.max(cardW, ...places.map((p) => p.left + p.width));
  const top = h - margin - height;
  if (!height || top < 0) return img;
  const mean: [number, number, number] = style.bg === AUTO ? await meanOf(img, { left: margin, top, width, height }) : [0, 0, 0];
  const { bg, text: colour } = chipColours(style, mean);
  if (colour !== '#ffffff') {
    chips = await lines(colour);
    card = await cardIn(colour);
  }
  const rect = (x: number, y: number, rw: number, rh: number) => `<rect x="${x}" y="${y}" width="${rw}" height="${rh}" rx="${chipH / 2}" fill="${bg}"/>`;
  const chipsTop = height - chipsH;
  const yOf = (r: number) => chipsTop + r * (chipH + gap);
  const shapes = [...(cardH ? [rect(0, 0, cardW, cardH)] : []), ...places.map((p) => rect(p.left, yOf(p.row), p.width, chipH))].join('');
  const layers: OverlayOptions[] = [{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${shapes}</svg>`), left: margin, top }];
  if (cardH && card && text) {
    let y = top + pad;
    for (const p of card.parts) {
      layers.push({ input: p.data, left: margin + pad, top: y });
      y += p.info.height + text.gap;
    }
  }
  for (const [i, p] of places.entries()) {
    const d = await cut(chips[i], p.width - 2 * padX);
    layers.push({ input: d.data, left: margin + p.left + padX, top: top + yOf(p.row) + Math.round((chipH - d.info.height) / 2) });
  }
  return sharp(img).composite(layers).toBuffer();
}

type Text = { draw: (colour: string) => Promise<Drawn[]>; size: number; gap: number };

/** One line: date · place · weather. */
async function pillText(line: string, short: number, room: number): Promise<Text> {
  let size = Math.max(14, Math.round(short * 0.032));
  // A long caption (date · city, country) must fit across the picture: shrink the font to fit,
  // and if it is still too wide at the smallest size, cut the text at the margin.
  const first = await iconLine(line, size, '#ffffff');
  if (first.info.width > room) size = Math.max(10, Math.floor((size * room) / first.info.width));
  return { draw: async (colour) => [await cut(await iconLine(line, size, colour), room)], size, gap: 0 };
}

/**
 * The title, the text (at most a few lines, ending in "…" when cut), then the details and the
 * credit in smaller type. What is missing is left out.
 */
async function plateText(c: Caption, w: number, h: number, inner: number, size = Math.max(14, Math.round(Math.min(w, h) * 0.03))): Promise<Text> {
  // Portrait pictures have room for more lines of text than landscape ones.
  const textLines = h > w ? 5 : 3;
  const draw = async (colour: string) => {
    const parts: Drawn[] = [];
    if (c.title) parts.push(await paragraph(c.title, Math.round(size * 1.3), colour, inner, 2, 'Bold'));
    if (c.text) parts.push(await paragraph(c.text, size, colour, inner, textLines));
    if (c.details) parts.push(await cut(await iconLine(c.details, Math.round(size * 0.85), colour, 'Semi-Bold'), inner));
    if (c.credit) parts.push(await paragraph(c.credit, Math.round(size * 0.7), colour, inner, 1));
    return parts;
  };
  return { draw, size, gap: Math.round(size * 0.45) };
}
