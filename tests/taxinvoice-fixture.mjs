// Makes a made-up electronic tax invoice (national standard XML) and wraps it
// in an encrypted Hometax-style secure mail (.html), for the tests. No real
// business data.
import { seedCbcEncrypt } from '../src/taxinvoice/seed.js';
import { md5 } from '../src/taxinvoice/securemail.js';
import { createCipheriv } from 'node:crypto';

export const FIXTURE_PASSWORD = '1234567890';

export function makeTaxInvoiceXml({ issueId = '202611150000000012345678', item = '테스트 원두 1kg 외', supply = 250000, tax = 25000 } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<TaxInvoice xmlns="urn:kr:or:kec:standard:Tax:ReusableAggregateBusinessInformationEntitySchemaModule:1:0">
  <ExchangedDocument>
    <IssueDateTime>20261115093000</IssueDateTime>
  </ExchangedDocument>
  <TaxInvoiceDocument>
    <IssueID>${issueId}</IssueID>
    <TypeCode>0101</TypeCode>
    <DescriptionText>11월 납품분 &amp; 배송비 포함</DescriptionText>
    <IssueDateTime>20261115</IssueDateTime>
    <PurposeCode>01</PurposeCode>
  </TaxInvoiceDocument>
  <TaxInvoiceTradeSettlement>
    <InvoicerParty>
      <ID>1234567890</ID>
      <TypeCode>도소매</TypeCode>
      <NameText>테스트상사</NameText>
      <ClassificationCode>커피원두</ClassificationCode>
      <SpecifiedOrganization><TaxRegistrationID>0</TaxRegistrationID></SpecifiedOrganization>
      <SpecifiedPerson><NameText>김공급</NameText></SpecifiedPerson>
      <DefinedContact><URICommunication>seller@example.com</URICommunication></DefinedContact>
      <SpecifiedAddress><LineOneText>서울특별시 중구 테스트로 1</LineOneText></SpecifiedAddress>
    </InvoicerParty>
    <InvoiceeParty>
      <ID>9876543210</ID>
      <TypeCode>음식점업</TypeCode>
      <NameText>샘플카페</NameText>
      <ClassificationCode>카페</ClassificationCode>
      <SpecifiedOrganization><TaxRegistrationID>0</TaxRegistrationID><BusinessTypeCode>01</BusinessTypeCode></SpecifiedOrganization>
      <SpecifiedPerson><NameText>이받음</NameText></SpecifiedPerson>
      <PrimaryDefinedContact><URICommunication>buyer@example.com</URICommunication></PrimaryDefinedContact>
      <SpecifiedAddress><LineOneText>서울특별시 동작구 예시길 2</LineOneText></SpecifiedAddress>
    </InvoiceeParty>
    <SpecifiedPaymentMeans><TypeCode>10</TypeCode><PaidAmount>${supply + tax}</PaidAmount></SpecifiedPaymentMeans>
    <SpecifiedMonetarySummation>
      <ChargeTotalAmount>${supply}</ChargeTotalAmount>
      <TaxTotalAmount>${tax}</TaxTotalAmount>
      <GrandTotalAmount>${supply + tax}</GrandTotalAmount>
    </SpecifiedMonetarySummation>
  </TaxInvoiceTradeSettlement>
  <TaxInvoiceTradeLineItem>
    <SequenceNumeric>1</SequenceNumeric>
    <InvoiceAmount>${supply}</InvoiceAmount>
    <ChargeableUnitQuantity>5.00</ChargeableUnitQuantity>
    <NameText>${item}</NameText>
    <PurchaseExpiryDateTime>20261115</PurchaseExpiryDateTime>
    <TotalTax><CalculatedAmount>${tax}</CalculatedAmount></TotalTax>
    <UnitPrice><UnitAmount>${supply / 5}</UnitAmount></UnitPrice>
  </TaxInvoiceTradeLineItem>
</TaxInvoice>
`;
}

const b64 = (u8) => Buffer.from(u8).toString('base64');
const enc = new TextEncoder();

/**
 * A secure mail like the ones Hometax sends. The page body shows the
 * supplier's 종목 as "식품" while the XML says "커피원두", so the app's
 * "mail and XML differ" notice can be tested.
 */
export function makeSecureMail(xml, password = FIXTURE_PASSWORD, name = '202611150000000012345678.xml', { algorithm = 'SEED' } = {}) {
  const key = md5(enc.encode(password));
  const iv = new Uint8Array(16);
  const hex = Buffer.from(key).toString('hex');
  const encrypt = (bytes) => {
    if (algorithm === 'SEED') return b64(seedCbcEncrypt(key, iv, bytes));
    const c = createCipheriv('aes-128-cbc', key, iv);
    return b64(Buffer.concat([c.update(bytes), c.final()]));
  };
  const header = [
    `ContentEncryptionAlgorithm:${algorithm === 'SEED' ? 2 : 1}`,
    'HintKey:주민등록번호(13자리), 사업자인 경우는 사업자등록번호(10자리)를 입력하시기 바랍니다.',
    `HashKey:${encrypt(enc.encode(hex))}`,
    'AttachFileCount:1',
    `AttachFileName:${name}`,
    'AttachFileTagID:idCriAttachContents0',
    `AttachFileSize:${enc.encode(xml).length}`,
  ].join('\n');
  const headerB64 = b64(enc.encode(header).map((b) => b ^ 107));
  const body = `﻿<html><head><meta charset="utf-8"></head><body><table>
<tr><td>전자세금계산서</td><td>승인번호</td><td>20261115-00000000-12345678</td></tr>
<tr><td>등록 번호</td><td>123-45-67890</td><td>등록 번호</td><td>987-65-43210</td></tr>
<tr><td>상호 (법인명)</td><td>테스트상사&nbsp;</td><td>성명</td><td>김공급</td><td>상호 (법인명)</td><td>샘플카페</td><td>성명</td><td>이받음</td></tr>
<tr><td>사업장</td><td>서울특별시 중구 테스트로 1</td><td>사업장</td><td>서울특별시 동작구 예시길 2</td></tr>
<tr><td>업태</td><td>도소매</td><td>종목</td><td>식품</td><td>업태</td><td>음식점업</td><td>종목</td><td>카페</td></tr>
<tr><td>250,000</td><td>25,000</td><td>275,000</td><td>테스트 원두 1kg 외</td></tr>
</table></body></html>`;
  const att = encrypt(enc.encode(b64(enc.encode(xml))));
  return `﻿<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8"><title>보안메일</title>
<script src="https://srtk.hometax.go.kr/download/cri_ems_nt.js?v=1"></script></head>
<body>
<input type="hidden" id="idCriHeader" value="${headerB64}">
<input type="hidden" id="idCriPcContents" value="${encrypt(enc.encode(body))}">
<input type="hidden" id="idCriMobileContents" value="${encrypt(enc.encode(body))}">
<input type="hidden" id="idCriAttachContents0" value="${att}">
</body></html>
`;
}

// ---------------------------------------------------------------------------
// A secure mail made like the UnisignWeb module's (e.g. Naver's e-tax
// invoices): the XML says UTF-8 but its Korean text is EUC-KR, as in the
// real mails.
// ---------------------------------------------------------------------------

import { UNISIGN_IV, unisignKey } from '../src/taxinvoice/unisignmail.js';

const hex = (h) => Buffer.from(h, 'hex');
// EUC-KR bytes of 테스트광고, 샘플카페, 광고비
const EUCKR = { supplier: hex('c5d7bdbac6aeb1a4b0ed'), buyer: hex('bbf9c7c3c4abc6e4'), item: hex('b1a4b0edbaf1') };

export function makeEucKrInvoiceXml() {
  const parts = [
    '<?xml version="1.0" encoding="UTF-8"?><TaxInvoice xmlns="urn:kr:or:kec:standard:Tax:ReusableAggregateBusinessInformationEntitySchemaModule:1:0">',
    '<ExchangedDocument><IssueDateTime>20261130150000</IssueDateTime></ExchangedDocument>',
    '<TaxInvoiceDocument><IssueID>202611304200000099990001</IssueID><TypeCode>0101</TypeCode><IssueDateTime>20261130</IssueDateTime><PurposeCode>01</PurposeCode></TaxInvoiceDocument>',
    '<TaxInvoiceTradeSettlement><InvoicerParty><ID>2208162517</ID><NameText>', EUCKR.supplier, '</NameText></InvoicerParty>',
    '<InvoiceeParty><ID>1234567890</ID><NameText>', EUCKR.buyer, '</NameText></InvoiceeParty>',
    '<SpecifiedMonetarySummation><ChargeTotalAmount>100000</ChargeTotalAmount><TaxTotalAmount>10000</TaxTotalAmount><GrandTotalAmount>110000</GrandTotalAmount></SpecifiedMonetarySummation></TaxInvoiceTradeSettlement>',
    '<TaxInvoiceTradeLineItem><SequenceNumeric>1</SequenceNumeric><InvoiceAmount>100000</InvoiceAmount><NameText>', EUCKR.item, '</NameText><TotalTax><CalculatedAmount>10000</CalculatedAmount></TotalTax></TaxInvoiceTradeLineItem></TaxInvoice>',
  ];
  return new Uint8Array(Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p) : p))));
}

export function makeUnisignMail(xmlBytes, number = FIXTURE_PASSWORD) {
  const data = Buffer.from(seedCbcEncrypt(unisignKey(number), UNISIGN_IV, xmlBytes)).toString('base64');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title></title>
<script type="text/javascript">function init(){ var tax = document.getElementById('tax_encripted').innerHTML;
unisign.SecureMail_Corporation('seed', tax, 0, function(data){ getTax(data); }); }</script></head>
<body onload="javascript:init();"><script src="https://example.invalid/unisignweb/js/unisignwebclient.js"></script>
<span id="tax_encripted" style="display: none">${data}</span><div id="taxDiv" style="display:none"></div></body></html>
`;
}
