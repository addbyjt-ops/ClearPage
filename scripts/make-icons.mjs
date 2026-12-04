#!/usr/bin/env node
// Draws the ClearPage icon (green rounded square with a white "blocked" ring)
// as PNGs with no dependencies. Run: node scripts/make-icons.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'icons');
mkdirSync(OUT, { recursive: true });

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

function icon(size) {
  const rows = [];
  const r = size * 0.22;          // corner radius
  const c = size / 2;
  const ringOuter = size * 0.32, ringInner = size * 0.22, bar = size * 0.055;
  const S = 4;                    // supersampling for smooth edges
  for (let y = 0; y < size; y++) {
    const row = [0];
    for (let x = 0; x < size; x++) {
      let bg = 0, white = 0;
      for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
        const px = x + (sx + 0.5) / S, py = y + (sy + 0.5) / S;
        const dx = Math.max(r - px, 0, px - (size - r)), dy = Math.max(r - py, 0, py - (size - r));
        if (dx * dx + dy * dy > r * r) continue;
        bg++;
        const d = Math.hypot(px - c, py - c);
        const diag = Math.abs((px - c) - (py - c)) / Math.SQRT2; // distance to the "\" diagonal
        if ((d <= ringOuter && d >= ringInner) || (d < ringInner && diag < bar)) white++;
      }
      const a = bg / (S * S), w = bg ? white / bg : 0;
      const mix = (g, wv) => Math.round(g * (1 - w) + wv * w);
      row.push(mix(0x1f, 255), mix(0x8f, 255), mix(0x5f, 255), Math.round(a * 255));
    }
    rows.push(Buffer.from(row));
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const s of [16, 32, 48, 96, 128, 256, 512, 1024]) writeFileSync(join(OUT, `icon-${s}.png`), icon(s));
console.log('icons written to', OUT);
