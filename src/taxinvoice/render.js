// Draws a tax invoice (parse.js) as an A4 PDF page laid out like the legal
// form: supplier in red, buyer in blue, the amounts, the item lines and the
// payment breakdown. All text is real text (searchable, copyable).
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { retainGlyphs } from '../sfnt.js';
import { AMENDMENT, PAYMENT, formatAmount, formatDate, formatId, formatIssueId, hasTax, titleOf } from './parse.js';

const A4 = [595.28, 841.89];
const M = 28; // page margin
const RED = { line: rgb(0.78, 0.16, 0.16), fill: rgb(0.99, 0.93, 0.93), text: rgb(0.62, 0.1, 0.1) };
const BLUE = { line: rgb(0.16, 0.34, 0.74), fill: rgb(0.92, 0.95, 1), text: rgb(0.1, 0.24, 0.6) };
const INK = rgb(0.08, 0.09, 0.11);
const GRAY = rgb(0.42, 0.45, 0.5);
const GRID = rgb(0.35, 0.37, 0.42);
const HEAD = rgb(0.95, 0.96, 0.97);

/**
 * @param invoice parseTaxInvoice() result
 * @param env { loadFont(key) -> bytes } for 'gothic-400' and 'gothic-700'
 * @returns {Promise<Uint8Array>} PDF
 */
export async function renderTaxInvoice(invoice, env) {
  const [regular, bold] = await Promise.all([env.loadFont('gothic-400'), env.loadFont('gothic-700')]);
  const title = titleOf(invoice);
  // fontkit cannot subset NanumGothic (see sfnt.js): lay the page out once to
  // learn which characters are used, then embed only those glyphs.
  const used = { regular: '', bold: '' };
  const allGlyphs = (b) => Array.from({ length: fontkit.create(b).numGlyphs }, (_, i) => i);
  const draft = await PDFDocument.create();
  draft.registerFontkit(fontkit);
  const draftFonts = {
    regular: await draft.embedFont(retainGlyphs(regular, allGlyphs(regular)), { subset: false }),
    bold: await draft.embedFont(retainGlyphs(bold, allGlyphs(bold)), { subset: false }),
  };
  new Layout(draft, draftFonts, invoice, title, used).draw();

  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const keep = (b, text) => retainGlyphs(b, fontkit.create(b).glyphsForString(`${text} `).map((g) => g.id));
  const fonts = {
    regular: await pdf.embedFont(keep(regular, used.regular), { subset: false }),
    bold: await pdf.embedFont(keep(bold, used.bold), { subset: false }),
  };
  pdf.setTitle(`${title} ${formatIssueId(invoice.issueId)}`);
  pdf.setSubject(`${invoice.supplier?.name || ''} → ${invoice.buyer?.name || ''}`);
  pdf.setCreator('PDF·한글 편집기');
  pdf.setProducer('PDF·한글 편집기 (전자세금계산서 보기)');
  pdf.setLanguage('ko-KR');
  new Layout(pdf, fonts, invoice, title).draw();
  return pdf.save();
}

class Layout {
  constructor(pdf, fonts, inv, title, used = null) {
    Object.assign(this, { pdf, fonts, inv, title, used });
    this.W = A4[0] - 2 * M;
    this.tax = hasTax(inv);
  }

  newPage() {
    this.page = this.pdf.addPage(A4);
    this.y = A4[1] - M; // top of the next row, measured from the bottom
  }

  // --- drawing helpers (x, top y, width, height) ------------------------------

  rect(x, top, w, h, { fill, line = GRID, width = 0.6 } = {}) {
    this.page.drawRectangle({ x, y: top - h, width: w, height: h, color: fill, borderColor: line, borderWidth: line ? width : 0 });
  }

  text(str, x, top, w, h, { size = 9, bold = false, align = 'center', color = INK, lines = 1, pad = 3 } = {}) {
    const forced = String(str ?? '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
    str = forced.join(' ');
    if (!str) return;
    const font = bold ? this.fonts.bold : this.fonts.regular;
    if (this.used) this.used[bold ? 'bold' : 'regular'] += str;
    const avail = Math.max(1, w - 2 * pad);
    let parts = forced.length > 1 ? forced : [str];
    let s = size;
    const widest = (ps, sz) => Math.max(...ps.map((p) => font.widthOfTextAtSize(p, sz)));
    if (forced.length < 2 && lines > 1 && font.widthOfTextAtSize(str, s) > avail) parts = wrap(str, font, s, avail, lines);
    while (s > 5 && (widest(parts, s) > avail || parts.length * s * 1.2 > h - 2)) {
      s -= 0.25;
      if (forced.length < 2 && lines > 1) parts = wrap(str, font, s, avail, lines);
    }
    const lh = s * 1.2;
    const y0 = top - (h - parts.length * lh) / 2 - s * 0.95;
    parts.forEach((p, i) => {
      const tw = font.widthOfTextAtSize(p, s);
      const tx = align === 'left' ? x + pad : align === 'right' ? x + w - pad - tw : x + (w - tw) / 2;
      this.page.drawText(p, { x: tx, y: y0 - i * lh, size: s, font, color });
    });
  }

  /** A row of cells: [{ w, text, label, align, color, fill, lines }] */
  row(x, h, cells, scheme) {
    let cx = x;
    for (const c of cells) {
      const isLabel = !!c.label;
      this.rect(cx, this.y, c.w, h, { fill: c.fill ?? (isLabel ? scheme?.fill ?? HEAD : undefined), line: scheme?.line ?? GRID });
      this.text(c.label ?? c.text, cx, this.y, c.w, h, {
        size: c.size ?? (isLabel ? 8 : 9), bold: isLabel || c.bold, align: c.align ?? (isLabel ? 'center' : 'left'),
        color: c.color ?? (isLabel ? scheme?.text ?? INK : INK), lines: c.lines ?? 1,
      });
      cx += c.w;
    }
  }

  // --- the form -----------------------------------------------------------------

  draw() {
    this.newPage();
    this.header();
    this.parties();
    this.summary();
    this.itemTable();
    this.totals();
    this.footer();
  }

  header() {
    const { W, inv } = this;
    const h = 44;
    const boxW = 210;
    const color = inv.typeCode.startsWith('02') || inv.typeCode.startsWith('04') ? RED.text : INK;
    this.text(this.title, M, this.y, W - boxW, h, { size: 20, bold: true, color });
    this.rect(M + W - boxW, this.y - 8, boxW, 28);
    this.rect(M + W - boxW, this.y - 8, 54, 28, { fill: HEAD });
    this.text('승인번호', M + W - boxW, this.y - 8, 54, 28, { size: 8, bold: true });
    this.text(formatIssueId(inv.issueId), M + W - boxW + 54, this.y - 8, boxW - 54, 28, { size: 9.5, bold: true });
    this.y -= h + 4;
  }

  parties() {
    const { W, inv } = this;
    const half = W / 2;
    const rows = [22, 22, 26, 22, 22];
    const total = rows.reduce((a, b) => a + b, 0);
    const top = this.y;
    for (const [i, p, scheme, who] of [[0, inv.supplier, RED, '공급자'], [1, inv.buyer, BLUE, '공급받는자']]) {
      const x = M + i * half;
      this.y = top;
      // Vertical title column.
      this.rect(x, top, 16, total, { fill: scheme.fill, line: scheme.line, width: 0.9 });
      const chars = [...who];
      const ch = 11;
      chars.forEach((c, k) => this.text(c, x, top - (total - chars.length * ch) / 2 - k * ch, 16, ch, { size: 9, bold: true, color: scheme.text, pad: 0 }));
      const gx = x + 16, gw = half - 16;
      const L = 46, L2 = 40, V = (gw - L - L2) / 2 + 6, V2 = gw - L - L2 - V;
      const emails = (p?.contacts || []).map((c) => c.email).filter(Boolean);
      const lines = [
        [{ w: L, label: '등록번호' }, { w: V, text: formatId(p?.id), bold: true, size: 10 }, { w: L2, label: '종사업장\n번호', size: 7 }, { w: V2, text: p?.branch }],
        [{ w: L, label: '상호\n(법인명)', size: 7.5 }, { w: V, text: p?.name, lines: 2 }, { w: L2, label: '성명' }, { w: V2, text: p?.ceo, lines: 2 }],
        [{ w: L, label: '사업장' }, { w: gw - L, text: p?.address, lines: 2, size: 8.5 }],
        [{ w: L, label: '업태' }, { w: V, text: p?.businessType, lines: 2, size: 8.5 }, { w: L2, label: '종목' }, { w: V2, text: p?.businessItem, lines: 2, size: 8.5 }],
        [{ w: L, label: '이메일' }, { w: gw - L, text: emails.join(' · '), size: 8.5, lines: 2 }],
      ];
      lines.forEach((cells, r) => {
        // Labels with a line break are drawn as two short lines.
        this.row(gx, rows[r], cells, scheme);
        this.y -= rows[r];
      });
      this.rect(x, top, half, total, { line: scheme.line, width: 1.2 });
    }
    this.y = top - total - 6;
  }

  summary() {
    const { W, inv } = this;
    const amend = inv.amendmentCode ? (AMENDMENT[Number(inv.amendmentCode)] || inv.amendmentCode) : '';
    const cols = this.tax
      ? [[0.22, '작성일자', formatDate(inv.date), 'center'], [0.26, '공급가액', formatAmount(inv.supplyTotal), 'right'], [0.24, '세액', formatAmount(inv.taxTotal), 'right'], [0.28, '수정사유', amend, 'center']]
      : [[0.25, '작성일자', formatDate(inv.date), 'center'], [0.4, '공급가액', formatAmount(inv.supplyTotal), 'right'], [0.35, '수정사유', amend, 'center']];
    this.row(M, 18, cols.map(([f, l]) => ({ w: W * f, label: l })));
    this.y -= 18;
    this.row(M, 24, cols.map(([f, , v, a]) => ({ w: W * f, text: v, align: a, size: 10.5, bold: true })));
    this.y -= 24;
    const notes = [...inv.notes];
    if (inv.originalIssueId) notes.push(`당초 승인번호 ${formatIssueId(inv.originalIssueId)}`);
    if (inv.broker?.name) notes.push(`수탁사업자 ${inv.broker.name} (${formatId(inv.broker.id)})`);
    this.row(M, 24, [{ w: 60, label: '비고' }, { w: W - 60, text: notes.join(' / '), lines: 2, size: 8.5 }]);
    this.y -= 30;
  }

  itemColumns() {
    const { W } = this;
    const cols = [['월', 22, 'center'], ['일', 22, 'center'], ['품목', 0, 'left'], ['규격', 54, 'left'], ['수량', 40, 'right'], ['단가', 62, 'right'], ['공급가액', 74, 'right']];
    if (this.tax) cols.push(['세액', 64, 'right']);
    cols.push(['비고', 56, 'left']);
    const fixed = cols.reduce((a, c) => a + c[1], 0);
    cols[2][1] = W - fixed;
    return cols;
  }

  itemTable() {
    const cols = this.itemColumns();
    const rowH = 20;
    const header = () => {
      this.row(M, 18, cols.map(([l, w]) => ({ w, label: l })));
      this.y -= 18;
    };
    header();
    const items = this.inv.items.length ? this.inv.items : [];
    const count = Math.max(4, items.length);
    // Room left on this page above the totals and the footer.
    const reserve = 18 + 26 + 60;
    for (let i = 0; i < count; i++) {
      if (this.y - rowH < M + (i === count - 1 ? reserve : 40)) {
        this.newPage();
        this.text(`${this.title} ${formatIssueId(this.inv.issueId)} (계속)`, M, this.y, this.W, 22, { size: 10, bold: true, align: 'left' });
        this.y -= 26;
        header();
      }
      const it = items[i];
      const vals = it ? [
        it.date ? String(Number(it.date.slice(4, 6))) : '', it.date ? String(Number(it.date.slice(6, 8))) : '',
        it.name, it.spec, formatAmount(it.qty), formatAmount(it.unitPrice), formatAmount(it.supply),
        ...(this.tax ? [formatAmount(it.tax)] : []), it.note,
      ] : cols.map(() => '');
      this.row(M, rowH, cols.map(([, w, a], k) => ({ w, text: vals[k], align: a, size: 8.5, lines: k === 2 ? 2 : 1 })));
      this.y -= rowH;
    }
    this.y -= 6;
  }

  totals() {
    const { W, inv } = this;
    const pay = Object.fromEntries(Object.keys(PAYMENT).map((k) => [k, null]));
    for (const p of inv.payments) if (p.code in pay) pay[p.code] = (pay[p.code] || 0) + (p.amount || 0);
    const word = inv.purposeCode === '01' ? '영수' : inv.purposeCode === '02' ? '청구' : '';
    const last = 110;
    const each = (W - last) / 5;
    const labels = ['합계금액', ...Object.values(PAYMENT)];
    const values = [formatAmount(inv.grandTotal), ...Object.keys(PAYMENT).map((k) => formatAmount(pay[k]))];
    const top = this.y;
    this.row(M, 18, labels.map((l) => ({ w: each, label: l })));
    this.y -= 18;
    this.row(M, 26, values.map((v, i) => ({ w: each, text: v, align: 'right', bold: i === 0, size: i === 0 ? 11 : 9.5 })));
    this.rect(M + W - last, top, last, 44);
    this.text(word ? `이 금액을 (${word}) 함` : '이 금액을 (   ) 함', M + W - last, top, last, 44, { size: 10, bold: true });
    this.y = top - 44 - 10;
  }

  footer() {
    const { inv, W } = this;
    const lines = [];
    if (inv.issuedAt) lines.push(`국세청 전송 ${formatDate(inv.issuedAt)} ${inv.issuedAt.slice(8, 10)}:${inv.issuedAt.slice(10, 12)}:${inv.issuedAt.slice(12, 14)}`);
    if (inv.signature) lines.push(`전자서명 포함 (${signerName(inv.signature.subject)}) · 진위는 홈택스 전자세금계산서 조회에서 승인번호로 확인하세요.`);
    lines.push('이 PDF는 보기·인쇄용 사본입니다. 법적 원본은 함께 받은 XML 파일입니다.');
    for (const l of lines) {
      this.text(l, M, this.y, W, 12, { size: 7.5, color: GRAY, align: 'left', pad: 0 });
      this.y -= 12;
    }
  }
}

function signerName(subject) {
  const cn = /CN=([^,]+)/.exec(subject || '')?.[1]?.trim() || '';
  if (/esero\.go\.kr|hometax/i.test(cn) || /OU=NTS/.test(subject || '')) return '국세청';
  return cn || '서명자 미상';
}

/** Splits text into at most `max` lines that fit `width`; the last line takes the rest. */
function wrap(str, font, size, width, max) {
  const out = [];
  let line = '';
  for (const ch of str) {
    if (font.widthOfTextAtSize(line + ch, size) > width && line) {
      out.push(line.trimEnd());
      line = ch.trimStart();
      if (out.length === max - 1) break;
    } else line += ch;
  }
  const used = out.join('').replace(/\s/g, '').length;
  if (out.length === max - 1 && used) {
    // Put everything not yet placed on the last line (it is shrunk to fit).
    const rest = restAfter(str, out);
    return [...out, rest];
  }
  return [...out, line].filter((l) => l !== '');
}

function restAfter(str, lines) {
  let i = 0;
  for (const l of lines) {
    for (const ch of l) {
      while (i < str.length && str[i] !== ch) i++;
      i++;
    }
  }
  return str.slice(i).trim();
}
