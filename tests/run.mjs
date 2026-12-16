// End-to-end test: drives the built app in a phone-sized browser with touch,
// saves the result and checks the saved PDF with pdf-lib and PDF.js.
//
//   npm run build && npm test
//
// Needs Playwright with Chromium (`npm i -D playwright && npx playwright install chromium`
// if it is not already available). Screenshots go to test-results/.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFixtures, qpdf } from './fixtures.mjs';
import { serve } from './server.mjs';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const { PDFDocument, PDFName } = require('pdf-lib');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'test-results');
mkdirSync(out, { recursive: true });

let failures = 0;
const check = (cond, msg) => {
  console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`);
  if (!cond) failures++;
};
const step = (name) => console.log(`\n▶ ${name}`);

const { server, url } = await serve(join(root, 'dist'));
const browser = await chromium.launch();
const fx = await buildFixtures(join(out, 'fixtures'), browser);

const pdfText = async (bytes) => {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), standardFontDataUrl: join(root, 'node_modules/pdfjs-dist/standard_fonts/') }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const tc = await p.getTextContent();
    pages.push({
      text: tc.items.map((it) => it.str).join(' '),
      annots: await p.getAnnotations(),
      ops: (await p.getOperatorList()).fnArray,
    });
  }
  return pages;
};

const ctx = await browser.newContext({ ...devices['iPhone 13'], acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => { errors.push(e.message); console.log(`    [pageerror] ${e.message}`); });
page.on('console', async (m) => { if (m.type() === 'error') { errors.push(m.text()); const loc = m.location(); let detail = ''; try { detail = JSON.stringify(await Promise.all(m.args().map((a) => a.evaluate((v) => (v && typeof v === 'object' ? { ctor: v.constructor?.name, name: v.name, message: v.message, keys: Object.keys(v), stack: v.stack } : String(v)))))); } catch {} console.log(`    [console] ${m.text()} @ ${loc.url}:${loc.lineNumber} ${detail}`); } });
const cdp = await ctx.newCDPSession(page);
const app = () => page.evaluate(() => {
  const { state } = window.__pdfEditor;
  return { scale: state.scale, current: state.current, pages: state.pages.map((p) => ({ src: p.src, rotation: p.rotation, ann: p.annotations.map((a) => ({ type: a.type, kind: a.kind, text: a.text, quads: a.quads?.length })), ocr: p.ocr?.words.length })) };
});
const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
const button = (name) => page.getByRole('button', { name, exact: true });
const sheetButton = (name) => page.locator('.sheet-wrap.open .sheet').getByRole('button', { name, exact: true });

/** Screen position of a point given in PDF points from the page's top-left, scrolled into view. */
async function pagePoint(index, x, y) {
  const s = (await app()).scale;
  await page.evaluate(({ index, y, s }) => {
    const v = document.getElementById('viewer');
    const el = document.querySelectorAll('.page')[index];
    v.scrollTop = el.offsetTop + y * s - v.clientHeight / 2;
  }, { index, y, s });
  await page.waitForTimeout(100);
  const box = await page.locator('.page').nth(index).boundingBox();
  return { x: box.x + x * s, y: box.y + y * s };
}
/** Waits (up to 10 s) for a condition evaluated in the page. */
const until = (fn) => page.waitForFunction(fn, null, { timeout: 10_000 }).then(() => true, () => false);
const sheetOpen = async () => {
  await page.waitForSelector('.sheet-wrap.open');
  await page.waitForTimeout(300); // slide-in animation
};
async function touch(type, points) {
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, i) => ({ x: p.x, y: p.y, id: i })) });
}
async function touchDrag(from, to, steps = 12) {
  await touch('touchStart', [from]);
  for (let i = 1; i <= steps; i++) await touch('touchMove', [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }]);
  await touch('touchEnd', []);
}
async function tap(p) {
  await page.touchscreen.tap(p.x, p.y);
}
async function gotoPage(n) {
  await page.locator('#page-pill').click();
  await page.locator('.sheet-wrap.open input').fill(String(n));
  await sheetButton('이동').click();
  await page.waitForTimeout(300);
}
async function download(trigger) {
  const [dl] = await Promise.all([page.waitForEvent('download'), trigger()]);
  return new Uint8Array(readFileSync(await dl.path()));
}
async function saveViaMenu() {
  await page.locator('#btn-share').click();
  return download(() => page.locator('.menu-item[data-value="download"]').click());
}
const waitIdle = () => page.waitForSelector('#busy', { state: 'hidden', timeout: 180_000 });

try {
  // -------------------------------------------------------------------------
  step('PDF 열기 (입력 칸 있는 계약서)');
  await page.goto(`${url}?debug`);
  await page.evaluate(() => indexedDB.deleteDatabase('pdf-editor'));
  await page.reload();
  await page.setInputFiles('#file-open', fx.forms);
  await page.waitForSelector('.page-canvas');
  await page.waitForSelector('.annotationLayer input[type=text]');
  check((await app()).pages.length === 2, '2쪽이 열림');
  await shot('01-phone-open');

  step('입력 칸 채우기');
  await page.locator('.annotationLayer input[type=text]').first().fill('홍길동 Hong');
  await page.locator('.annotationLayer input[type=checkbox]').first().check();
  await page.locator('.annotationLayer input[type=radio]').nth(1).check();
  await page.locator('.annotationLayer select').first().selectOption('Busan');
  await page.locator('.annotationLayer input[type=text]').first().blur();

  step('텍스트 추가 (터치)');
  await button('편집').click();
  await page.locator('[data-tool="text"]').click();
  await tap(await pagePoint(0, 120, 400));
  await page.waitForSelector('.text-editor');
  await page.keyboard.type('테스트 글자');
  await page.keyboard.press('Escape');
  check((await app()).pages[0].ann.some((a) => a.type === 'text' && a.text === '테스트 글자'), '텍스트 개체가 생김');

  step('기존 글자 수정');
  await page.locator('[data-tool="edittext"]').click();
  await tap(await pagePoint(0, 80, 66));
  await page.waitForSelector('.text-editor');
  await page.keyboard.type('수정된 제목');
  await page.keyboard.press('Escape');
  const edited = (await app()).pages[0].ann;
  check(edited.some((a) => a.kind === 'whiteout') && edited.some((a) => a.text === '수정된 제목'), '원래 글자를 가리고 새 글자를 씀');

  step('펜 그리기 (손가락)');
  await page.locator('[data-tool="ink"]').click();
  await touchDrag(await pagePoint(0, 300, 600), await pagePoint(0, 450, 650));
  check((await app()).pages[0].ann.some((a) => a.type === 'ink'), '펜 선이 그려짐');

  step('두 손가락 확대');
  const before = (await app()).scale;
  const c = await pagePoint(0, 300, 300);
  await touch('touchStart', [{ x: c.x - 40, y: c.y }, { x: c.x + 40, y: c.y }]);
  for (let i = 1; i <= 10; i++) await touch('touchMove', [{ x: c.x - 40 - i * 8, y: c.y }, { x: c.x + 40 + i * 8, y: c.y }]);
  await touch('touchEnd', []);
  await page.waitForTimeout(300);
  const after = (await app()).scale;
  check(after > before * 1.5, `확대됨 (${before.toFixed(2)} → ${after.toFixed(2)})`);
  check((await app()).pages[0].ann.filter((a) => a.type === 'ink').length === 1, '확대 중에 선이 그려지지 않음');
  await button('보기').click();
  await page.getByRole('button', { name: /폭 맞춤/ }).click();

  step('서명 그리기');
  await gotoPage(1);
  await button('서명').click();
  await page.getByRole('button', { name: /서명 그리기/ }).click();
  await sheetOpen();
  const pad = await page.locator('.sign-canvas').boundingBox();
  await page.mouse.move(pad.x + 30, pad.y + 120);
  await page.mouse.down();
  for (let i = 0; i <= 20; i++) await page.mouse.move(pad.x + 30 + i * 12, pad.y + 120 + Math.sin(i / 2) * 40);
  await page.mouse.up();
  await sheetButton('서명 넣기').click();
  check(await until(() => window.__pdfEditor.state.pages.some((p) => p.annotations.some((a) => a.kind === 'signature'))), '서명이 페이지에 들어감');

  step('도장 만들기');
  await page.getByRole('button', { name: /도장 만들기/ }).click();
  await sheetOpen();
  await page.locator('.stamp-form input.field').fill('홍길동');
  await page.waitForTimeout(200);
  await shot('02-stamp-maker');
  await sheetButton('도장 넣기').click();
  check(await until(() => window.__pdfEditor.state.pages.some((p) => p.annotations.some((a) => a.kind === 'stamp'))), '도장이 페이지에 들어감');
  check(await until(() => document.querySelectorAll('.lib-item').length === 2), '서명·도장이 보관함에 저장됨');
  await shot('03-phone-signed');

  step('형광펜 · 밑줄 · 메모 (2쪽)');
  await gotoPage(2);
  await button('주석').click();
  await page.locator('[data-tool="highlight"]').click();
  const hlFrom = await pagePoint(1, 62, 76), hlTo = await pagePoint(1, 200, 78);
  await page.mouse.move(hlFrom.x, hlFrom.y);
  await page.mouse.down();
  await page.mouse.move(hlTo.x, hlTo.y, { steps: 8 });
  await page.mouse.up();
  await page.locator('[data-tool="underline"]').click();
  const ulFrom = await pagePoint(1, 62, 101), ulTo = await pagePoint(1, 250, 103);
  await page.mouse.move(ulFrom.x, ulFrom.y);
  await page.mouse.down();
  await page.mouse.move(ulTo.x, ulTo.y, { steps: 8 });
  await page.mouse.up();
  await page.locator('[data-tool="note"]').click();
  await tap(await pagePoint(1, 480, 90));
  await sheetOpen();
  await page.locator('.sheet-wrap.open textarea').fill('메모 내용 확인');
  await sheetButton('저장').click();
  const p2 = (await app()).pages[1].ann;
  check(p2.some((a) => a.kind === 'highlight' && a.quads === 1), '형광펜이 글자 줄에 맞춰짐');
  check(p2.some((a) => a.kind === 'underline'), '밑줄이 생김');
  check(p2.some((a) => a.type === 'note' && a.text === '메모 내용 확인'), '메모가 생김');
  await shot('04-phone-comments');

  step('검색');
  await page.locator('#btn-search').click();
  await page.locator('#search-input').fill('quick');
  await page.waitForFunction(() => document.getElementById('search-count').textContent === '1 / 1');
  check(true, '"quick" 1건');
  await page.locator('#search-input').fill('검색 문장');
  await page.waitForFunction(() => document.getElementById('search-count').textContent === '1 / 1');
  check(true, '띄어쓰기를 무시하고 한글 "검색 문장" 1건');
  await shot('05-phone-search');
  await page.locator('#search-close').click();

  step('자동 저장 → 새로고침 → 이어서 하기');
  await page.waitForTimeout(1200);
  const snapshot = await app();
  await page.reload();
  await page.waitForSelector('#restore-card:not([hidden])');
  await shot('06-phone-restore');
  await page.getByRole('button', { name: '이어서 하기' }).click();
  await page.waitForSelector('.annotationLayer input[type=text]');
  const restored = await app();
  check(JSON.stringify(restored.pages.map((p) => p.ann)) === JSON.stringify(snapshot.pages.map((p) => p.ann)), '편집 내용이 그대로 복원됨');
  check(await page.locator('.annotationLayer input[type=text]').first().inputValue() === '홍길동 Hong', '입력 칸 값도 복원됨');
  check(await page.locator('#doc-title').evaluate((el) => el.classList.contains('dirty')), '저장 안 된 상태로 표시됨');

  step('페이지 작업: 빈 페이지, 회전, PDF 추가, 순서 변경');
  await button('페이지').click();
  await gotoPage(2);
  await page.locator('#toolbar').getByRole('button', { name: '빈 페이지' }).click();
  await page.locator('#toolbar').getByRole('button', { name: '오른쪽 회전' }).click();
  await page.setInputFiles('#file-append', fx.extra);
  await page.waitForFunction(() => window.__pdfEditor.state.pages.length === 4);
  await page.locator('#toolbar').getByRole('button', { name: '페이지 목록' }).click();
  await page.waitForTimeout(300);
  await shot('07-phone-pages');
  // Long-press the last thumbnail and drag it before the third.
  const thumbs = page.locator('.thumb');
  const last = await thumbs.nth(3).boundingBox();
  const third = await thumbs.nth(2).boundingBox();
  await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(450);
  await page.mouse.move(third.x + 6, third.y + third.height / 2, { steps: 6 });
  await page.mouse.up();
  await page.locator('#panel-close').click();
  const order = (await app()).pages;
  check(order.length === 4 && order[2].src === 1 && order[3].src === null && order[3].rotation === 90, '추가한 PDF가 3쪽으로, 회전된 빈 페이지가 4쪽으로 이동');

  step('저장 (다운로드)');
  const saved = await saveViaMenu();
  check(saved.length > 1000, `저장 파일 ${saved.length} bytes`);
  check(!(await page.locator('#doc-title').evaluate((el) => el.classList.contains('dirty'))), '저장 후 "저장 안 됨" 표시가 사라짐');

  step('저장된 PDF 검사 (pdf-lib)');
  check(new TextDecoder().decode(saved.subarray(0, 8)).startsWith('%PDF-1.7'), 'PDF 1.7 형식');
  const doc = await PDFDocument.load(saved);
  check(doc.getPageCount() === 4, '4쪽');
  check(doc.getPage(3).getRotation().angle === 90, '4쪽 회전 90°');
  check(doc.getTitle() === 'Test Contract', '문서 제목(정보) 유지');
  check(!!doc.catalog.get(PDFName.of('Outlines')), '책갈피 유지');
  const form = doc.getForm();
  check(form.getTextField('name').getText() === '홍길동 Hong', '이름 칸 = 홍길동 Hong');
  check(form.getCheckBox('agree').isChecked(), '동의 체크됨');
  check(form.getRadioGroup('kind').getSelected() === 'company', '구분 = company');
  check(form.getDropdown('city').getSelected()[0] === 'Busan', '지역 = Busan');

  step('저장된 PDF 검사 (PDF.js)');
  const pages = await pdfText(saved);
  check(pages[0].text.includes('테스트 글자'), '1쪽에 추가한 글자가 실제 텍스트로 들어감');
  check(pages[0].text.includes('수정된 제목'), '1쪽에 고친 제목이 들어감');
  const imgs = pages[0].ops.filter((op) => op === pdfjs.OPS.paintImageXObject).length;
  check(imgs >= 2, `1쪽에 서명·도장 이미지 ${imgs}개`);
  const kinds = pages[1].annots.map((a) => a.subtype);
  check(kinds.includes('Highlight') && kinds.includes('Underline') && kinds.includes('Text'), `2쪽 표준 주석: ${kinds.join(', ')}`);
  check(pages[1].annots.find((a) => a.subtype === 'Text')?.contentsObj?.str === '메모 내용 확인', '메모 내용이 주석에 저장됨');
  check(pages[2].text.includes('Appended page'), '3쪽 = 추가한 PDF');

  step('저장한 PDF 다시 열기');
  await page.setInputFiles('#file-open', { name: 'saved.pdf', mimeType: 'application/pdf', buffer: Buffer.from(saved) });
  await page.waitForSelector('.annotationLayer input[type=text]');
  check(await page.locator('.annotationLayer input[type=text]').first().inputValue() === '홍길동 Hong', '다시 열어도 입력 칸 값 유지');
  check((await app()).pages.length === 4, '다시 열어도 4쪽');
  await shot('08-phone-reopened');

  // -------------------------------------------------------------------------
  step('비밀번호 PDF');
  await page.setInputFiles('#file-open', fx.encrypted);
  await page.locator('.sheet-wrap.open input[type=password]').fill('wrong');
  await sheetButton('열기').click();
  await page.waitForSelector('.sheet-wrap.open .field-label:has-text("틀렸습니다")', { timeout: 15000 });
  check(true, '틀린 비밀번호 안내');
  await page.locator('.sheet-wrap.open input[type=password]').fill('1234');
  await sheetButton('열기').click();
  await page.waitForFunction(() => document.getElementById('doc-title').textContent === 'encrypted.pdf');
  await page.waitForSelector('.page-canvas');
  const unlocked = await saveViaMenu();
  const unlockedDoc = await PDFDocument.load(unlocked);
  check(!unlockedDoc.isEncrypted, '저장 파일은 암호 없음');
  check((await pdfText(unlocked))[0].text.includes('Locked content'), '내용 유지');

  step('편집 제한 PDF (열기 비밀번호 없음)');
  await page.setInputFiles('#file-open', fx.restricted);
  await page.waitForFunction(() => document.getElementById('doc-title').textContent === 'restricted.pdf');
  check(await page.locator('.sheet-wrap.open').count() === 0, '비밀번호 없이 열림');

  step('페이지 삭제 · 순서 변경 (상속 속성 문서)');
  await page.setInputFiles('#file-open', fx.inherit);
  await page.waitForFunction(() => document.getElementById('doc-title').textContent === 'inherit.pdf');
  await button('페이지').click();
  await gotoPage(2);
  await page.locator('#toolbar').getByRole('button', { name: '페이지 삭제' }).click();
  await gotoPage(2);
  await page.locator('#toolbar').getByRole('button', { name: '페이지 목록' }).click();
  await page.locator('#panel-actions').getByRole('button', { name: /앞으로/ }).click();
  await page.locator('#panel-close').click();
  const trimmed = await saveViaMenu();
  const trimmedPages = await pdfText(trimmed);
  check(trimmedPages.map((p) => p.text.trim()).join(',') === 'PAGE-THREE,PAGE-ONE', `순서: ${trimmedPages.map((p) => p.text.trim()).join(', ')}`);
  const tdoc = await PDFDocument.load(trimmed);
  check(tdoc.getPages().every((p) => p.getWidth() === 400 && p.getHeight() === 300), '물려받던 페이지 크기 유지');
  const raw = new TextDecoder('latin1').decode(await qpdf(['--stream-data=uncompress', '--object-streams=disable'], trimmed));
  check(!raw.includes('PAGE-TWO-SECRET'), '삭제한 페이지 내용이 파일에서 제거됨');

  step('문자 인식 (OCR)');
  await page.setInputFiles('#file-open', fx.scan);
  await page.waitForFunction(() => document.getElementById('doc-title').textContent === 'scan.pdf');
  await page.waitForSelector('.page-canvas');
  await page.locator('#btn-menu').click();
  await page.locator('.menu-item[data-value="ocr"]').click();
  await sheetButton('시작').click();
  await page.waitForTimeout(500);
  await waitIdle();
  const words = (await app()).pages[0].ocr || 0;
  check(words >= 5, `인식한 단어 ${words}개`);
  await page.locator('#btn-search').click();
  await page.locator('#search-input').fill('invoice');
  await page.waitForFunction(() => document.getElementById('search-count').textContent === '1 / 1', null, { timeout: 10000 }).catch(() => {});
  check(await page.locator('#search-count').textContent() === '1 / 1', '인식한 글자로 검색됨');
  await shot('09-phone-ocr');
  await page.locator('#search-close').click();
  const ocrPdf = await saveViaMenu();
  const ocrText = (await pdfText(ocrPdf))[0].text;
  check(/INVOICE/i.test(ocrText) && /12345/.test(ocrText), `저장 PDF에 숨은 글자 층: "${ocrText.slice(0, 60)}"`);

  // -------------------------------------------------------------------------
  step('한글(HWP) 문서 열기');
  // (Playwright does not deliver files from non-ASCII paths; pass the bytes with the Korean name.)
  await page.setInputFiles('#file-open', { name: '신청서.hwp', mimeType: '', buffer: readFileSync(fx.hwp) });
  await page.waitForSelector('.sheet-wrap.open h2:has-text("한글 문서를 PDF로 변환했습니다")', { timeout: 60_000 });
  await shot('10-phone-hwp-notice');
  await sheetButton('확인').click();
  await page.waitForSelector('.page-canvas');
  check(await page.locator('#doc-title').textContent() === '신청서.pdf', '파일 이름: 신청서.pdf');
  await page.locator('#btn-search').click();
  await page.locator('#search-input').fill('변환 테스트');
  check(await until(() => document.getElementById('search-count').textContent === '1 / 1'), '변환된 문서에서 글자 검색');
  await page.locator('#search-input').fill('홍길동');
  check(await until(() => document.getElementById('search-count').textContent === '1 / 1'), '표 안의 글자도 검색');
  await page.locator('#search-close').click();
  await shot('11-phone-hwp');
  await button('편집').click();
  await page.locator('[data-tool="text"]').click();
  await tap(await pagePoint(0, 300, 300));
  await page.waitForSelector('.text-editor');
  await page.keyboard.type('추가한 글자');
  await page.keyboard.press('Escape');
  const hwpPdf = await saveViaMenu();
  const hwpText = (await pdfText(hwpPdf))[0].text.replace(/\s+/g, '');
  check(hwpText.includes('한글문서변환테스트') && hwpText.includes('홍길동') && hwpText.includes('추가한글자'), '저장 PDF에 원문·표·추가한 글자가 모두 실제 텍스트로 들어감');

  step('한글 양식 칸 채우기 · 한글 파일로 저장');
  await page.locator('[data-tool="hwpcell"]').click();
  check(await page.locator('.overlay .hwp-cell').count() === 6, '채울 수 있는 표 칸 6개 표시');
  await tap(await pagePoint(0, 385, 222)); // 주소 | (빈 칸)
  await page.waitForSelector('.sheet-wrap.open textarea.hwp-input', { timeout: 60_000 });
  await sheetOpen();
  check((await page.locator('.sheet-wrap.open h2').textContent()).includes('주소'), '칸 이름(왼쪽 칸의 글자)을 보여 줌');
  await page.locator('.sheet-wrap.open textarea.hwp-input').fill('서울시 중구 세종대로 1');
  await shot('13-phone-hwp-cell');
  await sheetButton('확인').click();
  await waitIdle();
  check(await page.locator('.overlay .hwp-cell.filled').count() === 1, '채운 칸 표시');
  await page.locator('#btn-search').click();
  await page.locator('#search-input').fill('세종대로');
  check(await until(() => document.getElementById('search-count').textContent === '1 / 1'), '미리보기(다시 변환한 문서)에 채운 글자');
  await page.locator('#search-close').click();
  await shot('14-phone-hwp-filled');
  await page.locator('#btn-share').click();
  const hwpOut = await download(() => page.locator('.menu-item[data-value="hwp"]').click());
  {
    const { parseHwp } = await import('../src/hwp/parse.js');
    const doc = parseHwp(hwpOut);
    const texts = [];
    const walk = (ps) => { for (const p of ps) { texts.push(p.text.map((t) => t.ch ?? '').join('')); for (const c of p.controls) for (const cell of c.ctrl?.cells || []) walk(cell.paragraphs); } };
    doc.sections.forEach((sec) => walk(sec.paragraphs));
    const all = texts.join('|');
    check(hwpOut[0] === 0xd0 && all.includes('서울시 중구 세종대로 1') && all.includes('홍길동') && all.includes('한글 문서 변환 테스트'), '저장한 .hwp 파일에 채운 글자와 원래 내용이 모두 들어 있음');
  }
  const filledPdf = await saveViaMenu();
  const filledText = (await pdfText(filledPdf))[0].text.replace(/\s+/g, '');
  check(filledText.includes('서울시중구세종대로1') && filledText.includes('추가한글자'), 'PDF 저장에도 채운 칸과 추가한 글자가 함께 들어감');
  await page.waitForTimeout(1200);
  await page.reload();
  await page.waitForSelector('#restore-card:not([hidden])');
  await page.getByRole('button', { name: '이어서 하기' }).click();
  await page.waitForSelector('.page-canvas');
  await waitIdle();
  await button('편집').click();
  await page.locator('[data-tool="hwpcell"]').click();
  check(await page.locator('.overlay .hwp-cell.filled').count() === 1, '이어서 하기: 채운 한글 칸 복원');
  await page.locator('#btn-share').click();
  {
    const again = await download(() => page.locator('.menu-item[data-value="hwp"]').click());
    const { parseHwp } = await import('../src/hwp/parse.js');
    const t = JSON.stringify(parseHwp(again).sections.map((sec) => sec.paragraphs.map((p) => p.controls.map((c) => (c.ctrl?.cells || []).map((cell) => cell.paragraphs.map((q) => q.text.map((x) => x.ch ?? '').join('')))))));
    check(t.includes('서울시 중구 세종대로 1'), '이어서 한 뒤에도 한글 파일로 저장됨');
  }

  if (process.env.HWP_SAMPLE) {
    step('실제 한글 문서 (HWP_SAMPLE)');
    const t0 = Date.now();
    await page.setInputFiles('#file-open', process.env.HWP_SAMPLE);
    await page.waitForSelector('.sheet-wrap.open h2:has-text("한글 문서를 PDF로 변환했습니다")', { timeout: 180_000 });
    await sheetButton('확인').click();
    await page.waitForSelector('.page-canvas');
    const n = (await app()).pages.length;
    check(n > 0, `${n}쪽으로 변환 (${((Date.now() - t0) / 1000).toFixed(1)}초)`);
    await shot('12-phone-hwp-sample');
    const samplePdf = await saveViaMenu();
    check((await PDFDocument.load(samplePdf)).getPageCount() === n, '저장 파일도 같은 쪽 수');
  }

  // -------------------------------------------------------------------------
  step('국세청 전자세금계산서 (보안메일 .html · XML)');
  {
    const { makeTaxInvoiceXml, makeSecureMail, FIXTURE_PASSWORD } = await import('./taxinvoice-fixture.mjs');
    const xml1 = makeTaxInvoiceXml();
    const xml2 = makeTaxInvoiceXml({ issueId: '202611200000000087654321', item: '두번째 품목 시럽', supply: 40000, tax: 4000 });
    let remote = 0;
    const onReq = (r) => { if (/hometax\.go\.kr/.test(r.url())) remote++; };
    page.on('request', onReq);
    await page.setInputFiles('#file-open', { name: 'NTS_eTaxInvoice.html', mimeType: 'text/html', buffer: Buffer.from(makeSecureMail(xml1)) });
    const first = await Promise.race([
      page.waitForSelector('.sheet-wrap.open h2:has-text("국세청 보안메일 열기")', { timeout: 30_000 }).then(() => 'pw'),
      page.waitForSelector('.sheet-wrap.open h2:has-text("확인")', { timeout: 30_000 }).then(() => 'confirm'),
    ]);
    if (first === 'confirm') {
      await sheetButton('새 파일 열기').click();
      await page.waitForSelector('.sheet-wrap.open h2:has-text("국세청 보안메일 열기")');
    }
    await sheetOpen();
    await page.locator('.sheet-wrap.open input.field').fill('111-11-11111');
    await sheetButton('열기').click();
    await page.waitForSelector('.sheet-wrap.open .field-label:has-text("맞지 않습니다")', { timeout: 30_000 });
    check(true, '틀린 사업자번호는 다시 물어봄');
    await sheetOpen();
    check(await page.locator('.sheet-wrap.open input[type=checkbox]').isChecked(), '"이 기기에 기억하기" 기본 켜짐');
    await page.locator('.sheet-wrap.open input.field').fill('123-45-67890');
    await sheetButton('열기').click();
    await page.waitForSelector('.sheet-wrap.open h2:has-text("세금계산서를 열었습니다")', { timeout: 60_000 });
    const notice = await page.locator('.sheet-wrap.open .dialog-text').textContent();
    await shot('15-phone-taxinvoice-notice');
    check(notice.includes('공급자 종목: 커피원두 (메일 화면: 식품)'), '메일 화면과 원본 XML이 다른 칸을 알려 줌');
    await sheetButton('메일 원본 화면').click();
    await page.waitForSelector('.sheet-wrap.open h2:has-text("메일 원본 화면")');
    await page.waitForTimeout(500);
    const shown = await page.evaluate(() => {
      const host = document.querySelector('.sheet-wrap.open .mail-original');
      const r = host?.shadowRoot;
      return r ? { text: r.textContent, imgs: r.querySelectorAll('img').length, scripts: r.querySelectorAll('script').length, height: host.clientHeight } : null;
    });
    check(shown && shown.text.includes('테스트상사') && shown.text.includes('식품') && !shown.imgs && !shown.scripts && shown.height > 50, '메일 원본 화면 (스크립트·그림 없이)');
    await shot('17-phone-taxinvoice-mail');
    await page.locator('.sheet-wrap.open .sheet-actions button:has-text("닫기")').click();
    await page.waitForTimeout(400);
    await page.waitForSelector('.page-canvas');
    check((await page.locator('#doc-title').textContent()).startsWith('전자세금계산서_202611150000000012345678'), '파일 이름에 승인번호');
    await page.locator('#btn-search').click();
    await page.locator('#search-input').fill('테스트상사');
    check(await until(() => document.getElementById('search-count').textContent === '1 / 1'), '세금계산서 글자 검색');
    await page.locator('#search-close').click();
    await shot('16-phone-taxinvoice');
    check(remote === 0, '홈택스 서버에 아무 요청도 보내지 않음 (메일 원본 화면 포함)');
    // A second invoice (plain XML) added to the same PDF.
    await page.setInputFiles('#file-append', { name: '202611200000000087654321.xml', mimeType: 'text/xml', buffer: Buffer.from(xml2) });
    await page.waitForFunction(() => window.__pdfEditor.state.pages.length === 2, null, { timeout: 30_000 }).catch(() => {});
    check((await app()).pages.length === 2, 'XML 세금계산서를 페이지로 추가');
    await page.locator('#btn-share').click();
    const xmlDownloads = [];
    const onDl = (d) => xmlDownloads.push(d);
    page.on('download', onDl);
    await page.locator('.menu-item[data-value="taxxml"]').click();
    await page.waitForFunction(() => true);
    for (let i = 0; i < 50 && xmlDownloads.length < 2; i++) await page.waitForTimeout(100);
    page.off('download', onDl);
    const got = await Promise.all(xmlDownloads.map(async (d) => readFileSync(await d.path(), 'utf8')));
    check(got.length === 2 && got.includes(xml1) && got.includes(xml2), `원본 XML 2건이 원래 내용 그대로 저장됨 (${got.length}건)`);
    const tiPdf = await saveViaMenu();
    const tiText = await pdfText(tiPdf);
    const t1 = tiText[0].text.replace(/\s+/g, ''), t2 = tiText[1]?.text.replace(/\s+/g, '') || '';
    check(t1.includes('테스트상사') && t1.includes('275,000') && t1.includes('123-45-67890') && t1.includes('11월납품분&배송비포함'), 'PDF 1쪽: 공급자·합계·등록번호·비고');
    check(t2.includes('두번째품목시럽') && t2.includes('44,000'), 'PDF 2쪽: 두 번째 세금계산서');
    // The number was remembered: another secure mail opens without asking.
    const xml3 = makeTaxInvoiceXml({ issueId: '202611250000000011112222', item: '세번째 품목', supply: 10000, tax: 1000 });
    await page.setInputFiles('#file-append', { name: 'NTS_eTaxInvoice (1).html', mimeType: 'text/html', buffer: Buffer.from(makeSecureMail(xml3, FIXTURE_PASSWORD, '202611250000000011112222.xml')) });
    await page.waitForFunction(() => window.__pdfEditor.state.pages.length === 3 || !!document.querySelector('.sheet-wrap.open input.field'), null, { timeout: 30_000 }).catch(() => {});
    check((await app()).pages.length === 3, '기억한 사업자번호로 다음 보안메일은 묻지 않고 열림');
    await page.waitForSelector('.sheet-wrap.open h2:has-text("세금계산서를 열었습니다")', { timeout: 10_000 });
    await sheetOpen();
    await sheetButton('확인').click();
    await page.waitForTimeout(400);
    await page.locator('#btn-menu').click();
    await page.locator('.menu-item[data-value="forget-no"]').click();
    check(await page.evaluate(() => localStorage.getItem('pdfedit.taxBizNo')) === 'null', '기억한 번호 지우기');
    // A secure mail made with the UnisignWeb module (e.g. Naver), EUC-KR XML inside.
    const { makeEucKrInvoiceXml, makeUnisignMail } = await import('./taxinvoice-fixture.mjs');
    await page.setInputFiles('#file-append', { name: '202611304200000099990001.html', mimeType: 'text/html', buffer: Buffer.from(makeUnisignMail(makeEucKrInvoiceXml())) });
    const ask = await Promise.race([
      page.waitForSelector('.sheet-wrap.open input.field', { timeout: 30_000 }).then(() => 'ask'),
      page.waitForFunction(() => window.__pdfEditor.state.pages.length === 4, null, { timeout: 30_000 }).then(() => 'opened'),
    ]);
    if (ask === 'ask') {
      await sheetOpen();
      await page.locator('.sheet-wrap.open input.field').fill('123-45-67890');
      await sheetButton('열기').click();
      await page.waitForFunction(() => window.__pdfEditor.state.pages.length === 4, null, { timeout: 30_000 }).catch(() => {});
    }
    check((await app()).pages.length === 4, '네이버(UnisignWeb) 방식 보안메일 열림');
    await page.locator('#btn-search').click();
    await page.locator('#search-input').fill('테스트광고');
    check(await until(() => document.getElementById('search-count').textContent === '1 / 1'), 'EUC-KR XML의 한글이 PDF에 바르게 들어감');
    await page.locator('#search-close').click();
    page.off('request', onReq);
  }

  step('공유받은 파일 열기 (Android 공유 메뉴)');
  {
    const c3 = await browser.newContext({ ...devices['Pixel 7'] });
    const p3 = await c3.newPage();
    p3.on('pageerror', (e) => { errors.push(e.message); console.log(`    [pageerror] ${e.message}\n${e.stack}`); });
    await p3.goto(url);
    await p3.evaluate(() => navigator.serviceWorker.ready);
    await p3.reload();
    await p3.waitForFunction(() => !!navigator.serviceWorker.controller);
    // What Chrome does when the app is chosen in the share sheet: a multipart POST to the share target.
    const status = await p3.evaluate(async (bytes) => {
      const fd = new FormData();
      fd.append('file', new File([new Uint8Array(bytes)], '공유받은 신청서.hwp'));
      const res = await fetch('./share-target', { method: 'POST', body: fd, redirect: 'manual' });
      return res.type;
    }, [...readFileSync(fx.hwp)]);
    check(status === 'opaqueredirect', '서비스 워커가 공유 파일을 받아 앱으로 넘김');
    await p3.goto(`${url}?shared=1`);
    await p3.waitForSelector('.sheet-wrap.open h2:has-text("한글 문서를 PDF로 변환했습니다")', { timeout: 60_000 });
    check(await p3.locator('#doc-title').textContent() === '공유받은 신청서.pdf', '공유받은 한글 문서가 바로 열림');
    check(!p3.url().includes('shared'), '주소에서 공유 표시 제거');
    const left = await p3.evaluate(async () => (await (await caches.open('pdf-editor-shared')).keys()).length);
    check(left === 0, '공유받은 파일 사본은 남기지 않음');
    await c3.close();
  }

  // -------------------------------------------------------------------------
  step('iPhone 저장: 공유 창의 "파일에 저장"으로');
  {
    const c4 = await browser.newContext({ ...devices['iPhone 13'] });
    // Look like iOS and record what is handed to the share sheet.
    await c4.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' });
      window.__shared = [];
      navigator.canShare = (d) => !!d?.files?.length;
      navigator.share = async (d) => { window.__shared.push({ names: d.files.map((f) => f.name), sizes: d.files.map((f) => f.size), extra: Object.keys(d).filter((k) => k !== 'files') }); };
    });
    const p4 = await c4.newPage();
    p4.on('pageerror', (e) => { errors.push(e.message); console.log(`    [pageerror] ${e.message}`); });
    let downloaded = false;
    p4.on('download', () => { downloaded = true; });
    await p4.goto(`${url}?debug`);
    await p4.setInputFiles('#file-open', fx.forms);
    await p4.waitForSelector('.page-canvas');
    await p4.locator('#btn-share').click();
    check(await p4.locator('.menu-item[data-value="download"]').textContent().then((t) => t.includes('"파일"에 저장')), '저장 메뉴에 "파일에 저장" 표시');
    await p4.locator('.menu-item[data-value="saveas"]').click();
    await p4.locator('.sheet-wrap.open input').fill('내 계약서');
    await p4.locator('.sheet-wrap.open .sheet').getByRole('button', { name: '저장', exact: true }).click();
    await p4.waitForFunction(() => window.__shared.length === 1, null, { timeout: 30_000 }).catch(() => {});
    const shared = await p4.evaluate(() => window.__shared);
    check(shared.length === 1 && shared[0].names[0] === '내 계약서.pdf' && shared[0].sizes[0] > 1000 && !shared[0].extra.length, `다른 이름으로 저장 → 공유 창에 "내 계약서.pdf" 파일만 전달 (${JSON.stringify(shared)})`);
    check(!downloaded, '다운로드로 보내지 않음 (iOS에서는 파일 앱에 남지 않음)');
    await c4.close();
  }

  step('쪽 범위로 나눠 저장 (사진 PDF)');
  {
    // iPhone: the files go to the share sheet (recorded here with their names and bytes).
    const c5 = await browser.newContext({ ...devices['iPhone 13'] });
    await c5.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' });
      window.__sharedFiles = [];
      navigator.canShare = (d) => !!d?.files?.length;
      navigator.share = async (d) => {
        for (const f of d.files) {
          const b = new Uint8Array(await f.arrayBuffer());
          let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
          window.__sharedFiles.push({ name: f.name, b64: btoa(s) });
        }
      };
    });
    const p5 = await c5.newPage();
    p5.on('pageerror', (e) => { errors.push(e.message); console.log(`    [pageerror] ${e.message}`); });
    await p5.goto(`${url}?debug`);
    // A photo-only PDF: 8 pages, each with its own noise picture (like a scanned catalogue).
    const jpg = Buffer.from(await p5.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 700; c.height = 900;
      const g = c.getContext('2d'); const d = g.createImageData(700, 900);
      for (let i = 0; i < d.data.length; i++) d.data[i] = (i % 4 === 3) ? 255 : (Math.random() * 256) | 0;
      g.putImageData(d, 0, 0);
      return c.toDataURL('image/jpeg', 0.9).split(',')[1];
    }), 'base64');
    const photo = await PDFDocument.create();
    for (let i = 0; i < 8; i++) {
      const img = await photo.embedJpg(jpg);
      photo.addPage([595, 842]).drawImage(img, { x: 20, y: 40, width: 555, height: 760 });
    }
    const photoBytes = Buffer.from(await photo.save());
    await p5.setInputFiles('#file-open', { name: 'catalogue.pdf', mimeType: 'application/pdf', buffer: photoBytes });
    await p5.waitForSelector('.page-canvas');
    await p5.locator('#btn-share').click();
    await p5.locator('.menu-item[data-value="split"]').click();
    await p5.waitForSelector('.sheet-wrap.open h2:has-text("쪽 범위로 나눠 저장")', { timeout: 30_000 });
    await p5.waitForTimeout(400);
    const auto = await p5.locator('.sheet-wrap.open input.field').inputValue();
    check(auto === '1-8', `자동 나누기: 기준보다 작은 파일은 한 개로 (${auto})`);
    await p5.locator('.sheet-wrap.open input.field').fill('1-4, 5-8');
    const rows = await p5.locator('.sheet-wrap.open .split-row').allTextContents();
    check(rows.length === 2 && rows[0].startsWith('1-4쪽 (4쪽)') && /약 [\d.]+MB/.test(rows[0]), `범위별 예상 크기 표시 (${rows.join(' | ')})`);
    await p5.locator('.sheet-wrap.open input.field').fill('1-4, 9');
    check(await p5.locator('.sheet-wrap.open .field-error').textContent() === '9: 이 문서는 1~8쪽입니다.', '없는 쪽은 알려 줌');
    await p5.locator('.sheet-wrap.open input.field').fill('1-4, 5-8');
    const est = (await p5.locator('.sheet-wrap.open .split-row').allTextContents()).map((t) => Number(/약 ([\d.]+)MB/.exec(t)?.[1] || 0));
    await p5.locator('.sheet-wrap.open .sheet').getByRole('button', { name: '저장', exact: true }).click();
    // Making the files may take long enough that the share sheet needs a fresh tap.
    await Promise.race([
      p5.waitForFunction(() => window.__sharedFiles.length >= 2, null, { timeout: 60_000 }),
      p5.waitForSelector('.sheet-wrap.open h2:has-text("파일 준비 완료")', { timeout: 60_000 }).then(async () => {
        await p5.waitForTimeout(400);
        await p5.locator('.sheet-wrap.open .sheet').getByRole('button', { name: '저장 · 공유', exact: true }).click();
        await p5.waitForFunction(() => window.__sharedFiles.length >= 2, null, { timeout: 30_000 });
      }),
    ]).catch(() => {});
    const parts = (await p5.evaluate(() => window.__sharedFiles)).map((f) => ({ name: f.name, bytes: Buffer.from(f.b64, 'base64') }));
    parts.sort((a, b) => a.name.localeCompare(b.name));
    const counts = await Promise.all(parts.map(async (f) => (await PDFDocument.load(f.bytes)).getPageCount()));
    check(parts.length === 2 && parts[0].name === 'catalogue_1-4쪽.pdf' && parts[1].name === 'catalogue_5-8쪽.pdf' && counts.join() === '4,4', `두 파일로 저장 (${parts.map((f) => f.name).join(', ')}; 쪽수 ${counts.join('/')})`);
    const mb = parts.map((f) => f.bytes.length / 1048576);
    check(mb.every((m, i) => Math.abs(m - est[i]) <= Math.max(0.15, est[i] * 0.1)) && mb[0] + mb[1] < photoBytes.length / 1048576 * 1.1,
      `실제 크기가 예상과 맞고 사진은 그대로 (예상 ${est.join('/')}MB, 실제 ${mb.map((m) => m.toFixed(1)).join('/')}MB, 원본 ${(photoBytes.length / 1048576).toFixed(1)}MB)`);
    await c5.close();
  }

  step('iPad 화면');
  for (const [name, device] of [['20-ipad-portrait', devices['iPad Pro 11']], ['21-ipad-landscape', devices['iPad Pro 11 landscape']]]) {
    const c2 = await browser.newContext({ ...device });
    const p = await c2.newPage();
    p.on('pageerror', (e) => { errors.push(e.message); console.log(`    [pageerror] ${e.message}\n${e.stack}`); });
    await p.goto(`${url}?debug`);
    await p.setInputFiles('#file-open', fx.forms);
    await p.waitForSelector('.page-canvas');
    await p.waitForTimeout(800);
    await p.screenshot({ path: join(out, `${name}.png`) });
    await c2.close();
  }
  check(true, 'iPad 세로·가로 화면 캡처');

  step('오류 없음');
  check(errors.length === 0, errors.length ? `오류: ${errors.join(' | ')}` : '브라우저 오류 없음');
} catch (err) {
  failures++;
  console.error(err);
  await shot('error').catch(() => {});
} finally {
  await browser.close();
  server.close();
}

console.log(failures ? `\n✗ ${failures}개 실패` : '\n✓ 모든 검사 통과');
process.exit(failures ? 1 : 0);
