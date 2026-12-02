// The National Tax Service's encrypted e-mail (국세청 보안메일), the .html
// file Hometax sends with an electronic tax invoice.
//
// The file is a web page whose script (downloaded from Hometax when it is
// opened) decrypts hidden fields with the recipient's business registration
// number (or resident registration number). This module does the same on
// the device, without contacting Hometax:
//   idCriHeader            base64, each byte XOR-ed with one key byte; "Key:Value" lines
//                          (ContentEncryptionAlgorithm, HashKey, AttachFileName, …)
//   idCriPcContents        the invoice as a web page, encrypted
//   idCriAttachContents<n> attached files (the invoice XML), base64 text, encrypted
// Encryption: SEED-CBC, key = MD5(number), zero IV, PKCS#7 padding.
// HashKey is the MD5 (hex) of the number, encrypted: it tells a wrong number apart.
import { seedCbcDecrypt } from './seed.js';

export class SecureMailError extends Error {}

const field = (html, id) => {
  const m = new RegExp(`id=["']${id}["'][^>]*?value=["']([^"']*)["']`).exec(html)
    || new RegExp(`value=["']([^"']*)["'][^>]*?id=["']${id}["']`).exec(html);
  return m ? m[1] : null;
};

/** Whether text (the start of a file) is a Hometax secure mail. */
export function isSecureMail(text) {
  return text.includes('idCriHeader') && text.includes('idCriPcContents');
}

const b64 = (s) => Uint8Array.from(atob(s.replace(/\s+/g, '')), (c) => c.charCodeAt(0));

/** Reads the header: { algorithm, hint, hashKey, attachments: [{ name, tagId, size }] }. */
export function readHeader(html) {
  const raw = field(html, 'idCriHeader');
  if (!raw) throw new SecureMailError('국세청 보안메일 형식이 아닙니다.');
  const bytes = b64(raw);
  // The key byte is not stored; the header always starts with a known word.
  const want = 'ContentEncryptionAlgorithm';
  let key = -1;
  for (let k = 0; k < 256 && key < 0; k++) {
    let ok = true;
    for (let i = 0; i < want.length; i++) if ((bytes[i] ^ k) !== want.charCodeAt(i)) { ok = false; break; }
    if (ok) key = k;
  }
  if (key < 0) throw new SecureMailError('보안메일 머리 정보를 읽지 못했습니다. 이 형식은 아직 지원하지 않습니다.');
  const text = new TextDecoder().decode(bytes.map((b) => b ^ key));
  const entries = text.split(/\r?\n/).map((l) => {
    const i = l.indexOf(':');
    return i < 0 ? null : [l.slice(0, i).trim(), l.slice(i + 1).trim()];
  }).filter(Boolean);
  const get = (k) => entries.find(([n]) => n === k)?.[1];
  const all = (k) => entries.filter(([n]) => n === k).map(([, v]) => v);
  // Several attachments appear as repeated lines, "a|b" lists or numbered keys (AttachFileName1 …).
  const list = (k) => {
    const repeated = all(k).flatMap((v) => v.split('|'));
    for (let i = 1; get(`${k}${i}`) != null; i++) repeated.push(get(`${k}${i}`));
    return repeated.filter((v) => v !== '');
  };
  const names = list('AttachFileName'), tags = list('AttachFileTagID'), sizes = list('AttachFileSize');
  return {
    algorithm: get('ContentEncryptionAlgorithm'),
    hint: get('HintKey') || '',
    hashKey: get('HashKey'),
    attachments: names.map((name, i) => ({ name, tagId: tags[i] || `idCriAttachContents${i}`, size: Number(sizes[i]) || 0 })),
  };
}

const ZERO_IV = new Uint8Array(16);
export const ALGORITHMS = { 1: 'AES', 2: 'SEED', 3: 'ARIA' };

/** AES-CBC with the browser's own implementation; null when the key is wrong. */
async function aesCbcDecrypt(key, iv, data) {
  try {
    const k = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['decrypt']);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, k, data));
  } catch {
    return null;
  }
}

/**
 * Opens a secure mail.
 * @param {string} html the .html file as text
 * @param {string} password business or resident registration number (hyphens are ignored)
 * @returns {Promise<{ body: string, attachments: { name: string, bytes: Uint8Array }[], algorithm: string } | null>} null for a wrong number
 */
export async function openSecureMail(html, password) {
  const header = readHeader(html);
  const algorithm = ALGORITHMS[header.algorithm];
  // SEED is what Hometax uses today. AES is accepted too (the format allows
  // it); ARIA is not supported.
  if (algorithm !== 'SEED' && algorithm !== 'AES') {
    throw new SecureMailError(`이 보안메일의 암호 방식(${algorithm || header.algorithm})은 아직 지원하지 않습니다. 홈택스에서 세금계산서 XML을 내려받아 열어 주세요.`);
  }
  const digits = String(password).replace(/[^0-9A-Za-z]/g, '');
  const key = md5(new TextEncoder().encode(digits));
  const decrypt = async (s) => {
    if (!s) return null;
    const data = b64(s);
    return algorithm === 'SEED' ? seedCbcDecrypt(key, ZERO_IV, data) : aesCbcDecrypt(key, ZERO_IV, data);
  };
  if (header.hashKey) {
    const check = await decrypt(header.hashKey);
    if (!check || new TextDecoder().decode(check).trim().toLowerCase() !== toHex(key)) return null;
  }
  const bodyBytes = (await decrypt(field(html, 'idCriPcContents'))) || (await decrypt(field(html, 'idCriMobileContents')));
  if (!bodyBytes) return null;
  const attachments = [];
  for (const a of header.attachments) {
    const enc = await decrypt(field(html, a.tagId));
    if (!enc) continue;
    // An attachment decrypts to base64 text of the file.
    const text = new TextDecoder().decode(enc).trim();
    attachments.push({ name: a.name, bytes: /^[A-Za-z0-9+/=\s]+$/.test(text) ? b64(text) : enc });
  }
  return { body: new TextDecoder().decode(bodyBytes).replace(/^\uFEFF/, ''), attachments, hint: header.hint, algorithm };
}

const toHex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');

// MD5 (RFC 1321): only to derive the key the secure mail format prescribes.
const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

export function md5(bytes) {
  const n = bytes.length;
  const len = (((n + 8) >> 6) + 1) * 64;
  const m = new Uint8Array(len);
  m.set(bytes);
  m[n] = 0x80;
  const dv = new DataView(m.buffer);
  dv.setUint32(len - 8, (n * 8) >>> 0, true);
  dv.setUint32(len - 4, Math.floor(n / 0x20000000), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const w = new Uint32Array(16);
  for (let o = 0; o < len; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const t = d;
      d = c;
      c = b;
      const x = (a + f + MD5_K[i] + w[g]) >>> 0;
      const s = MD5_S[(i >> 4) * 4 + (i % 4)];
      b = (b + ((x << s) | (x >>> (32 - s)))) >>> 0;
      a = t;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  [a0, b0, c0, d0].forEach((v, i) => ov.setUint32(i * 4, v, true));
  return out;
}
