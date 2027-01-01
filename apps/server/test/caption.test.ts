import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { captionLayout, drawCaption, normalizeCaption, paragraph } from '../src/imaging/caption.js';
import { DEFAULT_PILL } from '../src/imaging/pill.js';
import { renderForFrame } from '../src/imaging/pipeline.js';

const blue = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#3a7bd5' } }).png().toBuffer();

async function pixels(buf: Buffer) {
  const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = (x: number, y: number) => Array.from(data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3));
  return { px, info };
}
const white = (c: number[]) => c.every((v) => v > 240);

describe('normalizeCaption', () => {
  it('leaves out empty parts and returns null when nothing is left', () => {
    expect(normalizeCaption(null)).toBeNull();
    expect(normalizeCaption('  ')).toBeNull();
    expect(normalizeCaption({ title: ' ', text: '', details: null })).toBeNull();
    expect(normalizeCaption('6 October 2019')).toEqual({ details: '6 October 2019' });
    expect(normalizeCaption({ title: ' Pillars  of\nCreation ', credit: 'NASA' })).toEqual({ title: 'Pillars of Creation', credit: 'NASA' });
  });

  it('is a plate with a title or a text, a pill otherwise', () => {
    expect(captionLayout({ details: 'x' })).toBe('pill');
    expect(captionLayout({ details: 'x', credit: '© Someone' })).toBe('pill');
    expect(captionLayout({ title: 'x' })).toBe('plate');
    expect(captionLayout({ text: 'x' })).toBe('plate');
  });
});

describe('paragraph', () => {
  it('cuts a long text to the number of lines asked for', async () => {
    const long = 'The quick brown fox jumps over the lazy dog. '.repeat(30).trim();
    const two = await paragraph('Ag\nAg', 20, '#000000', 400, 2);
    const cut = await paragraph(long, 20, '#000000', 400, 2);
    expect(cut.info.height).toBeLessThanOrEqual(two.info.height);
    expect(cut.info.width).toBeLessThanOrEqual(400);
    const all = await paragraph(long, 20, '#000000', 400, 50);
    expect(all.info.height).toBeGreaterThan(cut.info.height * 3);
  });

  it('keeps a line with accents whole when it fits', async () => {
    // Accents make the ink taller than a plain line: it must still count as one line.
    const credit = await paragraph('Solo título y crédito', 20, '#000000', 900, 1);
    const roomy = await paragraph('Solo título y crédito', 20, '#000000', 900, 5);
    expect([credit.info.width, credit.info.height]).toEqual([roomy.info.width, roomy.info.height]);
  });
});

describe('drawCaption', () => {
  it('draws only the details as the bottom-left pill, as a plain string did', async () => {
    const img = await blue(1200, 1600);
    const a = await drawCaption(img, '6 October 2019 · Rome, Italy', 1200, 1600, DEFAULT_PILL);
    const b = await drawCaption(img, { details: '6 October 2019 · Rome, Italy' }, 1200, 1600, DEFAULT_PILL);
    expect(Buffer.compare(await sharp(a).raw().toBuffer(), await sharp(b).raw().toBuffer())).toBe(0);
    const { px } = await pixels(a);
    // The pill is short: the bottom-right corner stays the photo.
    expect(white(px(1200 - 60, 1600 - 60))).toBe(false);
  });

  it('draws a title and text as a plate across the bottom', async () => {
    const img = await blue(1200, 1600);
    const out = await drawCaption(
      img,
      {
        title: 'Pillars of Creation',
        text: 'Towering columns of cold gas and dust in the Eagle Nebula, where new stars are forming. '.repeat(6),
        details: '6 October 2019',
        credit: '© NASA, ESA, CSA, STScI',
      },
      1200,
      1600,
      DEFAULT_PILL,
    );
    const { px } = await pixels(out);
    const margin = Math.round(1200 * 0.04);
    // The veil darkens the whole bottom edge, the top of the picture stays as it was.
    expect(px(1200 - 5, 1600 - 5).every((c) => c < 0xd5 * 0.25 + 3)).toBe(true);
    expect(px(600, 100)).toEqual([0x3a, 0x7b, 0xd5]);
    // White text across the lower part (a long text runs nearly the width of the picture)...
    const textIn = async (top: number, height: number) => {
      const { data } = await sharp(out).extract({ left: margin, top, width: 1200 - 2 * margin, height }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      let n = 0;
      for (let i = 0; i < data.length; i += 3) if (white([data[i], data[i + 1], data[i + 2]])) n++;
      return n;
    };
    expect(await textIn(1600 - 500, 500 - margin)).toBeGreaterThan(1000);
    // ...but cut to a few lines: none in the upper half.
    expect(await textIn(0, 800)).toBe(0);
  });

  it('takes a thinner veil for a short title than for a long text', async () => {
    const reach = async (caption: Parameters<typeof drawCaption>[1]) => {
      const { px } = await pixels(await drawCaption(await blue(1200, 1600), caption, 1200, 1600, DEFAULT_PILL));
      let y = 0;
      while (y < 1600 && px(1200 - 5, y)[2] === 0xd5) y++;
      return 1600 - y;
    };
    const short = await reach({ title: 'La pista roja' });
    const long = await reach({ title: 'La pista roja', text: 'Una carretera de montaña que sube entre pinos hasta el puerto. '.repeat(5) });
    expect(short).toBeGreaterThan(100);
    expect(long).toBeGreaterThan(short + 100);
  });

  /** The chips of a row in a flat colour: [left, right] of each, read along their middle where nothing is written over the edge. */
  const runs = async (buf: Buffer, colour: number[], y: number) => {
    const { px, info } = await pixels(buf);
    const on = (x: number) => px(x, y).some((v, i) => Math.abs(v - [0x3a, 0x7b, 0xd5][i]) > 3);
    const out: [number, number][] = [];
    for (let x = 0; x < info.width; x++) {
      if (!on(x)) continue;
      const from = x;
      while (x < info.width && on(x)) x++;
      out.push([from, x]);
    }
    expect(px(out[0][0] + 6, y)).toEqual(colour);
    return out;
  };
  const chips = { style: 'chips', bg: '#ff0000', text: '#ffffff' } as const;

  it('draws a chip per piece of data and leaves the rest of the picture alone', async () => {
    const parts = ['6 October 2019', 'Rome, Italy', 'low 2° · 80% rain'];
    const out = await drawCaption(await blue(1600, 1200), { details: parts.join(' · '), parts }, 1600, 1200, chips);
    const margin = 48;
    const mid = 1200 - margin - Math.round(1200 * 0.026);
    const row = await runs(out, [255, 0, 0], mid);
    expect(row).toHaveLength(3);
    expect(row[0][0]).toBe(margin);
    const { px } = await pixels(out);
    for (const [x, y] of [[5, 1195], [1590, mid], [row[2][1] + 5, mid], [row[0][1] + 5, mid], [800, 1000]]) expect(px(x, y)).toEqual([0x3a, 0x7b, 0xd5]);
    // Without the parts, one chip with the whole line.
    expect(await runs(await drawCaption(await blue(1600, 1200), parts.join(' · '), 1600, 1200, chips), [255, 0, 0], mid)).toHaveLength(1);
  });

  it('wraps chips that do not fit, and keeps a very long one inside the picture', async () => {
    const parts = ['6 October 2019', 'San Sebastián, Spain', 'low 2°, high 10° · 80% rain'];
    const out = await drawCaption(await blue(480, 800), { parts }, 480, 800, chips);
    const size = 14;
    const mid = 800 - 19 - size;
    expect(await runs(out, [255, 0, 0], mid)).toHaveLength(1);
    expect(await runs(out, [255, 0, 0], mid - 2 * size - Math.round(size * 0.45))).toHaveLength(2);
    const long = await drawCaption(await blue(480, 800), { parts: ['A very long place name '.repeat(12)] }, 480, 800, chips);
    const [[from, to]] = await runs(long, [255, 0, 0], 800 - 19 - 10);
    expect(from).toBe(19);
    expect(to).toBe(480 - 19);
  });

  it('draws bigger chips in the normal size', async () => {
    const width = async (size?: 'normal') => {
      const [[from, to]] = await runs(await drawCaption(await blue(1600, 1200), '6 October 2019', 1600, 1200, { ...chips, ...(size ? { size } : {}) }), [255, 0, 0], 1200 - 48 - 31);
      return to - from;
    };
    expect(await width('normal')).toBeGreaterThan((await width()) * 1.15);
  });

  it('puts a title and text on a card above the chips', async () => {
    const out = await drawCaption(await blue(1600, 1200), { title: 'Pillars of Creation', text: 'Columns of gas and dust. '.repeat(20), parts: ['6 October 2019'], credit: 'NASA' }, 1600, 1200, chips);
    const { px } = await pixels(out);
    const chipTop = 1200 - 48 - 62;
    // The gap between the card and the chip is the photo; the card is above it.
    expect(px(200, chipTop - 7)).toEqual([0x3a, 0x7b, 0xd5]);
    expect(px(200, chipTop - 24)).toEqual([255, 0, 0]);
    expect(px(1500, chipTop - 24)).toEqual([0x3a, 0x7b, 0xd5]);
    // A picture too short for the card still gets its chips, and nothing breaks.
    await expect(drawCaption(await blue(800, 100), { title: 'Title', text: 'Text', parts: ['2019'] }, 800, 100, chips)).resolves.toBeInstanceOf(Buffer);
  });

  it('renders a plate through the pipeline at the panel size', async () => {
    const src = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#203040' } }).jpeg().toBuffer();
    const out = await renderForFrame(src, {
      width: 1200,
      height: 1600,
      landscape: true,
      rotate: 90,
      fit: 'cover',
      bg: '#ffffff',
      caption: { title: 'A title', text: 'Some text about the picture.' },
      pill: { bg: 'auto' },
      format: { type: 'png', palette: 'spectra6' },
    });
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([1200, 1600]);
  });
});
