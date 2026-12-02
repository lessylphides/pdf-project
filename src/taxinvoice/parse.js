// Reads an electronic tax invoice in the national standard XML format
// (KEC "TaxInvoice", urn:kr:or:kec:standard:Tax:…, as prescribed by the
// National Tax Service) into a plain object.

export class TaxInvoiceError extends Error {}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
export const decodeEntities = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return ENTITIES[e] ?? m;
});

/** A small XML reader: elements (namespace prefixes dropped), attributes and text. */
export function parseXml(text) {
  const root = { name: '#document', children: [], text: '' };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>]+)([^>]*?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(text))) {
    const top = stack[stack.length - 1];
    if (m[1] != null) top.text += m[1];
    else if (m[2]) {
      if (stack.length > 1) stack.pop();
    } else if (m[3]) {
      const attrs = {};
      for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decodeEntities(a[3] ?? a[4]);
      const el = { name: m[3].replace(/^.*:/, ''), attrs, children: [], text: '' };
      top.children.push(el);
      if (!m[5]) stack.push(el);
    } else if (m[6] != null) top.text += decodeEntities(m[6]);
  }
  return root.children.find((c) => c.name) || null;
}

const child = (el, ...path) => {
  let cur = el;
  for (const n of path) {
    cur = cur?.children.find((c) => c.name === n);
    if (!cur) return null;
  }
  return cur;
};
const children = (el, n) => (el ? el.children.filter((c) => c.name === n) : []);
const txt = (el, ...path) => (child(el, ...path)?.text ?? '').trim();
const num = (s) => (s === '' || s == null || Number.isNaN(Number(s)) ? null : Number(s));

function party(el) {
  if (!el) return null;
  const contacts = ['DefinedContact', 'PrimaryDefinedContact', 'SecondaryDefinedContact']
    .map((n) => child(el, n)).filter(Boolean)
    .map((c) => ({ department: txt(c, 'DepartmentNameText'), person: txt(c, 'PersonNameText'), phone: txt(c, 'TelephoneCommunication'), email: txt(c, 'URICommunication') }));
  return {
    id: txt(el, 'ID'), // 등록번호
    branch: txt(el, 'SpecifiedOrganization', 'TaxRegistrationID').replace(/^0+$/, ''), // 종사업장번호
    idType: txt(el, 'SpecifiedOrganization', 'BusinessTypeCode'), // 01 사업자, 02 개인, 03 외국인
    name: txt(el, 'NameText'), // 상호
    ceo: txt(el, 'SpecifiedPerson', 'NameText'), // 성명
    address: txt(el, 'SpecifiedAddress', 'LineOneText'),
    businessType: txt(el, 'TypeCode'), // 업태
    businessItem: txt(el, 'ClassificationCode'), // 종목
    contacts,
  };
}

/**
 * @param {Uint8Array|string} xml
 * @returns invoice object (see fields below)
 */
export function parseTaxInvoice(xml) {
  const text = typeof xml === 'string' ? xml : new TextDecoder().decode(xml).replace(/^﻿/, '');
  const root = parseXml(text);
  if (!root || root.name !== 'TaxInvoice') throw new TaxInvoiceError('국세청 표준 전자세금계산서 XML이 아닙니다.');
  const doc = child(root, 'TaxInvoiceDocument');
  const settle = child(root, 'TaxInvoiceTradeSettlement');
  if (!doc || !settle) throw new TaxInvoiceError('세금계산서 XML에 필요한 항목이 없습니다.');
  const sum = child(settle, 'SpecifiedMonetarySummation');
  const sig = child(root, 'Signature');
  return {
    issueId: txt(doc, 'IssueID'), // 승인번호
    typeCode: txt(doc, 'TypeCode'),
    purposeCode: txt(doc, 'PurposeCode'), // 01 영수, 02 청구
    date: txt(doc, 'IssueDateTime'), // 작성일자 YYYYMMDD
    amendmentCode: txt(doc, 'AmendmentStatusCode'), // 수정사유
    originalIssueId: txt(doc, 'OriginalIssueID'),
    notes: children(doc, 'DescriptionText').map((d) => d.text.trim()).filter(Boolean), // 비고
    issuedAt: txt(root, 'ExchangedDocument', 'IssueDateTime'), // 국세청 전송 시각
    supplier: party(child(settle, 'InvoicerParty')),
    buyer: party(child(settle, 'InvoiceeParty')),
    broker: party(child(settle, 'BrokerParty')), // 수탁사업자 (위수탁)
    payments: children(settle, 'SpecifiedPaymentMeans').map((p) => ({ code: txt(p, 'TypeCode'), amount: num(txt(p, 'PaidAmount')) })),
    supplyTotal: num(txt(sum, 'ChargeTotalAmount')),
    taxTotal: num(txt(sum, 'TaxTotalAmount')),
    grandTotal: num(txt(sum, 'GrandTotalAmount')),
    items: children(root, 'TaxInvoiceTradeLineItem').map((it) => ({
      seq: num(txt(it, 'SequenceNumeric')),
      date: txt(it, 'PurchaseExpiryDateTime'),
      name: txt(it, 'NameText'),
      spec: txt(it, 'InformationText'),
      qty: num(txt(it, 'ChargeableUnitQuantity')),
      unitPrice: num(txt(it, 'UnitPrice', 'UnitAmount')),
      supply: num(txt(it, 'InvoiceAmount')),
      tax: num(txt(it, 'TotalTax', 'CalculatedAmount')),
      note: txt(it, 'DescriptionText'),
    })).sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)),
    signature: sig ? {
      subject: txt(sig, 'KeyInfo', 'X509Data', 'X509SubjectName'),
      algorithm: child(sig, 'SignedInfo', 'SignatureMethod')?.attrs.Algorithm || '',
    } : null,
  };
}

// ---------------------------------------------------------------------------
// Labels and formatting
// ---------------------------------------------------------------------------

export function titleOf(inv) {
  const kind = inv.typeCode.slice(0, 2);
  const sub = inv.typeCode.slice(2, 4);
  const base = { '01': '전자세금계산서', '02': '수정전자세금계산서', '03': '전자계산서', '04': '수정전자계산서' }[kind] || '전자세금계산서';
  const extra = { '02': '영세율', '03': '위수탁', '04': '수입', '05': '영세율 위수탁', '06': '수입 납부유예' }[sub];
  return extra ? `${base} (${extra})` : base;
}

/** 계산서 (tax-exempt) has no VAT column. */
export const hasTax = (inv) => !['03', '04'].includes(inv.typeCode.slice(0, 2));

export const AMENDMENT = {
  1: '기재사항 착오·정정', 2: '공급가액 변동', 3: '환입', 4: '계약의 해제', 5: '내국신용장 사후개설', 6: '착오에 의한 이중발급',
};
export const PAYMENT = { 10: '현금', 20: '수표', 30: '어음', 40: '외상미수금' };

export function formatId(id) {
  const d = (id || '').replace(/\D/g, '');
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`;
  if (d.length === 13) return `${d.slice(0, 6)}-${d[6]}******`; // 주민등록번호: 뒷자리는 가림
  return id || '';
}
export const formatIssueId = (s) => (/^\d{24}$/.test(s) ? `${s.slice(0, 8)}-${s.slice(8, 16)}-${s.slice(16)}` : s);
export const formatDate = (s) => (/^\d{8}/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s);
export function formatAmount(v) {
  if (v == null) return '';
  const neg = v < 0;
  const [i, f] = Math.abs(v).toString().split('.');
  const int = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = f && Number(f) !== 0 ? `.${f.replace(/0+$/, '')}` : '';
  return `${neg ? '-' : ''}${int}${frac}`;
}
