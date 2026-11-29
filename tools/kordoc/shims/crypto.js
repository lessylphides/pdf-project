// Node crypto subset: synchronous SHA-1/SHA-256 for hashing; ciphers are only
// used for password-protected/distribution documents, which are not supported.
import { Buffer } from 'buffer';
const K = new Uint32Array([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
function pad(msg) {
  const l = msg.length, n = ((l + 9 + 63) >> 6) << 6, b = new Uint8Array(n);
  b.set(msg); b[l] = 0x80; const dv = new DataView(b.buffer);
  dv.setUint32(n - 4, (l * 8) >>> 0); dv.setUint32(n - 8, Math.floor(l / 0x20000000));
  return dv;
}
const rotr = (x, n) => (x >>> n) | (x << (32 - n));
function sha256(msg) {
  const dv = pad(msg), w = new Uint32Array(64);
  let h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  for (let o = 0; o < dv.byteLength; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) { const s0 = rotr(w[i-15],7)^rotr(w[i-15],18)^(w[i-15]>>>3), s1 = rotr(w[i-2],17)^rotr(w[i-2],19)^(w[i-2]>>>10); w[i] = (w[i-16]+s0+w[i-7]+s1)|0; }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) { const t1 = (hh+(rotr(e,6)^rotr(e,11)^rotr(e,25))+((e&f)^(~e&g))+K[i]+w[i])|0, t2 = ((rotr(a,2)^rotr(a,13)^rotr(a,22))+((a&b)^(a&c)^(b&c)))|0; hh=g; g=f; f=e; e=(d+t1)|0; d=c; c=b; b=a; a=(t1+t2)|0; }
    h = [h[0]+a, h[1]+b, h[2]+c, h[3]+d, h[4]+e, h[5]+f, h[6]+g, h[7]+hh].map((x) => x | 0);
  }
  const out = new DataView(new ArrayBuffer(32)); h.forEach((x, i) => out.setUint32(i * 4, x >>> 0)); return new Uint8Array(out.buffer);
}
function sha1(msg) {
  const dv = pad(msg), w = new Uint32Array(80);
  let h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const rotl = (x, n) => (x << n) | (x >>> (32 - n));
  for (let o = 0; o < dv.byteLength; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 80; i++) w[i] = rotl(w[i-3]^w[i-8]^w[i-14]^w[i-16], 1);
    let [a, b, c, d, e] = h;
    for (let i = 0; i < 80; i++) { const [f, k] = i < 20 ? [(b&c)|(~b&d), 0x5a827999] : i < 40 ? [b^c^d, 0x6ed9eba1] : i < 60 ? [(b&c)|(b&d)|(c&d), 0x8f1bbcdc] : [b^c^d, 0xca62c1d6]; const t = (rotl(a,5)+f+e+k+w[i])|0; e=d; d=c; c=rotl(b,30); b=a; a=t; }
    h = [h[0]+a, h[1]+b, h[2]+c, h[3]+d, h[4]+e].map((x) => x | 0);
  }
  const out = new DataView(new ArrayBuffer(20)); h.forEach((x, i) => out.setUint32(i * 4, x >>> 0)); return new Uint8Array(out.buffer);
}
export function createHash(alg) {
  const parts = [];
  const api = {
    update(d, enc) { parts.push(typeof d === 'string' ? Buffer.from(d, enc || 'utf8') : new Uint8Array(d.buffer ?? d, d.byteOffset ?? 0, d.byteLength ?? d.length)); return api; },
    digest(enc) {
      const all = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
      const a = String(alg).toLowerCase().replace('-', '');
      const r = Buffer.from(a === 'sha1' ? sha1(all) : a === 'sha256' ? sha256(all) : (() => { throw new Error(`hash ${alg} unsupported`); })());
      return enc ? r.toString(enc) : r;
    },
  };
  return api;
}
export const randomUUID = () => globalThis.crypto.randomUUID();
const unsupported = () => { throw new Error('암호화·배포용 문서는 이 앱에서 지원하지 않습니다'); };
export const createCipheriv = unsupported, createDecipheriv = unsupported, pbkdf2Sync = unsupported;
export const timingSafeEqual = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
export default { createHash, randomUUID, createCipheriv, createDecipheriv, pbkdf2Sync, timingSafeEqual };
