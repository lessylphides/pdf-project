// Quick checks of the tax invoice code in Node (runs before the browser test):
// SEED against the RFC 4269 test vectors, MD5, opening a made-up secure mail,
// and reading the XML back from the PDF made of it.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { seedCbcEncrypt, seedCbcDecrypt } from '../src/taxinvoice/seed.js';
import { md5, openSecureMail } from '../src/taxinvoice/securemail.js';
import { openTaxInvoice } from '../src/taxinvoice/index.js';
import { FONT_FILES } from '../src/hwp/fonts.js';
import { FIXTURE_PASSWORD, makeEucKrInvoiceXml, makeSecureMail, makeTaxInvoiceXml, makeUnisignMail } from './taxinvoice-fixture.mjs';
import { openUnisignMail } from '../src/taxinvoice/unisignmail.js';

const require = createRequire(import.meta.url);
let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures++; };
const hex = (u8) => Buffer.from(u8).toString('hex');
const bytes = (h) => Uint8Array.from(Buffer.from(h, 'hex'));

console.log('\n▶ 전자세금계산서 모듈 점검');
// RFC 4269 Appendix B (one block; with a zero IV the first CBC block is the plain block cipher).
const zero = new Uint8Array(16);
const v1 = seedCbcEncrypt(bytes('00'.repeat(16)), zero, bytes('000102030405060708090a0b0c0d0e0f'));
const v2 = seedCbcEncrypt(bytes('000102030405060708090a0b0c0d0e0f'), zero, bytes('00'.repeat(16)));
check(hex(v1.subarray(0, 16)) === '5ebac6e0054e166819aff1cc6d346cdb' && hex(v2.subarray(0, 16)) === 'c11f22f20140505084483597e4370f43', 'SEED: RFC 4269 시험 벡터 일치');
const sample = new TextEncoder().encode('세금계산서 '.repeat(37));
check(hex(seedCbcDecrypt(bytes('0f'.repeat(16)), zero, seedCbcEncrypt(bytes('0f'.repeat(16)), zero, sample))) === hex(sample), 'SEED-CBC: 암호화 → 복호화 왕복');
check(['', 'a', 'x'.repeat(64), '1234567890'].every((s) => hex(md5(new TextEncoder().encode(s))) === createHash('md5').update(s).digest('hex')), 'MD5 일치');

const xml = makeTaxInvoiceXml();
const mail = makeSecureMail(xml);
check((await openSecureMail(mail, '0000000000')) === null, '틀린 번호는 거부');
const opened = await openSecureMail(mail, '123-45-67890');
check(new TextDecoder().decode(opened.attachments[0].bytes) === xml, '보안메일에서 원본 XML을 그대로 꺼냄');
const aes = await openSecureMail(makeSecureMail(xml, FIXTURE_PASSWORD, 'a.xml', { algorithm: 'AES' }), FIXTURE_PASSWORD);
check(aes?.algorithm === 'AES' && new TextDecoder().decode(aes.attachments[0].bytes) === xml, 'AES 방식 보안메일도 열림');
check((await openSecureMail(makeSecureMail(xml, FIXTURE_PASSWORD, 'a.xml', { algorithm: 'AES' }), '0000000000')) === null, 'AES: 틀린 번호는 거부');
const env = { loadFont: async (key) => readFileSync(require.resolve(FONT_FILES[key])) };
const out = await openTaxInvoice(new TextEncoder().encode(mail), 'mail.html', async () => FIXTURE_PASSWORD, env);
check(out.invoice.grandTotal === 275000 && out.invoice.supplier.name === '테스트상사', 'XML 읽기: 합계·공급자');
check(out.differences.length === 1 && out.differences[0].startsWith('공급자 종목'), `메일 화면과 다른 칸: ${out.differences.join(', ')}`);
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const doc = await pdfjs.getDocument({ data: out.pdf.slice() }).promise;
const text = (await (await doc.getPage(1)).getTextContent()).items.map((i) => i.str).join('').replace(/\s+/g, '');
check(text.includes('전자세금계산서') && text.includes('20261115-00000000-12345678') && text.includes('275,000') && text.includes('이금액을(영수)함'), 'PDF: 제목·승인번호·합계·영수 표시가 실제 글자로');

// UnisignWeb secure mail (e.g. Naver), XML text in EUC-KR.
const euc = makeEucKrInvoiceXml();
const uniMail = makeUnisignMail(euc);
check(openUnisignMail(uniMail, '0000000000') === null, 'UnisignWeb(네이버 방식) 메일: 틀린 번호는 거부');
check(Buffer.compare(Buffer.from(openUnisignMail(uniMail, '123-45-67890').xml), Buffer.from(euc)) === 0, 'UnisignWeb 메일: 원본 XML을 그대로 꺼냄 (하이픈 넣어도 됨)');
const uni = await openTaxInvoice(new TextEncoder().encode(uniMail), '네이버.html', async () => FIXTURE_PASSWORD, env);
check(uni.invoice.supplier.name === '테스트광고' && uni.invoice.buyer.name === '샘플카페' && uni.invoice.items[0].name === '광고비', 'UTF-8이라 적힌 EUC-KR XML도 한글이 바르게 읽힘');
check(uni.xmlFiles[0].name === '네이버.xml' && uni.mailBody === null && uni.differences.length === 0, 'UnisignWeb 메일: 원본 XML 이름·메일 화면 없음');

if (failures) { console.log(`\n✗ 전자세금계산서 점검 실패 ${failures}건`); process.exit(1); }
console.log('\n✓ 전자세금계산서 점검 통과');
