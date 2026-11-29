// Checks the browser bundle of kordoc (public/vendor/kordoc/kordoc.js, made by
// build.mjs) with the app's own form code, in Node: a generated Hangul form
// is filled in, written back and read again. Run after a build:
//
//   npm run build && node tools/kordoc/selftest.mjs
//
// Used by `npm test` and by the weekly kordoc-update workflow, so an upgrade
// that breaks filling or saving Hangul forms is caught before it is merged.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const bundle = join(root, 'public', 'vendor', 'kordoc', 'kordoc.js');
const require = createRequire(join(root, 'package.json'));
let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures++; };

console.log('\n▶ kordoc 브라우저 번들 자체 점검');
const k = await import(pathToFileURL(bundle).href);
check(['parseHwp', 'patchHwp', 'blocksToMarkdown'].every((f) => typeof k[f] === 'function'), `kordoc ${k.VERSION}: parseHwp · patchHwp · blocksToMarkdown 있음`);

const { makeHwp } = await import(pathToFileURL(join(root, 'tests', 'hwp-fixture.mjs')).href);
const { convertHwpToPdf } = await import(pathToFileURL(join(root, 'src', 'hwp', 'index.js')).href);
const { FONT_FILES } = await import(pathToFileURL(join(root, 'src', 'hwp', 'fonts.js')).href);
const { parseHwp } = await import(pathToFileURL(join(root, 'src', 'hwp', 'parse.js')).href);
// form.js loads the bundle relative to the page; point it at the built file.
globalThis.document = { baseURI: pathToFileURL(join(root, 'public') + '/').href };
const { HwpForm, cellKey } = await import(pathToFileURL(join(root, 'src', 'hwp', 'form.js')).href);

const env = { loadFont: async (key) => readFileSync(require.resolve(FONT_FILES[key])), convertImage: async () => null };
const original = makeHwp();
const view = await convertHwpToPdf(original, env);
const form = await HwpForm.open(original, view.tables);
check(form.pairs.size === view.tables.length, `표 맞추기: ${form.pairs.size}/${view.tables.length}`);
check(form.canEdit(0, 2, 1) && form.originalText(0, 1, 1) === '010-0000-0000', '칸 주소로 원래 글자 읽기');

const values = new Map();
const put = (row, col, text) => values.set(cellKey(0, row, col), { table: 0, row, col, text });
put(2, 1, '서울시 중구 세종대로 1 (A|B a < b $5 \\ & "q" [참고] ㎡ 50%)');
put(1, 1, '010-1234-5678');
put(0, 1, '여러 줄\n둘째 줄');
const t0 = Date.now();
const { bytes, failed } = await form.build(values);
check(failed.length === 0, `세 칸 쓰기 (${Date.now() - t0}ms)${failed.length ? ` — 실패: ${failed.join(', ')}` : ''}`);

const doc = parseHwp(bytes);
const texts = [];
const walk = (ps) => { for (const p of ps) { texts.push(p.text.filter((t) => t.code == null || t.code === 10).map((t) => t.ch ?? '\n').join('')); for (const c of p.controls) for (const cell of c.ctrl?.cells || []) walk(cell.paragraphs); } };
doc.sections.forEach((s) => walk(s.paragraphs));
const all = texts.join('|');
check(all.includes('서울시 중구 세종대로 1 (A|B a < b $5 \\ & "q" [참고] ㎡ 50%)'), '특수문자 그대로 저장');
check(all.includes('010-1234-5678') && all.includes('한글 문서 변환 테스트') && all.includes('신청인'), '바꾼 칸과 나머지 내용 모두 유지');
const again = await convertHwpToPdf(bytes, env);
check(again.pages === view.pages, '저장한 한글 파일을 다시 변환할 수 있음');

// Markdown marks (* ` _ ~) in a table without merged cells: kordoc before
// 4.25 left such a cell unchanged.
{
  const marks = new Map([[cellKey(0, 2, 1), { table: 0, row: 2, col: 1, text: '※ 해당자만 * 표시 (3*4=12, _u_, `c`)' }]]);
  const r = await form.build(marks);
  check(!r.failed.length, '병합 없는 표 칸에 * ` _ 기호가 든 글 쓰기');
}

if (failures) {
  console.log(`\n✗ kordoc 점검 실패 ${failures}건`);
  process.exit(1);
}
console.log('\n✓ kordoc 점검 통과');
