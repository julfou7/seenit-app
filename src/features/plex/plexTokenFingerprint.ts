/**
 * SEENIT-SECURITY-007 (#1164) : empreinte non secrète du jeton Plex. Le jeton est scellé côté serveur ;
 * `authTokenId` permet à chaque appareil de vérifier, sans le déchiffrer, que son jeton local est encore
 * celui du compte (révocation Plex, SEENIT-PLEX-004). SHA-256 synchrone en TypeScript pur : la comparaison
 * se fait dans des transactions et des écoutes temps réel où `crypto.subtle` (asynchrone) ne convient pas,
 * et le même module sert au backend pour que les deux empreintes soient identiques.
 */
// Constantes SHA-256 (FIPS 180-4) : parties fractionnaires des racines carrées (H) et cubiques (K) des premiers
// nombres premiers, calculées au chargement plutôt qu'écrites en dur (bundle d'entrée plus léger).
const H0 = new Uint32Array(8);
const K = new Uint32Array(64);
for (let candidate = 2, found = 0; found < 64; candidate += 1) {
  let prime = true;
  for (let divisor = 2; divisor * divisor <= candidate; divisor += 1) if (candidate % divisor === 0) { prime = false; break; }
  if (!prime) continue;
  if (found < 8) H0[found] = (Math.sqrt(candidate) % 1) * 0x100000000;
  K[found] = (Math.cbrt(candidate) % 1) * 0x100000000;
  found += 1;
}

const rotr = (value: number, bits: number) => (value >>> bits) | (value << (32 - bits));

export function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const data = new Uint8Array(paddedLength);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  const bitLength = bytes.length * 8;
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  const hash = H0.slice();
  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i += 1) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    hash[0] += a; hash[1] += b; hash[2] += c; hash[3] += d;
    hash[4] += e; hash[5] += f; hash[6] += g; hash[7] += h;
  }
  return Array.from(hash, word => word.toString(16).padStart(8, '0')).join('');
}

/** Empreinte stockée dans `settings/plex.authTokenId` à côté du jeton scellé. */
export function plexTokenFingerprint(token: string): string {
  return `sha256:${sha256Hex(`seenit:plex-token:${token.trim()}`)}`;
}
