// SEED block cipher (KISA; RFC 4269, TTA KO-12.0004) in CBC mode with PKCS#7
// padding. Used to open the National Tax Service's encrypted e-mail
// (보안메일), which carries tax invoices encrypted with SEED-CBC.
// Checked against OpenSSL's SEED in the tests.

// The two S-boxes of the standard; the four G-function tables are built from them.
const S1 = hexBytes(
  'a985d6d3541dac255d43181e51fcca632844209de0e2c817a58f037bbb13d2ee' +
  '708c3fa832ddf674ec950b575c5bbd01241c739810ccf2d92ce772839bd186c9' +
  '6050a3eb0db69e4fb75ac678a612afd561c3b441527d8d081f9900190453f7e1' +
  'fd762f27b08b0eaba26e934d697c090abfeff3c58714fe64de2e4b1a06216b66' +
  '02f5928a0cb37ed07a4796e52680addfa13037ae36152238f4a7454c81e98497' +
  '35cbce3c7111c78975fbdaf8945982c4ff493967c0cfd7b80f8e4223916cdba4' +
  '34f148c26f3d2d40be3ebcc1aaba4e553bdc687f9cd84a5677a0ed46b52b65fa' +
  'e3b9b19f5ef9e6b231ea6d5fe4f0cd88163a58d462290733e81b0579906a2a9a',
);
const S2 = hexBytes(
  '38e82da6cfdeb3b8af6055c7446f6b5bc36233b529a0e2a7d39111061cbc364b' +
  'ef886ca817c416f4c245e1d63f3d8e98284ef63ea5f90ddfd82b667a272ff172' +
  '42d441c07367ac8bf7ad801fca2caa34d20beee95d9418f857ae08c513cd86b9' +
  'ff7dc131f58a6ab1d120d7022204687107db9d9961bee659dd5190dc9aa3abd0' +
  '810f471ae3ec8dbf967b5ca2a163234dc89e9c3a0c2eba6e9f5af292f34978cc' +
  '15fb70757f351003646dc674d5b4ea097619fe4012e0bd05fa01f02a5ea95643' +
  '8514899bb0e5487997fc1e82218c1b5f7754b21d254f0046ed5852eb7edac9fd' +
  '3095653cb6e4bb7c0e5039263284699337e724a4cb530a87d94c838fce3b4ab7',
);
const MASK = [0xfc, 0xf3, 0xcf, 0x3f];

function hexBytes(h) {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}

const SS = [0, 1, 2, 3].map((k) => {
  const s = k % 2 ? S2 : S1;
  const t = new Uint32Array(256);
  for (let x = 0; x < 256; x++) {
    let v = 0;
    for (let b = 0; b < 4; b++) v |= (s[x] & MASK[(b + k) % 4]) << (8 * b);
    t[x] = v >>> 0;
  }
  return t;
});
const G = (x) => (SS[0][x & 255] ^ SS[1][(x >>> 8) & 255] ^ SS[2][(x >>> 16) & 255] ^ SS[3][x >>> 24]) >>> 0;

function keySchedule(key) {
  if (key.length !== 16) throw new Error('SEED key must be 16 bytes');
  const dv = new DataView(key.buffer, key.byteOffset, 16);
  let A = dv.getUint32(0), B = dv.getUint32(4), C = dv.getUint32(8), D = dv.getUint32(12);
  const K = new Uint32Array(32);
  let kc = 0x9e3779b9;
  for (let i = 0; i < 16; i++) {
    K[2 * i] = G((A + C - kc) >>> 0);
    K[2 * i + 1] = G((B - D + kc) >>> 0);
    if (i % 2 === 0) { // (A||B) >>> 8
      const t = A;
      A = ((A >>> 8) | (B << 24)) >>> 0;
      B = ((B >>> 8) | (t << 24)) >>> 0;
    } else { // (C||D) <<< 8
      const t = C;
      C = ((C << 8) | (D >>> 24)) >>> 0;
      D = ((D << 8) | (t >>> 24)) >>> 0;
    }
    kc = ((kc << 1) | (kc >>> 31)) >>> 0;
  }
  return K;
}

function crypt(K, inp, out, decrypt) {
  let L0 = inp[0], L1 = inp[1], R0 = inp[2], R1 = inp[3];
  for (let r = 0; r < 16; r++) {
    const k = decrypt ? 15 - r : r;
    let t0 = (R0 ^ K[2 * k]) >>> 0;
    let t1 = (R1 ^ K[2 * k + 1]) >>> 0;
    t1 = G((t1 ^ t0) >>> 0);
    t0 = G((t0 + t1) >>> 0);
    t1 = G((t1 + t0) >>> 0);
    t0 = (t0 + t1) >>> 0;
    const n0 = (L0 ^ t0) >>> 0, n1 = (L1 ^ t1) >>> 0;
    L0 = R0; L1 = R1; R0 = n0; R1 = n1;
  }
  // No swap after the last round.
  out[0] = R0; out[1] = R1; out[2] = L0; out[3] = L1;
}

const readBlock = (dv, o, w) => { for (let i = 0; i < 4; i++) w[i] = dv.getUint32(o + 4 * i); };
const writeBlock = (dv, o, w) => { for (let i = 0; i < 4; i++) dv.setUint32(o + 4 * i, w[i]); };

/** SEED-CBC decryption with PKCS#7 padding. Returns null when the padding is wrong (wrong key). */
export function seedCbcDecrypt(key, iv, data) {
  if (!data.length || data.length % 16) return null;
  const K = keySchedule(key);
  const out = new Uint8Array(data.length);
  const din = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const dout = new DataView(out.buffer);
  const prev = new Uint32Array(4), cur = new Uint32Array(4), pt = new Uint32Array(4);
  readBlock(new DataView(iv.buffer, iv.byteOffset, 16), 0, prev);
  for (let o = 0; o < data.length; o += 16) {
    readBlock(din, o, cur);
    crypt(K, cur, pt, true);
    for (let i = 0; i < 4; i++) pt[i] ^= prev[i];
    writeBlock(dout, o, pt);
    prev.set(cur);
  }
  const pad = out[out.length - 1];
  if (pad < 1 || pad > 16) return null;
  for (let i = out.length - pad; i < out.length; i++) if (out[i] !== pad) return null;
  return out.subarray(0, out.length - pad);
}

/** SEED-CBC encryption with PKCS#7 padding (the tests use it to make sample mails). */
export function seedCbcEncrypt(key, iv, data) {
  const K = keySchedule(key);
  const pad = 16 - (data.length % 16);
  const inp = new Uint8Array(data.length + pad);
  inp.set(data);
  inp.fill(pad, data.length);
  const out = new Uint8Array(inp.length);
  const din = new DataView(inp.buffer), dout = new DataView(out.buffer);
  const prev = new Uint32Array(4), cur = new Uint32Array(4);
  readBlock(new DataView(iv.buffer, iv.byteOffset, 16), 0, prev);
  for (let o = 0; o < inp.length; o += 16) {
    readBlock(din, o, cur);
    for (let i = 0; i < 4; i++) cur[i] ^= prev[i];
    crypt(K, cur, prev, false);
    writeBlock(dout, o, prev);
  }
  return out;
}
