// Filling in a Hangul (.hwp) form and saving it as a Hangul file.
//
// The text goes into the original file with kordoc's patchHwp, which changes
// only the paragraphs of the edited table cells and keeps everything else in
// the file byte for byte (styles, pictures, layout). kordoc is bundled for the
// browser at build time (tools/kordoc) and loaded the first time a form is
// filled.
//
// Cells are addressed as table/row/column. Tables are numbered in document
// order by both this app's HWP reader and kordoc; the two lists are lined up
// by size and cell texts, and a cell is only offered when its table matched,
// so a value can never land in another table.

let kordocModule = null;

/** Loads the kordoc browser bundle (about 1.4 MB, cached after the first use). */
export function loadKordoc() {
  kordocModule ||= import(/* @vite-ignore */ new URL('vendor/kordoc/kordoc.js', document.baseURI).href).catch((err) => {
    kordocModule = null;
    throw err;
  });
  return kordocModule;
}

const key = (table, row, col) => `${table}:${row}:${col}`;

// kordoc keeps a literal "$" as "\$" in its text (plain "$…$" marks equations).
const toKordoc = (s) => s.replace(/\$/g, '\\$');
const fromKordoc = (s) => s.replace(/\\\$/g, '$');

/** Letters and digits only, for comparing the same cell as read by two readers. */
const norm = (s) => fromKordoc(String(s || ''))
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/<[^>]+>/g, '')
  .replace(/[^\p{L}\p{Nd}]+/gu, '');

function irTables(blocks) {
  const out = [];
  const walk = (list) => {
    for (const b of list || []) {
      if (b.table) {
        out.push(b.table);
        for (const row of b.table.cells) for (const c of row) if (c?.blocks) walk(c.blocks);
        walk(b.table.captionBlocks);
      }
      walk(b.children);
      walk(b.footnoteBlocks);
    }
  };
  walk(blocks);
  return out;
}

/** Share of cells whose text agrees (0..1); -1 when the grid differs. */
function similarity(ours, ir) {
  if (!ours || ours.rows !== ir.rows || ours.cols !== ir.cols) return -1;
  let same = 0;
  for (const c of ours.cells) {
    const other = ir.cells[c.row]?.[c.col];
    if (other && norm(other.text) === norm(c.text)) same++;
  }
  return ours.cells.length ? same / ours.cells.length : 0;
}

/** Pairs this app's tables with kordoc's: Map(our index -> kordoc table). */
function alignTables(ours, ir) {
  const pairs = new Map();
  let j = 0;
  for (let i = 0; i < ours.length; i++) {
    // Look a few tables ahead in case one reader sees a table the other does not.
    for (let k = j; k < Math.min(ir.length, j + 6); k++) {
      if (similarity(ours[i], ir[k]) >= 0.75) {
        pairs.set(i, ir[k]);
        j = k + 1;
        break;
      }
    }
  }
  return pairs;
}

export class HwpForm {
  /**
   * @param {Uint8Array} original the .hwp file as opened
   * @param {Array} tables this app's table list (convertHwp().tables)
   */
  static async open(original, tables) {
    const k = await loadKordoc();
    const parsed = await k.parseHwp(original.slice().buffer, { layoutTables: 'keep' });
    if (!parsed.success) throw new Error(parsed.error || '한글 문서를 읽지 못했습니다');
    return new HwpForm(k, original, parsed.blocks, alignTables(tables, irTables(parsed.blocks)));
  }

  constructor(k, original, blocks, pairs) {
    this.k = k;
    this.original = original;
    this.blocks = blocks;
    this.pairs = pairs;
  }

  /** kordoc's cell for one of our cells, or null when it cannot be written. */
  irCell(table, row, col) {
    const c = this.pairs.get(table)?.cells[row]?.[col];
    return c && !c.blocks ? c : null;
  }

  canEdit(table, row, col) {
    return !!this.irCell(table, row, col);
  }

  /** The text the original file has in a cell. */
  originalText(table, row, col) {
    const c = this.irCell(table, row, col);
    return c ? fromKordoc(c.text) : '';
  }

  /**
   * Writes the values into a copy of the original file.
   * @param {Map<string, {table,row,col,text}>} values
   * @returns {Promise<{ bytes: Uint8Array, failed: string[] }>} failed: keys whose text did not end up in the file
   */
  async build(values) {
    const saved = [];
    for (const v of values.values()) {
      const c = this.irCell(v.table, v.row, v.col);
      if (!c) continue;
      saved.push([c, c.text]);
      c.text = toKordoc(v.text);
    }
    let md;
    try {
      md = this.k.blocksToMarkdown(this.blocks);
    } finally {
      for (const [c, text] of saved) c.text = text;
    }
    const r = await this.k.patchHwp(this.original, md);
    if (!r.success || !r.data) throw new Error(r.error || '한글 파일에 쓰지 못했습니다');
    const bytes = new Uint8Array(r.data);
    // Read the result back and check every value is there.
    const check = await this.k.parseHwp(bytes.slice().buffer, { layoutTables: 'keep' });
    if (!check.success) throw new Error('저장한 한글 파일을 다시 읽지 못했습니다');
    const after = irTables(check.blocks);
    const index = new Map();
    irTables(this.blocks).forEach((t, i) => index.set(t, i));
    const failed = [];
    for (const [k, v] of values) {
      const t = this.pairs.get(v.table);
      const got = t && after[index.get(t)]?.cells[v.row]?.[v.col];
      if (!got || fromKordoc(got.text).trim() !== v.text.trim()) failed.push(k);
    }
    return { bytes, failed };
  }
}

export { key as cellKey };
