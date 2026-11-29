// Node zlib subset used by kordoc, on fflate.
import { inflateSync as rawInflate, deflateSync as rawDeflate, unzlibSync, zlibSync } from 'fflate';
import { Buffer } from 'buffer';
const B = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength);
const u8 = (x) => (x instanceof Uint8Array ? x : new Uint8Array(x));
export const inflateRawSync = (d) => B(rawInflate(u8(d)));
export const deflateRawSync = (d, o) => B(rawDeflate(u8(d), { level: o?.level ?? 6 }));
export const inflateSync = (d) => B(unzlibSync(u8(d)));
export const deflateSync = (d, o) => B(zlibSync(u8(d), { level: o?.level ?? 6 }));
const later = (fn) => (d, o, cb) => {
  if (typeof o === 'function') { cb = o; o = undefined; }
  queueMicrotask(() => { let r; try { r = fn(d, o); } catch (e) { cb(e); return; } cb(null, r); });
};
export const deflate = later(deflateSync), inflate = later(inflateSync), deflateRaw = later(deflateRawSync), inflateRaw = later(inflateRawSync);
export const constants = { Z_SYNC_FLUSH: 2, Z_FINISH: 4, Z_BEST_COMPRESSION: 9, Z_DEFAULT_COMPRESSION: -1 };
export default { inflateRawSync, deflateRawSync, inflateSync, deflateSync, deflate, inflate, deflateRaw, inflateRaw, constants };
