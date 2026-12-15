// Electronic tax invoices: the National Tax Service's encrypted e-mail
// (.html) or the standard XML itself, shown as a PDF made on this device.
import { SecureMailError, isSecureMail, openSecureMail, readHeader } from './securemail.js';
import { TaxInvoiceError, decodeEntities, formatAmount, formatId, parseTaxInvoice, signerName } from './parse.js';
import { renderTaxInvoice } from './render.js';
import { isUnisignMail, openUnisignMail, unisignNumberKind } from './unisignmail.js';

export { SecureMailError, TaxInvoiceError };

const head = (bytes) => new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 4096))).replace(/^﻿/, '');

/**
 * 'mail' (Hometax secure mail), 'unisign' (secure mail made with the
 * UnisignWeb module, e.g. Naver's e-tax invoices), 'xml' (standard tax
 * invoice XML), 'html' (another web page) or null.
 */
export function taxInvoiceKind(bytes) {
  const start = head(bytes);
  if (/<(\w+:)?TaxInvoice[\s>]/.test(start)) return 'xml';
  if (/^\s*</.test(start) && /<html|<!doctype html/i.test(start)) {
    // The hidden fields come right after <body>; check the whole text to be sure.
    const text = new TextDecoder().decode(bytes);
    if (isSecureMail(text)) return 'mail';
    if (isUnisignMail(text)) return 'unisign';
    return 'html';
  }
  return null;
}

/**
 * Opens a secure mail or an XML file.
 * @param {Uint8Array} bytes
 * @param {string} name file name
 * @param {(hint: string, wrong: boolean) => Promise<string|null>} askPassword null = cancelled
 * @param env { loadFont }
 * @returns {Promise<null | { pdf, invoice, xmlFiles: {name, bytes}[], mailBody: string|null, differences: string[] }>}
 */
export async function openTaxInvoice(bytes, name, askPassword, env) {
  const kind = taxInvoiceKind(bytes);
  let xmlFiles, body = null;
  if (kind === 'xml') {
    xmlFiles = [{ name, bytes }];
  } else if (kind === 'mail') {
    const html = new TextDecoder().decode(bytes);
    const { hint } = readHeader(html);
    let opened = null;
    let wrong = false;
    while (!opened) {
      const pw = await askPassword(hint, wrong);
      if (pw == null) return null;
      opened = await openSecureMail(html, pw);
      wrong = !opened;
    }
    body = opened.body;
    xmlFiles = opened.attachments.filter((a) => taxInvoiceKind(a.bytes) === 'xml');
    if (!xmlFiles.length) throw new TaxInvoiceError('보안메일은 열었지만 세금계산서 XML 첨부가 없습니다.');
  } else if (kind === 'unisign') {
    const html = new TextDecoder().decode(bytes);
    const hint = unisignNumberKind(html) === 'resident'
      ? '주민등록번호(13자리)를 입력하세요.'
      : '공급받는 사업자의 사업자등록번호(10자리)를 입력하세요.';
    let opened = null;
    let wrong = false;
    while (!opened) {
      const pw = await askPassword(hint, wrong);
      if (pw == null) return null;
      opened = openUnisignMail(html, pw);
      wrong = !opened;
    }
    const invoiceName = (name || 'invoice').replace(/\.html?$/i, '') + '.xml';
    xmlFiles = [{ name: invoiceName, bytes: opened.xml }];
  } else if (kind === 'html') {
    throw new TaxInvoiceError('세금계산서 보안메일로 알아볼 수 없는 HTML 파일입니다. 지금은 홈택스(국세청)와 네이버 등 UnisignWeb 방식의 세금계산서 메일, 그리고 XML 파일을 열 수 있습니다.');
  } else {
    throw new TaxInvoiceError('전자세금계산서 파일이 아닙니다.');
  }
  const invoice = parseTaxInvoice(xmlFiles[0].bytes);
  const pdf = await renderTaxInvoice(invoice, env);
  const signer = invoice.signature ? signerName(invoice.signature.subject) || '서명자 이름 없음' : null;
  return { pdf, invoice, xmlFiles, signer, mailBody: body, differences: body ? compareWithMail(invoice, body) : [] };
}

const norm = (s) => String(s ?? '').replace(/[^\p{L}\p{N}]/gu, '');

/**
 * The mail also shows the invoice as a web page. Lists where that page and
 * the XML (the legal original) disagree, e.g. "공급자 종목: 도소매 (메일 화면: 기타가공식품)".
 */
export function compareWithMail(inv, bodyHtml) {
  const cleaned = bodyHtml.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '');
  const cells = [...cleaned.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)]
    .map((m) => decodeEntities(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim());
  const all = norm(cells.join(' '));
  const out = [];
  // Party fields: the value is the cell after its label; the supplier's label comes first.
  const fields = [['등록번호', (p) => formatId(p.id)], ['상호', (p) => p.name], ['성명', (p) => p.ceo], ['사업장', (p) => p.address], ['업태', (p) => p.businessType], ['종목', (p) => p.businessItem]];
  for (const [label, get] of fields) {
    const at = cells.map((c, i) => (norm(c).startsWith(label) && norm(c).length <= label.length + 4 ? i : -1)).filter((i) => i >= 0);
    [['공급자', inv.supplier], ['공급받는자', inv.buyer]].forEach(([who, p], k) => {
      if (!p || at[k] == null) return;
      const want = get(p) || '';
      const shown = cells[at[k] + 1] ?? '';
      if (norm(want) !== norm(shown)) out.push(`${who} ${label}: ${want || '(없음)'} (메일 화면: ${shown || '(없음)'})`);
    });
  }
  const amounts = [['공급가액', inv.supplyTotal], ['세액', inv.taxTotal], ['합계금액', inv.grandTotal]];
  inv.items.forEach((it, i) => amounts.push([`품목 ${i + 1} 공급가액`, it.supply]));
  for (const [label, v] of amounts) if (v != null && !all.includes(norm(formatAmount(v)))) out.push(`${label}: ${formatAmount(v)} (메일 화면에 없음)`);
  inv.items.forEach((it, i) => { if (norm(it.name) && !all.includes(norm(it.name))) out.push(`품목 ${i + 1}: ${it.name} (메일 화면에 없음)`); });
  return out;
}
