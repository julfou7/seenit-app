import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { inflateSync } from 'node:zlib';

// #809 : quatre PNG embarqués étaient illisibles (logos Netflix, France TV, CANAL+ et une marque
// inutilisée), car un binaire écrit comme du texte via une API voit ses octets > 0x7F remplacés par
// EF BF BD (caractère de remplacement UTF-8). Toute image publique doit rester décodable.
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const UTF8_REPLACEMENT = Buffer.from([0xef, 0xbf, 0xbd]);

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function listPngs(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return listPngs(path);
    return name.toLowerCase().endsWith('.png') ? [path] : [];
  });
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const BIT_DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
// Passes Adam7 : [départ x, départ y, pas x, pas y].
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

/**
 * #837 (revue Codex #836) : un flux zlib valide ne suffit pas. Les lignes décodées sont celles qu'annonce IHDR
 * (premier chunk, 13 octets, profondeur et type de couleur admis), chacune commençant par un filtre 0..4.
 */
function scanlineDefect(header: Buffer, data: Buffer, hasPalette: boolean): string | null {
  const width = header.readUInt32BE(0), height = header.readUInt32BE(4);
  const [bitDepth, colorType, compression, filter, interlace] = header.subarray(8, 13);
  if (!width || !height) return 'IHDR : dimensions nulles';
  const channels = CHANNELS[colorType];
  if (!channels || !BIT_DEPTHS[colorType].includes(bitDepth)) return 'IHDR : profondeur ou type de couleur invalide';
  if (compression !== 0 || filter !== 0 || interlace > 1) return 'IHDR : méthode inconnue';
  if (colorType === 3 && !hasPalette) return 'PLTE manquant avant IDAT';
  const passes = interlace ? ADAM7.map(([x, y, dx, dy]) => [Math.ceil(Math.max(0, width - x) / dx), Math.ceil(Math.max(0, height - y) / dy)]) : [[width, height]];
  let offset = 0;
  for (const [passWidth, passHeight] of passes) {
    if (!passWidth || !passHeight) continue;
    const rowBytes = Math.ceil(passWidth * channels * bitDepth / 8);
    for (let row = 0; row < passHeight; row += 1) {
      if (offset + 1 + rowBytes > data.length) return 'données d’image incomplètes';
      if (data[offset] > 4) return 'filtre de ligne invalide';
      offset += 1 + rowBytes;
    }
  }
  return offset === data.length ? null : 'données d’image en trop';
}

/** Erreur lisible, ou null si le PNG est intact (signature, IHDR, CRC de chaque chunk, IEND, lignes IDAT). */
export function pngDefect(bytes: Buffer): string | null {
  if (bytes.subarray(0, 3).equals(UTF8_REPLACEMENT)) return 'binaire écrit comme du texte (EF BF BD au lieu de 0x89)';
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'signature PNG absente';
  const idat: Buffer[] = [];
  let header: Buffer | null = null;
  let hasPalette = false;
  for (let offset = 8; offset < bytes.length;) {
    if (offset + 12 > bytes.length) return 'chunk tronqué';
    const length = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8);
    const name = type.toString('latin1');
    const end = offset + 12 + length;
    if (end > bytes.length) return `chunk ${name} tronqué`;
    const payload = bytes.subarray(offset + 8, offset + 8 + length);
    if (crc32(Buffer.concat([type, payload])) !== bytes.readUInt32BE(offset + 8 + length)) return `CRC invalide (${name})`;
    if (offset === 8) {
      if (name !== 'IHDR' || length !== 13) return 'IHDR absent ou invalide';
      header = payload;
    } else if (name === 'IHDR') return 'IHDR en double';
    if (name === 'PLTE') hasPalette = true;
    if (name === 'IDAT') idat.push(payload);
    if (name === 'IEND') {
      if (!idat.length) return 'IDAT manquant';
      let data: Buffer;
      try { data = inflateSync(Buffer.concat(idat)); } catch { return 'flux IDAT non décodable'; }
      return scanlineDefect(header!, data, hasPalette);
    }
    offset = end;
  }
  return 'IEND manquant';
}

test('#809 toutes les images PNG publiques sont décodables', () => {
  const pngs = listPngs('public');
  assert.ok(pngs.length >= 10, 'les assets publics sont bien inventoriés');
  const defects = pngs.map(path => [path, pngDefect(readFileSync(path))] as const).filter(([, defect]) => defect);
  assert.deepEqual(defects, [], 'image publique illisible');
});

test('#809 le contrôle reconnaît la corruption d’un binaire écrit comme du texte', () => {
  const valid = readFileSync('public/brand/providers/netflix.png');
  assert.equal(pngDefect(valid), null);
  const asText = Buffer.from(valid.toString('utf8'), 'utf8');
  assert.match(pngDefect(asText) || '', /écrit comme du texte/);
  const flipped = Buffer.from(valid);
  flipped[flipped.length - 20] ^= 0xff;
  assert.match(pngDefect(flipped) || '', /CRC invalide|IDAT|tronqué/);
});

test('#837 un PNG aux CRC valides mais sans IHDR, ou aux lignes d’image invalides, est refusé', async () => {
  const { deflateSync } = await import('node:zlib');
  const chunk = (name: string, payload: Buffer) => {
    const type = Buffer.from(name, 'latin1');
    const length = Buffer.alloc(4); length.writeUInt32BE(payload.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([type, payload])));
    return Buffer.concat([length, type, payload, crc]);
  };
  const ihdr = (width: number, height: number) => { const b = Buffer.alloc(13); b.writeUInt32BE(width); b.writeUInt32BE(height, 4); b[8] = 8; b[9] = 6; return b; };
  const png = (...chunks: Buffer[]) => Buffer.concat([PNG_SIGNATURE, ...chunks, chunk('IEND', Buffer.alloc(0))]);
  const rows = (filter: number) => Buffer.concat([Buffer.from([filter]), Buffer.alloc(8), Buffer.from([filter]), Buffer.alloc(8)]);
  assert.equal(pngDefect(png(chunk('IHDR', ihdr(2, 2)), chunk('IDAT', deflateSync(rows(0))))), null, 'PNG 2×2 RGBA minimal valide');
  assert.match(pngDefect(png(chunk('IDAT', deflateSync(rows(0))))) || '', /IHDR absent/);
  assert.match(pngDefect(png(chunk('IHDR', ihdr(2, 2)), chunk('IDAT', deflateSync(Buffer.from('pas une image'))))) || '', /incomplètes|filtre|en trop/);
  assert.match(pngDefect(png(chunk('IHDR', ihdr(2, 2)), chunk('IDAT', deflateSync(rows(9))))) || '', /filtre de ligne invalide/);
  assert.match(pngDefect(png(chunk('IHDR', ihdr(2, 3)), chunk('IDAT', deflateSync(rows(0))))) || '', /incomplètes/);
});
