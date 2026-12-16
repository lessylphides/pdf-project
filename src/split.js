// Saving page ranges as separate files ("쪽 범위로 나눠 저장"): reading the
// ranges a person types, estimating each file's size before it is made, and
// proposing ranges that stay under a size limit. Pictures keep their quality;
// a file only gets smaller by carrying fewer pages.
import { PDFArray, PDFDict, PDFDocument, PDFPageLeaf, PDFRef, PDFStream } from 'pdf-lib';

export const MB = 1024 * 1024;

/**
 * "1-20, 21-40, 45" -> [{ from: 0, to: 19 }, …] (0-based, inclusive).
 * Returns { ranges } or { error } (a message to show).
 */
export function parseRanges(text, pageCount) {
  const parts = String(text || '').split(/[,，\s]+/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return { error: '나눌 쪽 범위를 입력하세요. 예: 1-20, 21-40' };
  const ranges = [];
  for (const part of parts) {
    const m = /^(\d+)(?:\s*[-~–—]\s*(\d+))?$/.exec(part);
    if (!m) return { error: `"${part}"는 쪽 범위로 읽을 수 없습니다. 예: 1-20` };
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < 1 || a > pageCount || b > pageCount) return { error: `${part}: 이 문서는 1~${pageCount}쪽입니다.` };
    if (b < a) return { error: `${part}: 앞 숫자가 뒤 숫자보다 클 수 없습니다.` };
    ranges.push({ from: a - 1, to: b - 1 });
  }
  return { ranges };
}

export const formatRange = (r) => (r.from === r.to ? `${r.from + 1}` : `${r.from + 1}-${r.to + 1}`);
export const formatRanges = (ranges) => ranges.map(formatRange).join(', ');

/**
 * What each page carries into a saved file: the indirect objects it uses
 * (page content, pictures, fonts…), found by following references from the
 * page without going back up to the page tree or over to other pages.
 * @param sources [{ bytes }]   pages [{ src, index, annotations }]   images Map(id -> { bytes })
 * @returns {Promise<{ objects: Map<string, number>[], fixed: number }>}
 */
export async function pageFootprints(sources, pages, images) {
  const docs = new Map();
  const getDoc = async (src) => {
    if (!docs.has(src)) {
      let doc = null;
      try {
        doc = await PDFDocument.load(sources[src].bytes, { updateMetadata: false, ignoreEncryption: true });
      } catch { /* damaged file: no estimate for its pages */ }
      docs.set(src, doc);
    }
    return docs.get(src);
  };
  const objects = [];
  for (const pg of pages) {
    const map = new Map();
    const doc = pg.src != null ? await getDoc(pg.src) : null;
    const page = doc?.getPages()[pg.index];
    if (page) {
      const ctx = doc.context;
      const visit = (obj, depth) => {
        if (!obj || depth > 64) return;
        if (obj instanceof PDFRef) {
          const key = `${pg.src}:${obj.tag}`;
          if (map.has(key)) return;
          const target = ctx.lookup(obj);
          if (!target || target instanceof PDFPageLeaf) return; // another page (link destinations)
          map.set(key, objectSize(target));
          visit(target, depth + 1);
          return;
        }
        if (obj instanceof PDFDict || obj instanceof PDFStream) {
          const dict = obj instanceof PDFStream ? obj.dict : obj;
          for (const [k, v] of dict.entries()) {
            const name = k.asString();
            if (name === '/Parent' || name === '/P' || name === '/Dest') continue;
            visit(v, depth + 1);
          }
        } else if (obj instanceof PDFArray) {
          for (let i = 0; i < obj.size(); i++) visit(obj.get(i), depth + 1);
        }
      };
      map.set(`page:${pg.src}:${pg.index}`, 200);
      visit(page.node, 0);
    } else {
      map.set(`blank:${objects.length}`, 300);
    }
    // Pictures, signatures and stamps placed on the page in this app.
    for (const a of pg.annotations || []) {
      const img = a.imageId && images?.get(a.imageId);
      if (img) map.set(`img:${a.imageId}`, img.bytes.length + 200);
    }
    objects.push(map);
  }
  return { objects, fixed: 4096 };
}

function objectSize(obj) {
  if (obj instanceof PDFStream) {
    let len = 0;
    try { len = obj.getContentsSize(); } catch { len = obj.contents?.length || 0; }
    return len + 120;
  }
  return 80;
}

/** Estimated size of a file with pages from..to (0-based, inclusive). */
export function rangeSize(footprints, from, to) {
  const used = new Map();
  for (let i = from; i <= to; i++) for (const [k, v] of footprints.objects[i]) used.set(k, v);
  let total = footprints.fixed;
  for (const v of used.values()) total += v;
  return total;
}

function greedy(footprints, limit) {
  const n = footprints.objects.length;
  const ranges = [];
  let from = 0;
  while (from < n) {
    let to = from;
    while (to + 1 < n && rangeSize(footprints, from, to + 1) <= limit) to++;
    ranges.push({ from, to });
    from = to + 1;
  }
  return ranges;
}

/**
 * Splits pages 1..n into consecutive ranges whose estimated size stays under
 * `limit`, with as few files as possible and the files about the same size.
 * A single page bigger than the limit gets a range of its own (it cannot be
 * made smaller without lowering picture quality).
 */
export function autoRanges(footprints, limit) {
  const fewest = greedy(footprints, limit);
  if (fewest.length <= 1) return fewest;
  // The smallest limit that still needs no more files gives even parts.
  let lo = 0, hi = limit;
  for (let i = 0; i < 30 && hi - lo > 1024; i++) {
    const mid = (lo + hi) / 2;
    if (greedy(footprints, mid).length <= fewest.length) hi = mid;
    else lo = mid;
  }
  return greedy(footprints, hi);
}

export const formatMB = (bytes) => (bytes >= 10 * MB ? `${Math.round(bytes / MB)}MB` : bytes >= MB ? `${(bytes / MB).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`);
