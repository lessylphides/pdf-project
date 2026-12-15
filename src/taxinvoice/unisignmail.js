// Secure tax invoice mail made with the UnisignWeb module (used for example
// by Naver's e-tax invoice service, ntax2.navercorp.com).
//
// The .html carries the invoice XML, encrypted, base64, in an element with
// id "tax_encripted"; the page's script asks for the number and calls
// SecureMail_Corporation (business registration number) or
// SecureMail_Private (resident registration number). The module (read from
// UnisignWeb's DecryptFileData) decrypts with SEED-CBC and PKCS#7 padding:
//   key = the number, padded to 16 characters with "abcdefghijklmnopqrstuvwxyz"
//   IV  = "0123450123456789"
// A wrong number fails the padding (or does not give XML), which tells it apart.
import { seedCbcDecrypt } from './seed.js';

const ALPHA = 'abcdefghijklmnopqrstuvwxyz';
const IV = new TextEncoder().encode('0123450123456789');

const encrypted = (html) => {
  const m = /id=["']tax_encripted["'][^>]*>([^<]*)</.exec(html);
  return m ? m[1].replace(/\s+/g, '') : null;
};

/** Whether the text of an .html file is a UnisignWeb secure tax invoice mail. */
export function isUnisignMail(html) {
  return !!encrypted(html) && /SecureMail_(Corporation|Private)\s*\(/.test(html);
}

/** 'business' or 'resident': which number opens the mail. */
export function unisignNumberKind(html) {
  return /SecureMail_Private\s*\(/.test(html) ? 'resident' : 'business';
}

/** The key the module derives from the number. */
export function unisignKey(number) {
  let f = String(number);
  for (let i = 0; f.length < 16; i++) f += ALPHA[i];
  return new TextEncoder().encode(f.slice(0, 16));
}

/**
 * @param {string} html the .html file as text
 * @param {string} number the number as typed (only digits are used)
 * @returns {{ xml: Uint8Array } | null} null for a wrong number
 */
export function openUnisignMail(html, number) {
  const data = encrypted(html);
  if (!data) return null;
  let bytes;
  try {
    bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  const out = seedCbcDecrypt(unisignKey(String(number).replace(/\D/g, '')), IV, bytes);
  if (!out) return null;
  const start = new TextDecoder().decode(out.subarray(0, 200)).replace(/^﻿/, '').trimStart();
  return start.startsWith('<') && /TaxInvoice/.test(new TextDecoder().decode(out.subarray(0, 600))) ? { xml: out } : null;
}

/** SEED-CBC encryption with the same key and IV (the tests use it to make sample mails). */
export { IV as UNISIGN_IV };
